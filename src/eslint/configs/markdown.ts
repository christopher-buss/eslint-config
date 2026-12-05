import type PluginMarkdown from "@eslint/markdown";

import { codeBlockOptions, MARKDOWN_CODE_BLOCK_CONFIG } from "../../code-blocks.ts";
import { GLOB_MARKDOWN, GLOB_MARKDOWN_BLOCKS, GLOB_MARKDOWN_IN_MARKDOWN } from "../../globs.ts";
import type { FlawlessRuleOptions } from "../../rules/flawless.ts";
import { lazyPlugin } from "../lazy-plugin.ts";
import { markdownProcessor } from "../markdown-processor.ts";
import type {
	OptionsComponentExtensions,
	OptionsFiles,
	OptionsOverrides,
	OptionsProjectType,
	TypedFlatConfigItem,
} from "../types.ts";

/**
 * The plugin's own name for its processor, restated so it can be read without
 * loading the plugin. `test/lazy-plugin.spec.ts` asserts the two match.
 */
export const MARKDOWN_PROCESSOR_NAME = "@eslint/markdown/markdown";

export function markdown({
	antiSlop = false,
	componentExts: componentExtensions = [],
	files = [GLOB_MARKDOWN],
	overrides = {},
	type = "game",
}: FlawlessRuleOptions &
	OptionsComponentExtensions &
	OptionsFiles &
	OptionsOverrides &
	OptionsProjectType = {}): Array<TypedFlatConfigItem> {
	const markdownPlugin = lazyPlugin<typeof PluginMarkdown>("@eslint/markdown");

	return [
		{
			name: "isentinel/markdown/setup",
			plugins: {
				markdown: markdownPlugin,
			},
		},
		{
			name: "isentinel/markdown/processor",
			files,
			ignores: [GLOB_MARKDOWN_IN_MARKDOWN],
			// Lints the code blocks and the Markdown file itself, and settles
			// unused-directive reports across those passes.
			processor: markdownProcessor(markdownPlugin, `${MARKDOWN_PROCESSOR_NAME}+content`),
		},
		{
			name: "isentinel/markdown/parser",
			files,
			language: "markdown/gfm",
			languageOptions: {
				frontmatter: "yaml",
			},
			rules: {
				// Recommended rules - enabled for both game and package
				"markdown/fenced-code-language": "error",
				"markdown/no-duplicate-definitions": "error",
				"markdown/no-empty-definitions": "error",
				"markdown/no-empty-images": "error",
				"markdown/no-empty-links": "error",

				// Would be nice if it worked only in cases that there is a
				// markdown equivalent.
				"markdown/no-html": "off",

				"markdown/no-invalid-label-refs": "error",
				"markdown/no-missing-atx-heading-space": "error",

				// https://github.com/eslint/markdown/issues/294
				"markdown/no-missing-label-refs": "off",

				"markdown/no-missing-link-fragments": "error",
				"markdown/no-multiple-h1": "error",
				"markdown/no-reversed-media-syntax": "error",
				"markdown/no-unused-definitions": "warn",
				"markdown/require-alt-text": "error",
				"markdown/table-column-count": "error",

				"style/indent": "off",

				"unicorn/no-missing-local-resource": "error",

				// The JS/TS half of this anti-slop rule lives in the flawless
				// config; only ESLint lints Markdown prose.
				...(antiSlop ? { "flawless/no-em-dash": "error" as const } : {}),

				// Package-specific stricter rules
				...(type === "package"
					? {
							"markdown/heading-increment": "error",
							"markdown/no-bare-urls": "error",
							"markdown/no-duplicate-headings": "error",
						}
					: {}),
			},
		},
		{
			name: MARKDOWN_CODE_BLOCK_CONFIG,
			files: [
				GLOB_MARKDOWN_BLOCKS,
				...componentExtensions.map((extension) => `${GLOB_MARKDOWN}/**/*.${extension}`),
			],
			...codeBlockOptions(overrides),
		},
	];
}
