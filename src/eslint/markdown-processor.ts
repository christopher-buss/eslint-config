import type PluginMarkdown from "@eslint/markdown";

import type { Linter } from "eslint";

const UNUSED_DIRECTIVE = /^Unused eslint-(?:disable|enable) directive/u;
const DIRECTIVE_COMMENT = /^<!--\s*(?:eslint\b|global\s)/u;
const SKIP_COMMENT = /^<!--\s*eslint-skip\s*-->/u;
const QUOTED_RULE = /'([^']+)'/gu;
const BOM = "\u{FEFF}";

interface LineRange {
	end: number;
	start: number;
}

interface MarkdownNode {
	children?: Array<MarkdownNode> | undefined;
	lang?: null | string | undefined;
	position?: undefined | { end: { line: number }; start: { line: number } };
	type: string;
	value?: string | undefined;
}

interface Pending {
	attached: Array<LineRange>;
	blockCount: number;
}

/**
 * Runs `@eslint/markdown`'s code-block processor and a pass over the Markdown
 * file itself, and settles unused-directive reports across both.
 *
 * Each pass only sees part of a directive's audience. The content pass sees
 * every `<!-- eslint-* -->` comment but runs no JavaScript rules; a code-block
 * pass sees only the comments directly above its fence and runs no Markdown
 * rules. Left alone, either pass reports a directive the other one used as
 * unused, and `--fix` deletes it. A rule in a directive is unused only when no
 * pass that saw it used it, so for a comment attached to a code block, a report
 * survives only if every rule it names is unused in both passes. When both
 * passes report the same rules, one report is kept.
 *
 * A pass that used none of a directive's rules reports the whole comment; one
 * that used some reports each unused rule on its own, with a fix that removes
 * just that rule. So a partly used directive keeps the per-rule reports, and
 * their fixes never touch a rule either pass used.
 *
 * @param markdownPlugin - The (lazy) `@eslint/markdown` plugin.
 * @param name - The processor's `meta.name`.
 * @returns A processor for Markdown files.
 */
export function markdownProcessor(
	markdownPlugin: typeof PluginMarkdown,
	name: string,
): Linter.Processor {
	const pending = new Map<string, Pending>();

	return {
		meta: { name },
		postprocess(messages, filename) {
			const state = pending.get(filename);
			pending.delete(filename);
			if (state === undefined) {
				return messages.flat();
			}

			const blockMessages = markdownPlugin.processors.markdown.postprocess(
				messages.slice(0, state.blockCount),
				filename,
			);
			const contentMessages = messages[state.blockCount] ?? [];

			const kept: Array<Linter.LintMessage> = [];
			const { attached } = state;
			function isShared(message: Linter.LintMessage): boolean {
				return isUnusedDirective(message) && isAttached(attached, message.line);
			}

			const blockReports = blockMessages.filter(isShared);
			const contentReports = contentMessages.filter(isShared);
			kept.push(
				...blockMessages.filter((message) => !isShared(message)),
				...contentMessages.filter((message) => !isShared(message)),
			);

			const blockUnused = new Set(blockReports.flatMap(directiveKeys));
			const contentUnused = new Set(contentReports.flatMap(directiveKeys));
			const emitted = new Set<string>();
			for (const message of [...contentReports, ...blockReports]) {
				const keys = directiveKeys(message);
				const id = keys.join("\n");
				const isUnused = keys.every(
					(key) => blockUnused.has(key) && contentUnused.has(key),
				);
				if (!isUnused || emitted.has(id)) {
					continue;
				}

				emitted.add(id);
				kept.push(message);
			}

			return kept;
		},
		preprocess(text, filename) {
			const blocks = markdownPlugin.processors.markdown.preprocess(text, filename);
			pending.set(filename, {
				attached: attachedComments(markdownPlugin, text),
				blockCount: blocks.length,
			});
			return [...blocks, text];
		},
		supportsAutofix: true,
	};
}

function isUnusedDirective(message: Linter.LintMessage): boolean {
	return message.ruleId === null && UNUSED_DIRECTIVE.test(message.message);
}

/**
 * Keys each rule an unused-directive report names, so reports from different
 * passes compare per rule. A report without a rule list covers every rule.
 *
 * @param message - An unused-directive report.
 * @returns One key per named rule.
 */
function directiveKeys(message: Linter.LintMessage): Array<string> {
	const kind = message.message.startsWith("Unused eslint-enable") ? "enable" : "disable";
	const rules = Array.from(message.message.matchAll(QUOTED_RULE), ([, rule]) => rule);
	return (rules.length > 0 ? rules : ["*"]).map((rule) => `${message.line}\0${kind}\0${rule}`);
}

function isAttached(ranges: ReadonlyArray<LineRange>, line: number): boolean {
	return ranges.some((range) => line >= range.start && line <= range.end);
}

function attachedRanges(run: ReadonlyArray<MarkdownNode>): Array<LineRange> {
	if (run.some((comment) => SKIP_COMMENT.test(comment.value ?? ""))) {
		return [];
	}

	return run.flatMap(({ position }) => {
		return position === undefined
			? []
			: [{ end: position.end.line, start: position.start.line }];
	});
}

/**
 * Finds the directive comments `@eslint/markdown` copies into a code block,
 * mirroring its `preprocess` walk: a run of directive HTML comments directly
 * before a fence with a language, unless the run holds `eslint-skip`.
 *
 * @param markdownPlugin - The `@eslint/markdown` plugin.
 * @param source - The Markdown source.
 * @returns The line ranges of the attached comments.
 */
function attachedComments(markdownPlugin: typeof PluginMarkdown, source: string): Array<LineRange> {
	const text = source.startsWith(BOM) ? source.slice(1) : source;
	// No context: the processor parses plain CommonMark, without GFM or
	// frontmatter, and so must this.
	const result = markdownPlugin.languages.commonmark.parse({
		body: text,
		bom: false,
		path: "",
		physicalPath: "",
	});
	if (!result.ok) {
		return [];
	}

	const attached: Array<LineRange> = [];
	let run: Array<MarkdownNode> = [];

	function visit(node: MarkdownNode): void {
		if (node.type === "html") {
			const html = node.value ?? "";
			run = DIRECTIVE_COMMENT.test(html) && html.endsWith("-->") ? [...run, node] : [];
		} else if (node.type !== "code") {
			run = [];
		} else if (typeof node.lang === "string" && node.lang !== "") {
			attached.push(...attachedRanges(run));
			run = [];
		}

		const children = node.children ?? [];
		for (const child of children) {
			visit(child);
		}
	}

	visit(result.ast);
	return attached;
}
