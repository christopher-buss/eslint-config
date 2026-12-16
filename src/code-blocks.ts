import type { TypedFlatConfigItem } from "./types.ts";

export const MARKDOWN_CODE_BLOCK_CONFIG = "isentinel/markdown/disables";
export const JSDOC_CODE_BLOCK_CONFIG = "isentinel/jsdoc/examples/disables";

/**
 * Shared parser settings and rule relaxations for documentation code blocks.
 *
 * @param overrides - Rule overrides for the extracted code.
 * @returns The shared code block options.
 */
export function codeBlockOptions(
	overrides: NonNullable<TypedFlatConfigItem["rules"]> = {},
): Pick<TypedFlatConfigItem, "languageOptions" | "rules" | "settings"> {
	return {
		languageOptions: {
			parserOptions: {
				ecmaFeatures: {
					impliedStrict: true,
				},
			},
		},
		rules: {
			"antfu/no-top-level-await": "off",
			"antfu/top-level-function": "off",
			"flawless/filename-match-default-export": "off",
			"import/newline-after-import": "off",
			"import/no-default-export": "off",
			"jsdoc/convert-to-jsdoc-comments": "off",
			"no-alert": "off",
			"no-console": "off",
			"no-inline-comments": "off",
			"no-labels": "off",
			"no-lone-blocks": "off",
			"no-restricted-syntax": "off",
			"no-undef": "off",
			"no-unused-expressions": "off",
			"no-unused-labels": "off",
			"no-unused-vars": "off",
			"node/prefer-global/process": "off",
			"sonar/no-dead-store": "off",
			"sonar/no-unused-collection": "off",
			"strict": "off",
			"style/comma-dangle": "off",
			"style/eol-last": "off",
			"style/indent": "off",
			"style/padded-blocks": "off",
			"ts/consistent-type-imports": "off",
			"ts/no-namespace": "off",
			"ts/no-redeclare": "off",
			"ts/no-require-imports": "off",
			"ts/no-unused-vars": "off",
			"ts/no-use-before-define": "off",
			"unicode-bom": "off",
			"unused-imports/no-unused-imports": "off",
			"unused-imports/no-unused-vars": "off",

			...overrides,
		},
		settings: {
			// Code blocks have no type information, and under `typecheck`
			// `vitest/valid-title` asks for it.
			vitest: {
				typecheck: false,
			},
		},
	};
}
