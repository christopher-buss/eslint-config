import type PluginMarkdown from "@eslint/markdown";

import type { Linter } from "eslint";

/**
 * The plugin's own name for its processor, restated so it can be read without
 * loading the plugin. `test/lazy-plugin.spec.ts` asserts the two match.
 */
export const MARKDOWN_PROCESSOR_NAME = "@eslint/markdown/markdown";

const UNUSED_DIRECTIVE = /^Unused eslint-(?:disable|enable) directive/u;
const DIRECTIVE_COMMENT = /^<!--\s*(?:eslint\b|global\s)/u;
const SKIP_COMMENT = /^<!--\s*eslint-skip\s*-->/u;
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
 * unused, and `--fix` deletes it. A directive is unused only when no pass that
 * saw it used it, so:
 *
 * - Code-block reports are dropped. The content pass saw the same comment, so
 *   it has already reported it if it did not use it.
 * - A content report for a comment attached to a code block survives only if
 *   that block reported it too.
 *
 * @param markdownPlugin - The (lazy) `@eslint/markdown` plugin.
 * @returns A processor for Markdown files.
 */
export function markdownProcessor(markdownPlugin: typeof PluginMarkdown): Linter.Processor {
	const pending = new Map<string, Pending>();

	return {
		meta: { name: `${MARKDOWN_PROCESSOR_NAME}+content` },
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

			const blockUnused = new Set<string>();
			const kept: Array<Linter.LintMessage> = [];
			for (const message of blockMessages) {
				if (isUnusedDirective(message)) {
					blockUnused.add(directiveKey(message));
				} else {
					kept.push(message);
				}
			}

			for (const message of contentMessages) {
				if (
					!isUnusedDirective(message) ||
					!isAttached(state.attached, message.line) ||
					blockUnused.has(directiveKey(message))
				) {
					kept.push(message);
				}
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

function directiveKey(message: Linter.LintMessage): string {
	return `${message.line}\0${message.message}`;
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
