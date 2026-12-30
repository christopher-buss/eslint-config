import { GLOB_JSX, GLOB_MARKDOWN, GLOB_TSX } from "../../globs.ts";
import { reactRules, reactSettings } from "../../rules/react.ts";
import { ensurePackages, getTsConfig, interopDefault, mergeTypeAwareIgnores } from "../../utils.ts";
import { explainablePlugin } from "../explain.ts";
import { lazyPlugin } from "../lazy-plugin.ts";
import type {
	ConfigSettings,
	OptionsComponentExtensions,
	OptionsFiles,
	OptionsStylistic,
	OptionsTypeScriptParserOptions,
	OptionsTypeScriptWithTypes,
	ReactConfig,
	TypedFlatConfigItem,
} from "../types.ts";
import { loadSmallRulesPlugin } from "./small-rules.ts";

export async function react(
	options: OptionsComponentExtensions &
		OptionsFiles &
		OptionsStylistic &
		OptionsTypeScriptParserOptions &
		OptionsTypeScriptWithTypes &
		ReactConfig & { settings?: ConfigSettings | undefined } = {},
): Promise<Array<TypedFlatConfigItem>> {
	const {
		filenameCase = "kebabCase",
		files = [GLOB_JSX, GLOB_TSX],
		filesTypeAware = [GLOB_TSX],
		ignoresTypeAware: userIgnoresTypeAware,
		overrides = {},
		overridesTypeAware,
		reactCompiler = true,
		stylistic = true,
		testing = false,
		typeAware = true,
	} = options;
	const domPackage = options.settings?.["testing-library"]?.domPackage;
	const ignoresTypeAware = mergeTypeAwareIgnores([`${GLOB_MARKDOWN}/**`], userIgnoresTypeAware);

	await ensurePackages(["eslint-plugin-react-x", "eslint-plugin-react-jsx"]);

	if (stylistic !== false) {
		await ensurePackages(["eslint-plugin-react-naming-convention"]);
	}

	if (testing) {
		await ensurePackages(["eslint-plugin-testing-library"]);
	}

	const pluginSmallRules = loadSmallRulesPlugin();
	const pluginStylistic = lazyPlugin("@stylistic/eslint-plugin");
	const pluginUnicorn = lazyPlugin("eslint-plugin-unicorn");
	const pluginFlawless = lazyPlugin("eslint-plugin-flawless");
	const pluginUnusedImports = lazyPlugin("eslint-plugin-unused-imports");
	// Eager. `ts`: `typescript()` reads this plugin while composing, and a
	// prefix registered twice has to be the same object. The react plugins
	// export only an `import` condition, which `lazyPlugin`'s `require` cannot
	// resolve.
	const [pluginReactCore, pluginReactJsx, pluginTs] = await Promise.all([
		explainablePlugin("react", async () => interopDefault(import("eslint-plugin-react-x"))),
		explainablePlugin("react-jsx", async () => {
			return interopDefault(import("eslint-plugin-react-jsx"));
		}),
		interopDefault(import("@typescript-eslint/eslint-plugin")),
	] as const);

	const tsconfigPath = typeAware ? getTsConfig(options.tsconfigPath) : undefined;
	const isTypeAware = tsconfigPath !== undefined;

	const typeAwareRules: NonNullable<TypedFlatConfigItem["rules"]> = {
		"react/no-implicit-children": "error",
		"react/no-implicit-key": "error",
		"react/no-implicit-ref": "error",
		"react/no-leaked-conditional-rendering": "warn",
		"react/no-unused-props": "error",
	};

	return [
		{
			name: "isentinel/react/setup",
			plugins: {
				"flawless": pluginFlawless,
				"react": pluginReactCore,
				"react-jsx": pluginReactJsx,
				"small-rules": pluginSmallRules,
				"style": pluginStylistic,
				"ts": pluginTs,
				"unicorn": pluginUnicorn,
				"unused-imports": pluginUnusedImports,
			},
		},
		...(stylistic !== false
			? [
					{
						name: "isentinel/react/setup/naming",
						plugins: {
							"react-naming-convention": await explainablePlugin(
								"react-naming-convention",
								async () => {
									return interopDefault(
										import("eslint-plugin-react-naming-convention"),
									);
								},
							),
						},
					},
				]
			: []),
		...(testing
			? [
					{
						name: "isentinel/react/setup/testing-library",
						plugins: {
							"testing-library": lazyPlugin("eslint-plugin-testing-library"),
						},
					},
				]
			: []),
		{
			name: "isentinel/react/rules",
			files,
			languageOptions: {
				parserOptions: {
					ecmaFeatures: {
						jsx: true,
					},
				},
				sourceType: "module",
			},
			rules: {
				...reactRules({
					domPackage,
					filenameCase,
					reactCompiler,
					stylistic,
					testing,
				}),

				// overrides
				...overrides,
			},
			settings: {
				"react-x": reactSettings(options),
				...(testing ? { "testing-library/utils-module": "testing-library-lua" } : {}),
			},
		},
		...(isTypeAware
			? [
					{
						name: "isentinel/react/type-aware-rules",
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
}
