import type { Rule } from "eslint";

import { isJsdocExampleFile } from "./jsdoc-examples.ts";

/**
 * Let `oxfmt/oxfmt` format code blocks in Markdown and JSDoc examples.
 *
 * The rule skips every virtual file, so a code block is formatted only by
 * the formatter of the file it is in. Oxfmt formats Markdown code blocks at
 * the prose width, so the preset turns that off and lets the rule format each
 * block with the options of its own language. Virtual files of other
 * processors (Vue blocks, say) stay skipped: oxfmt formats those files whole.
 *
 * @param plugin - The loaded plugin.
 * @returns The plugin with the wrapped rule.
 */
export function oxfmtCodeBlock(plugin: object): object {
	const { rules } = plugin as { rules?: Record<string, Rule.RuleModule> };
	const rule = rules?.["oxfmt"];
	if (rule === undefined) {
		return plugin;
	}

	return { ...plugin, rules: { ...rules, oxfmt: codeBlockRule(rule) } };
}

/**
 * Whether a virtual file holds code from Markdown or a JSDoc example.
 *
 * @param context - The rule context.
 * @returns Whether the file is a Markdown code block.
 */
function isDocumentationCodeBlock({ filename, physicalFilename }: Rule.RuleContext): boolean {
	// As `GLOB_MARKDOWN`, case-sensitive.
	return (
		filename !== physicalFilename &&
		(physicalFilename.endsWith(".md") || isJsdocExampleFile(filename))
	);
}

function codeBlockRule(rule: Rule.RuleModule): Rule.RuleModule {
	return {
		...rule,
		create(context) {
			if (!isDocumentationCodeBlock(context)) {
				return rule.create(context);
			}

			// The rule takes a virtual file for a real one when the two names
			// are the same.
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Object.create returns any; the proxy inherits every context member.
			const proxy = Object.create(context, {
				physicalFilename: { value: context.filename },
			}) as Rule.RuleContext;
			return rule.create(proxy);
		},
	};
}
