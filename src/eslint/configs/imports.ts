import { GLOB_BUILD_CONFIGS, GLOB_DTS, GLOB_SRC } from "../../globs.ts";
import { importsRules } from "../../rules/imports.ts";
import { lazyPlugin } from "../lazy-plugin.ts";
import type { OptionsStylistic, TypedFlatConfigItem } from "../types.ts";

export function imports({ stylistic = true }: OptionsStylistic = {}): Array<TypedFlatConfigItem> {
	const pluginImport = lazyPlugin("eslint-plugin-import-lite");
	const pluginAntfu = lazyPlugin("eslint-plugin-antfu");

	return [
		{
			name: "isentinel/imports/rules",
			plugins: {
				antfu: pluginAntfu,
				import: pluginImport,
			},
			rules: importsRules({ stylistic }),
		},
		{
			// Same scope as oxlint's `isentinel/imports/oxlint/default-export`.
			name: "isentinel/imports/default-export",
			files: [GLOB_SRC],
			ignores: [GLOB_DTS, ...GLOB_BUILD_CONFIGS],
			rules: {
				"import/no-default-export": "error",
			},
		},
	];
}
