import fs from "node:fs";
import { fileURLToPath } from "node:url";

import { GLOB_YAML } from "../../globs.ts";
import type { FlawlessRuleOptions } from "../../rules/flawless.ts";
import { maxCommentLengthRules } from "../../rules/flawless.ts";
import { interopDefault } from "../../utils.ts";
import { deferInExplainMode } from "../explain.ts";
import { lazyPlugin } from "../lazy-plugin.ts";
import type {
	OptionsFiles,
	OptionsFormatters,
	OptionsOverrides,
	OptionsStylistic,
	TypedFlatConfigItem,
} from "../types.ts";

export async function yaml({
	antiSlop = false,
	files = [GLOB_YAML, "**/github-actions-workflow"],
	overrides = {},
	prettierOptions = {},
	stylistic = true,
}: FlawlessRuleOptions &
	OptionsFiles &
	OptionsFormatters &
	OptionsOverrides &
	OptionsStylistic = {}): Promise<Array<TypedFlatConfigItem>> {
	const eslintPluginFlawless = lazyPlugin("eslint-plugin-flawless");
	const [pluginYaml, parserYaml] = await Promise.all([
		deferInExplainMode(bundledYamlPlugin(), async () => {
			return interopDefault(import("eslint-plugin-yml"));
		}),
		deferInExplainMode("yaml-eslint-parser", async () => {
			return interopDefault(import("yaml-eslint-parser"));
		}),
	] as const);

	return [
		{
			name: "isentinel/yaml/setup",
			plugins: {
				flawless: eslintPluginFlawless,
				yaml: pluginYaml,
			},
		},
		{
			name: "isentinel/yaml/rules",
			files,
			language: "yaml/yaml",
			languageOptions: {
				parser: parserYaml,
			},
			rules: {
				"style/spaced-comment": "off",
				"yaml/block-sequence": "error",
				"yaml/file-extension": "error",
				"yaml/no-boolean-key": "error",
				"yaml/no-empty-key": "error",
				"yaml/no-empty-sequence-entry": "error",
				"yaml/no-irregular-whitespace": "error",
				"yaml/plain-scalar": "error",

				...(stylistic !== false
					? {
							"flawless/yaml-block-key-blank-lines": "error",

							"style/max-len": [
								"error",
								{
									code: prettierOptions.printWidth ?? 100,
									comments: Number(prettierOptions["jsdocPrintWidth"]) || 80,
									ignorePattern: String.raw`^\s*(?:-\s+)?uses:\s`,
									ignoreUrls: true,
									tabWidth: 2,
								},
							],

							"yaml/block-mapping": "error",
							"yaml/block-mapping-colon-indicator-newline": "error",
							"yaml/block-mapping-question-indicator-newline": "error",
							"yaml/block-sequence-hyphen-indicator-newline": "error",
							"yaml/flow-mapping-curly-newline": "error",
							"yaml/flow-mapping-curly-spacing": "off",
							"yaml/flow-sequence-bracket-newline": "error",
							"yaml/flow-sequence-bracket-spacing": "error",
							"yaml/key-spacing": "error",
							"yaml/no-tab-indent": "error",
							"yaml/no-trailing-zeros": "error",
							"yaml/sort-keys": [
								"error",
								{
									order: [
										"name",
										"id",
										{
											keyPattern: ".*",
											order: { natural: true, type: "asc" },
										},
									],
									pathPattern: "(?!$).*",
								},
								{
									order: { natural: true, type: "asc" },
									pathPattern: "(?!$).*",
								},
							],
							"yaml/spaced-comment": "error",
						}
					: {}),

				...(antiSlop ? maxCommentLengthRules() : {}),

				...overrides,
			},
		},
	];
}

/**
 * The file that holds the YAML plugin. The plugin is part of the build, so the
 * package name does not resolve in an installed copy.
 *
 * @returns The built file, or its source when there is no build.
 */
function bundledYamlPlugin(): string {
	const built = fileURLToPath(new URL("./yaml-plugin.mjs", import.meta.url));
	return fs.existsSync(built)
		? built
		: fileURLToPath(new URL("../yaml-plugin.ts", import.meta.url));
}
