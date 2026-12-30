import { GLOB_TOML } from "../../globs.ts";
import type { FlawlessRuleOptions } from "../../rules/flawless.ts";
import { maxCommentLengthRules } from "../../rules/flawless.ts";
import { interopDefault, resolveWithDefaults } from "../../utils.ts";
import { deferInExplainMode } from "../explain.ts";
import { lazyPlugin } from "../lazy-plugin.ts";
import type {
	OptionsFiles,
	OptionsOverrides,
	OptionsStylistic,
	TypedFlatConfigItem,
} from "../types.ts";

export async function toml({
	antiSlop = false,
	files = [GLOB_TOML],
	formatted = false,
	overrides = {},
	stylistic = true,
}: FlawlessRuleOptions &
	OptionsFiles &
	OptionsOverrides &
	OptionsStylistic & {
		/**
		 * Oxfmt formats TOML. Drops the rules oxfmt fixes the same way, and the
		 * array and indent rules its layout conflicts with.
		 */
		formatted?: boolean;
	} = {}): Promise<Array<TypedFlatConfigItem>> {
	const defaults = resolveWithDefaults(stylistic, {});
	const { indent = 2 } = defaults === false ? {} : defaults;
	const indentValue = typeof indent === "number" ? indent : 2;

	const eslintPluginFlawless = lazyPlugin("eslint-plugin-flawless");
	const pluginToml = lazyPlugin("eslint-plugin-toml");
	const parserToml = await deferInExplainMode("toml-eslint-parser", async () => {
		return interopDefault(import("toml-eslint-parser"));
	});

	return [
		{
			name: "isentinel/toml/setup",
			plugins: {
				flawless: eslintPluginFlawless,
				toml: pluginToml,
			},
		},
		{
			name: "isentinel/toml/rules",
			files,
			languageOptions: {
				parser: parserToml,
			},
			rules: {
				"isentinel/spaced-comment": "off",

				"toml/keys-order": "error",
				"toml/no-unreadable-number-separator": "error",
				"toml/precision-of-fractional-seconds": "error",
				"toml/precision-of-integer": "error",
				"toml/tables-order": "error",

				...(formatted
					? {}
					: {
							"toml/comma-style": "error",
							"toml/no-space-dots": "error",
						}),

				...(stylistic !== false
					? {
							// Oxfmt keeps blank lines at the start and end of the
							// file, and allows two in a row.
							"style/no-multiple-empty-lines": [
								"error",
								{ max: 1, maxBOF: 0, maxEOF: 0 },
							],

							"toml/padding-line-between-pairs": "error",
							"toml/padding-line-between-tables": "error",
							"toml/quoted-keys": "error",
							"toml/spaced-comment": "error",
							// Oxfmt cannot parse `[[ a ]]`; this fix lets it.
							"toml/table-bracket-spacing": "error",
						}
					: {}),

				...(stylistic !== false && !formatted
					? {
							"style/eol-last": "error",
							"toml/array-bracket-newline": "error",
							"toml/array-bracket-spacing": "error",
							"toml/array-element-newline": "error",
							"toml/indent": ["error", indentValue],
							"toml/inline-table-curly-spacing": "error",
							"toml/key-spacing": "error",
						}
					: {}),

				...(antiSlop ? maxCommentLengthRules() : {}),

				...overrides,
			},
		},
	];
}
