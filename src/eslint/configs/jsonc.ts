import { GLOB_JSON, GLOB_JSON5, GLOB_JSONC, GLOB_TSCONFIG } from "../../globs.ts";
import type { OverrideScope } from "../../utils.ts";
import { interopDefault, resolveWithDefaults } from "../../utils.ts";
import { deferInExplainMode } from "../explain.ts";
import { lazyPlugin } from "../lazy-plugin.ts";
import type {
	OptionsFiles,
	OptionsOverrides,
	OptionsStylistic,
	TypedFlatConfigItem,
} from "../types.ts";

export async function jsonc({
	bracketSpacing = true,
	files = [GLOB_JSON, GLOB_JSON5, GLOB_JSONC],
	formatIndent,
	layoutOverrides = [],
	overrides = {},
	singleQuote = false,
	stylistic = true,
}: OptionsFiles &
	OptionsOverrides &
	OptionsStylistic & {
		/** Space inside braces; follows the formatter's `bracketSpacing`. */
		bracketSpacing?: boolean;
		/** The indent oxfmt writes, used unless `stylistic.indent` is set. */
		formatIndent?: "tab" | number;
		/**
		 * Overrides that change oxfmt's JSON layout. The layout rules are off
		 * where they apply.
		 */
		layoutOverrides?: Array<OverrideScope>;
		/** JSON5 quotes; follows the formatter's `singleQuote`. */
		singleQuote?: boolean;
	} = {}): Promise<Array<TypedFlatConfigItem>> {
	const defaults = resolveWithDefaults(stylistic, {});
	const { indent = formatIndent ?? "tab" } = defaults === false ? {} : defaults;
	const indentValue = typeof indent === "number" || indent === "tab" ? indent : "tab";

	const pluginJsonc = lazyPlugin("eslint-plugin-jsonc");
	const parserJsonc = await deferInExplainMode("jsonc-eslint-parser", async () => {
		return interopDefault(import("jsonc-eslint-parser"));
	});

	return [
		{
			name: "isentinel/jsonc/setup",
			plugins: {
				jsonc: pluginJsonc,
			},
		},
		{
			name: "isentinel/jsonc/rules",
			files,
			languageOptions: {
				parser: parserJsonc,
			},
			rules: {
				"jsonc/no-bigint-literals": "error",
				"jsonc/no-binary-expression": "error",
				"jsonc/no-binary-numeric-literals": "error",
				"jsonc/no-dupe-keys": "error",
				"jsonc/no-escape-sequence-in-identifier": "error",
				"jsonc/no-floating-decimal": "error",
				"jsonc/no-hexadecimal-numeric-literals": "error",
				"jsonc/no-infinity": "error",
				"jsonc/no-multi-str": "error",
				"jsonc/no-nan": "error",
				"jsonc/no-number-props": "error",
				"jsonc/no-numeric-separators": "error",
				"jsonc/no-octal": "error",
				"jsonc/no-octal-escape": "error",
				"jsonc/no-octal-numeric-literals": "error",
				"jsonc/no-parenthesized": "error",
				"jsonc/no-plus-sign": "error",
				"jsonc/no-regexp-literals": "error",
				"jsonc/no-sparse-arrays": "error",
				"jsonc/no-template-literals": "error",
				"jsonc/no-undefined-value": "error",
				"jsonc/no-unicode-codepoint-escapes": "error",
				"jsonc/no-useless-escape": "error",
				"jsonc/space-unary-ops": "error",
				"jsonc/valid-json-number": "error",

				...(stylistic !== false
					? {
							"jsonc/array-bracket-spacing": ["error", "never"],
							"jsonc/comma-dangle": "off",
							"jsonc/comma-style": ["error", "last"],
							"jsonc/indent": ["error", indentValue],
							"jsonc/key-spacing": [
								"error",
								{ afterColon: true, beforeColon: false },
							],
							"jsonc/object-curly-newline": [
								"error",
								{ consistent: true, multiline: true },
							],
							"jsonc/object-curly-spacing": [
								"error",
								bracketSpacing ? "always" : "never",
							],
							"jsonc/object-property-newline": [
								"error",
								{ allowMultiplePropertiesPerLine: true },
							],
							"jsonc/quote-props": "error",
							"jsonc/quotes": "error",
						}
					: {}),

				...overrides,
			},
		},
		...(stylistic !== false && singleQuote
			? [
					{
						name: "isentinel/jsonc/json5-quotes",
						files: [GLOB_JSON5],
						rules: { "jsonc/quotes": ["error", "single"] },
					} satisfies TypedFlatConfigItem,
				]
			: []),
		...(stylistic === false
			? []
			: layoutOverrides.map(({ excludeFiles, files: overrideFiles }, index) => {
					return {
						name: `isentinel/jsonc/oxfmt-override-${index}`,
						files: files.flatMap((file) => {
							return overrideFiles.map((glob) => {
								return [glob, ...[file].flat()];
							});
						}),
						ignores: excludeFiles,
						rules: {
							"jsonc/indent": "off",
							"jsonc/object-curly-spacing": "off",
							"jsonc/quotes": "off",
						},
					} satisfies TypedFlatConfigItem;
				})),
		{
			name: "isentinel/jsonc/tsconfig",
			files: [GLOB_TSCONFIG],
			languageOptions: {
				parser: parserJsonc,
			},
			rules: {
				"flawless/no-redundant-tsconfig-options": "error",
			},
		},
	];
}
