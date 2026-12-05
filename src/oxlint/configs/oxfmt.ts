import { createRequire } from "node:module";

import { defaultPluginRenaming } from "../../eslint/plugin-renaming.ts";
import { FORMATTED_FILES } from "../../formatted-files.ts";
import { stylisticRuleNames } from "../../generated/stylistic.ts";
import { isRecord } from "../../guards.ts";
import { EXTRA_FORMATTER_CONFLICTS } from "../../prettier-config.ts";
import type { EditorConfigOverride } from "../../prettier-config.ts";
import type { OptionsComponentExtensions, OptionsFiles, Rules } from "../../types.ts";
import { renameRules, scriptQuoteOverrides } from "../../utils.ts";
import type { TypedOxlintConfigItem } from "../types.ts";
import { createOxlintConfigs, resolveJsPluginSpecifier, splitOxlintRules } from "../utils.ts";

const require = createRequire(import.meta.url);

export function oxlintOxfmt(
	options?: OptionsComponentExtensions &
		OptionsFiles & {
			/**
			 * The `.editorconfig` sections as oxfmt overrides. The rule's
			 * config loader ranks them below the inline options, but the oxfmt
			 * CLI ranks them above the root options, so the rule gets them as
			 * its own overrides.
			 */
			editorConfigOverrides?: Array<EditorConfigOverride>;
			oxfmtOptions?: Record<string, unknown>;
			/**
			 * Oxfmt runs as its own tool: keep the formatter-conflict
			 * disables but leave `oxfmt/oxfmt` off.
			 */
			standalone?: boolean;
		},
): Array<TypedOxlintConfigItem> {
	const {
		componentExts: componentExtensions = [],
		editorConfigOverrides = [],
		files: oxfmtFiles,
		oxfmtOptions = {},
		standalone = false,
	} = options ?? {};

	// Disable rules that conflict with formatting — loaded sync via require()
	const configPrettier: unknown = require("eslint-config-prettier/flat");
	const configPrettierRules =
		isRecord(configPrettier) && isRecord(configPrettier["rules"])
			? configPrettier["rules"]
			: {};

	const rulesToIgnore = new Set(["curly", "style/quotes"]);
	const canonicalDisables: Rules = {};
	const prettierRuleNames = [
		...Object.keys(renameRules(configPrettierRules, defaultPluginRenaming)),
		...EXTRA_FORMATTER_CONFLICTS,
	];
	for (const key of prettierRuleNames) {
		if (!rulesToIgnore.has(key)) {
			canonicalDisables[key] = "off";
		}
	}

	// Translate the prettier disables to oxlint rule names; unmapped "off"
	// rules are dropped by the splitter.
	const { jsPluginRules, jsPlugins, nativeRules } = splitOxlintRules(canonicalDisables);

	// The splitter drops unmapped "off" rules, but the `@stylistic` disables
	// must survive: other configs (react, user overrides) enable unmapped
	// `style/*` rules that ESLint's formatter-compat layer turns off, and this
	// config runs last to mirror that (e.g. `style/jsx-newline`). Names are
	// checked against the plugin's rule list so oxlint never sees an unknown
	// rule — from the build-time snapshot rather than a `require` of the
	// plugin, which would load all 97 rule implementations (~78ms) to read
	// nothing but their names.
	for (const [rule, value] of Object.entries(canonicalDisables)) {
		if (!rule.startsWith("style/") || jsPluginRules[rule] !== undefined) {
			continue;
		}

		if (stylisticRuleNames.has(rule.slice("style/".length))) {
			jsPluginRules[rule] = value;
		}
	}

	const hasStylePlugin = jsPlugins.some(
		(plugin) => typeof plugin !== "string" && plugin.name === "style",
	);
	if (!hasStylePlugin) {
		jsPlugins.push({
			name: "style",
			specifier: resolveJsPluginSpecifier("@stylistic/eslint-plugin"),
		});
	}

	const oxfmtPlugin = {
		name: "oxfmt",
		specifier: resolveJsPluginSpecifier("eslint-plugin-oxfmt"),
	};

	// The sections come first, as in the oxfmt CLI: later overrides win.
	const inlineOverrides = oxfmtOptions["overrides"];
	const ruleOverrides = [
		...editorConfigOverrides,
		...(Array.isArray(inlineOverrides) ? inlineOverrides : []),
	];

	const jsFiles = oxfmtFiles?.flat() ?? [...FORMATTED_FILES.javascript];
	const tsFiles = oxfmtFiles?.flat() ?? [
		...FORMATTED_FILES.typescript,
		...componentExtensions.map((extension) => `**/*.${extension}`),
	];

	function createFragments(name: string, files: Array<string>): Array<TypedOxlintConfigItem> {
		return [
			{
				name,
				files,
				// The split rules are keyed by translated oxlint names, which
				// the eslint-side `Rules` typing cannot express.
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Rules and OxlintRules share a runtime shape; only the key naming differs.
				rules: {
					...nativeRules,
					"arrow-body-style": "off",
					"prefer-arrow-callback": "off",
				} as NonNullable<TypedOxlintConfigItem["rules"]>,
			},
			{
				name: `${name}/js-plugin`,
				files,
				jsPlugins: standalone ? jsPlugins : [...jsPlugins, oxfmtPlugin],
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Rules and OxlintRules share a runtime shape; only the key naming differs.
				rules: {
					...jsPluginRules,
					...(standalone
						? {}
						: {
								"oxfmt/oxfmt": [
									"error",
									{
										...oxfmtOptions,
										disableNestedConfig: true,
										...(ruleOverrides.length > 0
											? { overrides: ruleOverrides }
											: {}),
									},
								],
							}),
				} as NonNullable<TypedOxlintConfigItem["rules"]>,
			},
		];
	}

	const quoteOverrides = scriptQuoteOverrides(
		editorConfigOverrides,
		oxfmtOptions["singleQuote"] === true,
	);
	return [
		...createFragments("isentinel/oxfmt/javascript", jsFiles),
		...createFragments("isentinel/oxfmt/typescript", tsFiles),
		...quoteOverrides.flatMap(({ excludeFiles, files }, index) => {
			return createOxlintConfigs({
				name: `isentinel/oxfmt/quote-override-${index}`,
				excludeFiles,
				files,
				keepUnmappedOff: true,
				rules: { "style/quotes": "off" },
			});
		}),
	];
}
