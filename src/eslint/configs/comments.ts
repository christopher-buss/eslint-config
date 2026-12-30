import { GLOB_SRC } from "../../globs.ts";
import { commentLengthRules, commentsRules, SEMANTIC_COMMENTS } from "../../rules/comments.ts";
import { interopDefault } from "../../utils.ts";
import { explainablePlugin } from "../explain.ts";
import { lazyPlugin } from "../lazy-plugin.ts";
import type { OptionsFormatters, OptionsStylistic, TypedFlatConfigItem } from "../types.ts";

/**
 * Coverage-ignore comments that must explain themselves like an
 * `eslint-disable`. `cov ignore` is the Jest Roblox CLI marker; its parser
 * reads only the hint word, so a ` -- reason` suffix is safe for every tool.
 */
const COVERAGE_DIRECTIVES = ["c8 ignore", "cov ignore", "istanbul ignore", "v8 ignore"];

export async function comments({
	prettierOptions = {},
	stylistic = true,
}: OptionsFormatters & OptionsStylistic = {}): Promise<Array<TypedFlatConfigItem>> {
	const pluginCommentLength = lazyPlugin("eslint-plugin-comment-length");
	// Registered but never read here; `stylistic()` is what reads the object,
	// and it is skipped entirely when `stylistic: false`.
	const pluginStylistic = lazyPlugin("@stylistic/eslint-plugin");
	const pluginComments = await explainablePlugin("eslint-comments", async () => {
		return interopDefault(import("@eslint-community/eslint-plugin-eslint-comments"));
	});

	return [
		{
			name: "isentinel/eslint/comments",
			plugins: {
				"comment-length": pluginCommentLength,
				"eslint-comments": pluginComments,
				"style": pluginStylistic,
			},
			rules: {
				"eslint-comments/disable-enable-pair": ["error", { allowWholeFile: true }],
				"eslint-comments/no-aggregating-enable": "error",
				"eslint-comments/no-duplicate-disable": "error",
				"eslint-comments/no-unlimited-disable": "error",
				"eslint-comments/no-unused-enable": "error",
				"eslint-comments/require-description": [
					"error",
					{
						ignore: ["eslint-enable"],
					},
				],

				...commentsRules({ stylistic }),
			},
		},
		{
			// Scoped to JS/TS: custom directives make the plugin scan comments
			// itself instead of using ESLint's directive API.
			name: "isentinel/eslint/comments/coverage",
			files: [GLOB_SRC],
			rules: {
				"eslint-comments/require-description": [
					"error",
					{
						additionalDirectives: COVERAGE_DIRECTIVES,
						ignore: ["eslint-enable"],
					},
				],
			},
		},
		...(stylistic !== false
			? [
					{
						name: "isentinel/eslint/comments/src",
						files: [GLOB_SRC],
						rules: commentLengthRules({
							maxLength: (Number(prettierOptions["jsdocPrintWidth"]) || 80) + 2,
							/* Remove when oxc wraps multi-line comments: https://github.com/oxc-project/oxc/issues/24633 */
							multiLineMaxLength: Number(prettierOptions["jsdocPrintWidth"]) || 80,
							semanticComments: SEMANTIC_COMMENTS,
							tabSize: prettierOptions.tabWidth ?? 4,
						}),
					} as TypedFlatConfigItem,
				]
			: []),
	];
}
