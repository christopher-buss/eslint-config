import { GLOB_LUA, GLOB_MARKDOWN } from "../../globs.ts";
import { robloxRules } from "../../rules/roblox.ts";
import {
	createTsParser,
	getTsConfig,
	interopDefault,
	mergeTypeAwareIgnores,
	parserPlain,
} from "../../utils.ts";
import { explainablePlugin } from "../explain.ts";
import { lazyPlugin } from "../lazy-plugin.ts";
import type {
	OptionsComponentExtensions,
	OptionsFilesTypeAware,
	OptionsOverridesTypeAware,
	OptionsStylistic,
	OptionsTypeScriptParserOptions,
	OptionsTypeScriptWithTypes,
	TypedFlatConfigItem,
} from "../types.ts";
import { loadSmallRulesPlugin } from "./small-rules.ts";

export async function roblox(
	options: OptionsComponentExtensions &
		OptionsFilesTypeAware &
		OptionsOverridesTypeAware &
		OptionsStylistic &
		OptionsTypeScriptParserOptions &
		OptionsTypeScriptWithTypes = {},
	formatLua = true,
): Promise<Array<TypedFlatConfigItem>> {
	const {
		componentExts: componentExtensions = [],
		outOfProjectFiles,
		overrides = {},
		overridesTypeAware = {},
		parserOptions = {},
		parserOptionsNonTypeAware = {},
		parserOptionsTypeAware = {},
		stylistic = true,
		typeAware = true,
	} = options;

	const pluginSmallRules = loadSmallRulesPlugin();
	const [parserTs, pluginRobloxTs, pluginSentinel] = await Promise.all([
		interopDefault(import("@typescript-eslint/parser")),
		explainablePlugin("roblox", async () => interopDefault(import("eslint-plugin-roblox-ts"))),
		explainablePlugin("sentinel", async () => interopDefault(import("eslint-plugin-sentinel"))),
	] as const);

	const files = options.files ?? [
		"**/*/*.{,c,m}ts",
		"**/*/*.{,c,m}tsx",
		...componentExtensions.map((extension) => `**/*/*.${extension}`),
	];

	// When `files` scopes Roblox linting, the type-aware rules follow that scope
	// unless `filesTypeAware` is given explicitly.
	const filesTypeAware = options.filesTypeAware ??
		options.files ?? ["**/*/*.{,c,m}ts", "**/*/*.{,c,m}tsx"];
	const ignoresTypeAware = mergeTypeAwareIgnores(
		[`${GLOB_MARKDOWN}/**`],
		options.ignoresTypeAware,
	);
	const tsconfigPath = typeAware ? getTsConfig(options.tsconfigPath) : undefined;
	const isTypeAware = tsconfigPath !== undefined;

	function makeParser(
		usesTypeInformation: boolean,
		parserFiles: Array<Array<string> | string>,
		ignores?: Array<string>,
	): TypedFlatConfigItem {
		return createTsParser({
			componentExtensions,
			configName: "roblox",
			files: parserFiles,
			ignores,
			outOfProjectFiles,
			parser: parserTs,
			parserOptions,
			parserOptionsNonTypeAware,
			parserOptionsTypeAware,
			tsconfigPath,
			typeAware: usesTypeInformation,
		});
	}

	const typeAwareRules: NonNullable<TypedFlatConfigItem["rules"]> = {
		"roblox/lua-truthiness": "warn",
		"roblox/misleading-lua-tuple-checks": "error",
		"roblox/no-array-pairs": "warn",
		"roblox/no-object-math": "error",
		"roblox/no-post-fix-new": "error",
		"roblox/no-preceding-spread-element": "error",
		"roblox/no-undeclared-scope": "error",
		"roblox/size-method": "error",
		"sentinel/explicit-size-check": "error",
	};

	const configs: Array<TypedFlatConfigItem> = [
		{
			name: "isentinel/roblox/setup",
			plugins: {
				"roblox": pluginRobloxTs,
				"sentinel": pluginSentinel,
				"small-rules": pluginSmallRules,
			},
		},
		// assign type-aware parser for type-aware files and type-unaware
		// parser for the rest
		...(isTypeAware
			? [makeParser(false, files), makeParser(true, filesTypeAware, ignoresTypeAware)]
			: [makeParser(false, files)]),
		{
			name: "isentinel/roblox",
			files,
			rules: {
				...robloxRules({ stylistic }),

				...overrides,
			},
		},
		...(isTypeAware
			? [
					{
						name: "isentinel/roblox/rules-type-aware",
						files: filesTypeAware,
						ignores: ignoresTypeAware,
						rules: {
							...typeAwareRules,
							...overridesTypeAware,
						},
					},
				]
			: []),
	];

	if (formatLua) {
		const pluginFormatLua = lazyPlugin("eslint-plugin-format-lua");

		configs.push(
			{
				name: "isentinel/roblox/format-lua/setup",
				plugins: {
					"format-lua": pluginFormatLua,
				},
			},
			{
				name: "isentinel/roblox/format-lua",
				files: [GLOB_LUA],
				languageOptions: {
					parser: parserPlain,
				},
				rules: {
					"format-lua/stylua": "error",
				},
			},
		);
	}

	return configs;
}
