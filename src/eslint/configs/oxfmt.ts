import type { Options as PrettierOptions } from "prettier";
import type { UndefinedOnPartial } from "type-fest";

import { FORMATTED_FILES, resolveFormattedLanguages } from "../../formatted-files.ts";
import {
	GLOB_JSDOC_EXAMPLE,
	GLOB_JSON5,
	GLOB_MARKDOWN,
	GLOB_MARKDOWN_CODE,
	GLOB_SRC,
} from "../../globs.ts";
import { EXTRA_FORMATTER_CONFLICTS } from "../../prettier-config.ts";
import type { EditorConfigOverride } from "../../prettier-config.ts";
import {
	buildOxfmtOptions,
	JSON5_OXFMT_OPTIONS,
	markdownOxfmtOptions,
	TOML_OXFMT_OPTIONS,
	YAML_OXFMT_OPTIONS,
} from "../../rules/oxfmt.ts";
import type { OxfmtOptions } from "../../utils.ts";
import { interopDefault, parserPlain, renameRules, scriptQuoteOverrides } from "../../utils.ts";
import { lazyPlugin } from "../lazy-plugin.ts";
import { oxfmtCodeBlock } from "../oxfmt-code-block.ts";
import { oxfmtSingleFix } from "../oxfmt-single-fix.ts";
import { defaultPluginRenaming } from "../plugin-renaming.ts";
import type {
	OptionsComponentExtensions,
	OptionsFiles,
	OptionsFormatters,
	OptionsOverrides,
	TypedFlatConfigItem,
} from "../types.ts";

/** A code-block language: its name, its globs and its options layer. */
type CodeBlock = [name: string, files: Array<string>, layer: OxfmtOptions];

/** Options for {@link oxfmt}. */
type OxfmtConfigOptions = OptionsComponentExtensions &
	OptionsFiles &
	OptionsOverrides & {
		/**
		 * The `.editorconfig` sections as oxfmt overrides. The rule's config
		 * loader ranks them below the inline options, but the oxfmt CLI ranks
		 * them above the root options, so the rule gets them as its own
		 * overrides.
		 */
		editorConfigOverrides?: Array<EditorConfigOverride>;
		formatters?: OptionsFormatters | true;
		oxfmtConfigOptions?: OxfmtOptions;
		/** The oxfmt config's ignore patterns, for Markdown code blocks. */
		oxfmtIgnorePatterns?: Array<string>;
		oxfmtOptions?: OxfmtOptions;
		oxlint?: boolean;
		prettierOptions?: PrettierOptions;
		/**
		 * Oxfmt runs as its own tool: keep the formatter-conflict disables and
		 * the plain parsers but enable `oxfmt/oxfmt` nowhere.
		 */
		standalone?: boolean;
	};

export async function oxfmt(
	options?: UndefinedOnPartial<OxfmtConfigOptions>,
): Promise<Array<TypedFlatConfigItem>> {
	const {
		componentExts: componentExtensions = [],
		editorConfigOverrides = [],
		files: oxfmtFiles,
		formatters = {},
		oxfmtConfigOptions = {},
		oxfmtIgnorePatterns = [],
		oxfmtOptions: userOxfmtOptions,
		oxlint: enableOxlint = false,
		prettierOptions = {},
		standalone = false,
	} = options ?? {};

	const languages = resolveFormattedLanguages(formatters);

	const oxfmtOptions = buildOxfmtOptions({
		oxfmtConfigOptions,
		oxfmtOptions: userOxfmtOptions,
		prettierOptions,
	});
	// The sections come first, as in the oxfmt CLI: later overrides win.
	const inlineOverrides = oxfmtOptions["overrides"];
	const ruleOverrides = [
		...editorConfigOverrides,
		...(Array.isArray(inlineOverrides) ? inlineOverrides : []),
	];

	/**
	 * The `oxfmt/oxfmt` entry for a block, with an options layer over the
	 * base; none when oxfmt runs on its own.
	 *
	 * @param layer - Options applied over the base options.
	 * @returns The rule entry, or no rules.
	 */
	function formatRule(layer: OxfmtOptions = {}): NonNullable<TypedFlatConfigItem["rules"]> {
		// One root config, like the standalone CLI: nested configs are ignored.
		return standalone
			? {}
			: {
					"oxfmt/oxfmt": [
						"error",
						{
							...oxfmtOptions,
							...layer,
							disableNestedConfig: true,
							...(ruleOverrides.length > 0 ? { overrides: ruleOverrides } : {}),
						},
					],
				};
	}

	/**
	 * The `oxfmt/oxfmt` entry for Markdown code blocks, in every mode: oxfmt
	 * leaves them alone, and oxlint cannot read Markdown. A code block takes
	 * the root options of its language only: the rule does not load the
	 * config, so its overrides and the `.editorconfig` sections, which match
	 * by path, do not reach the block. The config's ignore patterns still do.
	 *
	 * @param layer - Options applied over the base options.
	 * @returns The rule entry.
	 */
	function codeBlockRule(layer: OxfmtOptions = {}): NonNullable<TypedFlatConfigItem["rules"]> {
		return {
			"oxfmt/oxfmt": [
				"error",
				{
					...oxfmtOptions,
					...layer,
					ignorePatterns: oxfmtIgnorePatterns,
					overrides: [],
					useConfig: false,
				},
			],
		};
	}

	const pluginOxfmt = lazyPlugin("eslint-plugin-oxfmt", (plugin) => {
		return oxfmtSingleFix(oxfmtCodeBlock(plugin));
	});
	const configPrettier = await interopDefault(import("eslint-config-prettier/flat"));

	const rulesToIgnore = ["curly", "style/quotes"];
	const rules = renameRules(configPrettier.rules, defaultPluginRenaming);
	for (const rule of rulesToIgnore) {
		delete rules[rule];
	}

	for (const rule of EXTRA_FORMATTER_CONFLICTS) {
		rules[rule] = "off";
	}

	const configs: Array<TypedFlatConfigItem> = [
		{
			name: "isentinel/oxfmt/setup",
			plugins: {
				oxfmt: pluginOxfmt,
			},
		},
	];

	// The script globs also match Markdown code blocks, so the conflict
	// disables reach them. The code-block configs below format those.
	const scriptBlocks = [
		["javascript", oxfmtFiles ?? [...FORMATTED_FILES.javascript]],
		[
			"typescript",
			oxfmtFiles ?? [
				...FORMATTED_FILES.typescript,
				...componentExtensions.map((extension) => `**/*.${extension}`),
			],
		],
	] as const;

	for (const [name, files] of scriptBlocks) {
		configs.push({
			name: `isentinel/oxfmt/${name}`,
			files,
			rules: {
				...rules,
				"arrow-body-style": "off",
				// When running alongside oxlint, oxlint formats JS/TS files;
				// ESLint keeps the formatting-conflict disables.
				...(enableOxlint ? {} : formatRule()),
				"prefer-arrow-callback": "off",
			},
		});
	}

	const quoteOverrides = scriptQuoteOverrides(
		editorConfigOverrides,
		oxfmtOptions["singleQuote"] === true,
	);
	for (const [index, { excludeFiles, files }] of quoteOverrides.entries()) {
		configs.push({
			name: `isentinel/oxfmt/quote-override-${index}`,
			files: files.map((glob) => [glob, GLOB_SRC]),
			ignores: [...excludeFiles, GLOB_MARKDOWN_CODE, GLOB_JSDOC_EXAMPLE],
			rules: { "style/quotes": "off" },
		});
	}

	if (languages.css) {
		configs.push(
			plainBlock("css", [...FORMATTED_FILES.css], formatRule()),
			plainBlock("scss", [...FORMATTED_FILES.scss], formatRule()),
			plainBlock("less", [...FORMATTED_FILES.less], formatRule()),
		);
	}

	if (languages.html) {
		configs.push(plainBlock("html", [...FORMATTED_FILES.html], formatRule()));
	}

	// The blocks below only enable the rule, so oxfmt on its own needs none.
	if (!standalone && languages.markdown) {
		configs.push({
			name: "isentinel/oxfmt/markdown",
			files: [...FORMATTED_FILES.markdown],
			rules: formatRule(markdownOxfmtOptions(prettierOptions["jsdocPrintWidth"])),
		});
	}

	if (languages.graphql) {
		configs.push(plainBlock("graphql", [...FORMATTED_FILES.graphql], formatRule()));
	}

	if (!standalone && languages.json) {
		configs.push(
			{
				name: "isentinel/oxfmt/json",
				files: [...FORMATTED_FILES.json],
				rules: formatRule(),
			},
			{
				name: "isentinel/oxfmt/json5",
				files: [GLOB_JSON5],
				rules: formatRule(JSON5_OXFMT_OPTIONS),
			},
		);
	}

	// The TOML config supplies the parser, so `toml/*` rules keep running.
	if (!standalone && languages.toml) {
		configs.push({
			name: "isentinel/oxfmt/toml",
			files: [...FORMATTED_FILES.toml],
			rules: formatRule(TOML_OXFMT_OPTIONS),
		});
	}

	if (!standalone && languages.yaml) {
		configs.push({
			name: "isentinel/oxfmt/yaml",
			files: [...FORMATTED_FILES.yaml],
			rules: formatRule(YAML_OXFMT_OPTIONS),
		});
	}

	const codeBlocks = markdownCodeBlocks(languages, componentExtensions).map(
		([name, files, layer]) => {
			return {
				name: `isentinel/oxfmt/markdown-code/${name}`,
				// Each language glob, inside a Markdown file.
				files: files.map((glob) => `${GLOB_MARKDOWN}/${glob}`),
				rules: codeBlockRule(layer),
			};
		},
	);
	if (languages.markdown) {
		configs.push(...codeBlocks);
	} else {
		// The script blocks above match code blocks too: Markdown that is not
		// formatted keeps its code blocks as they are.
		configs.push(
			{
				name: "isentinel/oxfmt/markdown-code",
				files: codeBlocks.flatMap((block) => block.files),
				rules: { "oxfmt/oxfmt": "off" },
			},
			{
				name: "isentinel/oxfmt/jsdoc-examples",
				files: [GLOB_JSDOC_EXAMPLE],
				rules: codeBlockRule(),
			},
		);
	}

	return configs;
}

/**
 * The code-block languages to format, with the options each one uses: the
 * same as a file of that language. Markdown blocks are left out: a config
 * that matches their virtual `*.md/*.md` files makes ESLint fail.
 *
 * @param languages - Which languages are formatted.
 * @param componentExtensions - Component extensions formatted as TypeScript.
 * @returns The code-block languages.
 */
function markdownCodeBlocks(
	languages: ReturnType<typeof resolveFormattedLanguages>,
	componentExtensions: Array<string>,
): Array<CodeBlock> {
	const blocks: Array<CodeBlock> = [
		["javascript", [...FORMATTED_FILES.javascript], {}],
		[
			"typescript",
			[
				...FORMATTED_FILES.typescript,
				...componentExtensions.map((extension) => `**/*.${extension}`),
			],
			{},
		],
	];

	if (languages.css) {
		blocks.push(
			["css", [...FORMATTED_FILES.css], {}],
			["scss", [...FORMATTED_FILES.scss], {}],
			["less", [...FORMATTED_FILES.less], {}],
		);
	}

	if (languages.html) {
		blocks.push(["html", [...FORMATTED_FILES.html], {}]);
	}

	if (languages.graphql) {
		blocks.push(["graphql", [...FORMATTED_FILES.graphql], {}]);
	}

	if (languages.json) {
		blocks.push(
			["json", [...FORMATTED_FILES.json], {}],
			["json5", [GLOB_JSON5], JSON5_OXFMT_OPTIONS],
		);
	}

	if (languages.toml) {
		blocks.push(["toml", [...FORMATTED_FILES.toml], TOML_OXFMT_OPTIONS]);
	}

	if (languages.yaml) {
		blocks.push(["yaml", [...FORMATTED_FILES.yaml], YAML_OXFMT_OPTIONS]);
	}

	return blocks;
}

/**
 * A block for a language ESLint has no parser for: the plain parser lets
 * `oxfmt/oxfmt` see the file, and keeps ESLint from parsing Markdown code
 * blocks in it as JavaScript.
 *
 * @param name - Appended to `isentinel/oxfmt/` to name the block.
 * @param files - Globs of the files the block applies to.
 * @param rules - Rules to enable for those files.
 * @returns The config block.
 */
function plainBlock(
	name: string,
	files: Array<string>,
	rules: NonNullable<TypedFlatConfigItem["rules"]>,
): TypedFlatConfigItem {
	return {
		name: `isentinel/oxfmt/${name}`,
		files,
		languageOptions: {
			parser: parserPlain,
		},
		rules,
	};
}

export { type OxfmtOptions } from "../../utils.ts";

export type { Options as PrettierOptions } from "prettier";
