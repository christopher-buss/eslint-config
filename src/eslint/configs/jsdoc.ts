import { codeBlockOptions, JSDOC_CODE_BLOCK_CONFIG } from "../../code-blocks.ts";
import { GLOB_JSDOC_EXAMPLE, GLOB_SRC } from "../../globs.ts";
import { jsdocRules } from "../../rules/jsdoc.ts";
import { jsdocExamples } from "../jsdoc-examples.ts";
import { lazyPlugin } from "../lazy-plugin.ts";
import type {
	JsdocOptions,
	OptionsComponentExtensions,
	OptionsProjectType,
	OptionsStylistic,
	TypedFlatConfigItem,
} from "../types.ts";

export function jsdoc({
	componentExts: componentExtensions = [],
	examples = true,
	full = false,
	stylistic = true,
	type = "game",
}: JsdocOptions &
	OptionsComponentExtensions &
	OptionsProjectType &
	OptionsStylistic = {}): Array<TypedFlatConfigItem> {
	const pluginJsdoc = lazyPlugin("eslint-plugin-jsdoc");

	return [
		{
			name: "isentinel/jsdoc/setup",
			plugins: {
				jsdoc: pluginJsdoc,
			},
		},
		{
			name: "isentinel/jsdoc",
			files: [GLOB_SRC],
			rules: jsdocRules({ full, stylistic, type }),
		},
		...(examples
			? [
					jsdocExamples(componentExtensions),
					{
						name: JSDOC_CODE_BLOCK_CONFIG,
						files: [GLOB_JSDOC_EXAMPLE],
						...codeBlockOptions(),
					},
				]
			: []),
	];
}
