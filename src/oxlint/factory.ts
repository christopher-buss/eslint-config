import process from "node:process";
import type {
	DummyRuleMap,
	ExternalPluginEntry,
	OxlintConfig,
	OxlintOverride,
	RuleCategories,
} from "oxlint";
import { defineConfig } from "oxlint";
import type { DefaultsFor } from "type-fest";

import { isSubdirectory, workspaceRelativeDirectory } from "../anchors.ts";
import { explainMode, readsFormatterConfig } from "../explain-mode.ts";
import { typeAwareNativeOxlintRuleNames } from "../generated/oxlint-native.ts";
import { GLOB_EXCLUDE, GLOB_SRC } from "../globs.ts";
import { isRecord } from "../guards.ts";
import { resolveIgnores } from "../ignore-patterns.ts";
import {
	editorConfigOverrides,
	PRETTIER_DEFAULTS,
	resolvePrettierSettings,
	withOxfmtStyle,
	withOxfmtWidths,
} from "../prettier-config.ts";
import { buildOxfmtOptions } from "../rules/oxfmt.ts";
import { mergeRestrictedDomImportRule } from "../rules/react.ts";
import type { Rules } from "../types.ts";
import {
	ensurePackages,
	findWorkspaceRootSync,
	getOverrides,
	hasTypeAwareBackend,
	isInEditorEnvironment,
	overrideRuleSeverity,
	resolveNodeMajor,
	resolveOxfmtConfigOptionsSync,
	resolveRootGlobs,
	resolveSubOptions,
	toSourceGlob,
	warnStandaloneOptions,
} from "../utils.ts";
import { oxlintComments } from "./configs/comments.ts";
import { oxlintDisables } from "./configs/disables.ts";
import { oxlintE18e } from "./configs/e18e.ts";
import { oxlintEslintPlugin } from "./configs/eslint-plugin.ts";
import { oxlintFlawless } from "./configs/flawless.ts";
import { oxlintGitignore } from "./configs/gitignore.ts";
import { oxlintImports } from "./configs/imports.ts";
import { oxlintJavascript } from "./configs/javascript.ts";
import { oxlintJsdoc } from "./configs/jsdoc.ts";
import { oxlintNode } from "./configs/node.ts";
import { oxlintOxc } from "./configs/oxc.ts";
import { oxlintOxfmt } from "./configs/oxfmt.ts";
import { oxlintPerfectionist } from "./configs/perfectionist.ts";
import { oxlintProjectStructure } from "./configs/project-structure.ts";
import { oxlintPromise } from "./configs/promise.ts";
import { oxlintReact } from "./configs/react.ts";
import { oxlintRoblox } from "./configs/roblox.ts";
import { oxlintSmallRules } from "./configs/small-rules.ts";
import { oxlintSonarjs } from "./configs/sonarjs.ts";
import { oxlintSpelling } from "./configs/spelling.ts";
import { oxlintStylistic } from "./configs/stylistic.ts";
import { oxlintTest, resolveTestFrameworks } from "./configs/test.ts";
import { oxlintTypescript } from "./configs/typescript.ts";
import { oxlintUnicorn } from "./configs/unicorn.ts";
import { applyExplainMode } from "./explain.ts";
import { takeOverrideDiagnostics, warnDroppedOverrides } from "./override-diagnostics.ts";
import { keptOxlintNames } from "./routing.ts";
import type {
	OxlintFactoryOptions,
	OxlintLinterOptions,
	OxlintPlugin,
	OxlintSettings,
	TypedOxlintConfigItem,
} from "./types.ts";
import {
	anchorOxlintGlob,
	createOxlintConfigs,
	hasExplicitOxlintConfig,
	isOffEntry,
	isUnscopedFragment,
	jsPluginKey,
	namedNativePlugins,
	resolveJsPluginSpecifier,
	scopeOverridePlugins,
	stripUnregisteredPluginRules,
} from "./utils.ts";

/**
 * The preset enables its rules explicitly, so every category is disabled to
 * stop oxlint's own defaults (notably `correctness: "warn"`) from firing on top
 * of the curated set. `DefaultsFor` makes a category that oxlint adds later a
 * type error here, rather than a category left on oxlint's default.
 */
const DEFAULT_CATEGORIES = {
	correctness: "off",
	nursery: "off",
	pedantic: "off",
	perf: "off",
	restriction: "off",
	style: "off",
	suspicious: "off",
} satisfies DefaultsFor<RuleCategories>;

/**
 * JsPlugins the preset keeps even under `jsPlugins: false`.
 *
 * `oxlint-comments` lints the `oxlint-disable` directives that native rules
 * still need, and the ESLint side cannot take it over: its rules use oxlint's
 * `createOnce` API, which ESLint rejects. Its rules visit `Program` once per
 * file, so the cost is negligible next to the jsPlugin rule set that native-only
 * mode exists to avoid.
 */
const NATIVE_ONLY_JS_PLUGINS: ReadonlySet<string> = new Set(["oxlint-comments"]);

/**
 * Generate an oxlint configuration based on the provided options.
 *
 * The resolved value is a plain oxlint config object suitable for
 * `oxlint.config.ts` (via `defineConfig`) or serialization to
 * `.oxlintrc.json`. Oxlint awaits a promised default export, so
 * `export default isentinel()` works as is. Oxlint does not await a promise
 * inside `extends`, so composing the config needs `await isentinel()`.
 *
 * @param factoryOptions - The options for generating the oxlint configuration.
 * @param userConfigs - Additional oxlint config fragments (merged as
 *   overrides).
 * @returns The oxlint configuration.
 */
export async function isentinel(
	factoryOptions?: OxlintFactoryOptions,
	...userConfigs: Array<TypedOxlintConfigItem>
): Promise<OxlintConfig> {
	const options = factoryOptions ?? { name: "isentinel" };
	const packages = requiredPeerPackages(options);
	if (packages.length > 0) {
		await ensurePackages(packages);
	}

	return buildOxlintConfig(options, ...userConfigs);
}

/**
 * The project type the rules target. `"app"` is an alias for `"game"`; unset,
 * it follows the roblox option.
 *
 * @param type - The `type` option.
 * @param enableRoblox - Whether the `roblox` option is on; it makes `"game"`
 *   the default.
 * @returns `"game"` or `"package"`.
 */
function resolveProjectType(
	type: OxlintFactoryOptions["type"],
	enableRoblox: boolean,
): "game" | "package" {
	if (type === "app") {
		return "game";
	}

	if (type !== undefined) {
		return type;
	}

	return enableRoblox ? "game" : "package";
}

/**
 * The optional peer packages whose jsPlugins the config will register.
 *
 * @param options - The factory options.
 * @returns The package names.
 */
function requiredPeerPackages(options: Omit<OxlintFactoryOptions, "name">): Array<string> {
	// Native-only mode drops every jsPlugin these packages back.
	if (options.jsPlugins === false) {
		return [];
	}

	const enableRoblox = options.roblox !== false;
	const robloxScoped = typeof options.roblox === "object" && options.roblox.files !== undefined;

	const packages: Array<string> = [];
	// The node rules cover the files outside the roblox scope.
	if (!enableRoblox || robloxScoped) {
		packages.push("eslint-plugin-n");
	}

	const { test } = options;
	if (test !== undefined && test !== false) {
		const { enableJest, enableVitest, jestOptions, vitestOptions } = resolveTestFrameworks({
			roblox: enableRoblox,
			type: resolveProjectType(options.type, enableRoblox),
			...(typeof test === "object" ? test : {}),
		});
		if (enableJest || enableVitest) {
			packages.push("@interfere/landmines");
		}

		if (enableJest) {
			packages.push("eslint-plugin-jest");
		}

		if (enableVitest) {
			packages.push("@vitest/eslint-plugin");
		}

		if (
			(enableJest && jestOptions.extended === true) ||
			(enableVitest && vitestOptions.extended === true)
		) {
			packages.push("eslint-plugin-jest-extended");
		}
	}

	if (options.react !== undefined && options.react !== false) {
		packages.push("eslint-plugin-react-x", "eslint-plugin-react-jsx");
		if (options.stylistic !== false) {
			packages.push("eslint-plugin-react-naming-convention");
		}

		if (resolveSubOptions(options, "react").testing === true) {
			packages.push("eslint-plugin-testing-library");
		}
	}

	if (options.eslintPlugin !== undefined && options.eslintPlugin !== false) {
		packages.push("eslint-plugin-eslint-plugin");
	}

	if (options.projectStructure !== undefined && options.projectStructure !== false) {
		packages.push("eslint-plugin-project-structure");
	}

	return packages;
}

/**
 * Throws when a package config sets `options`. Oxlint reads `options` only
 * from the root config, so they must live in the workspace-root config.
 *
 * @param configDirectory - The directory of the config being built.
 * @param workspaceRoot - The absolute workspace root.
 * @param linterOptions - The `options` the caller passed.
 * @throws {Error} When `configDirectory` is below the workspace root and
 *   `options` is set.
 */
function assertOptionsInRootConfig(
	configDirectory: string | undefined,
	workspaceRoot: string,
	linterOptions: OxlintLinterOptions | undefined,
): void {
	if (linterOptions === undefined || configDirectory === undefined) {
		return;
	}

	const packageDirectory = workspaceRelativeDirectory(configDirectory, workspaceRoot);
	if (packageDirectory === undefined) {
		return;
	}

	throw new Error(
		`[@isentinel/eslint-config] \`options\` is set in the config in \`${packageDirectory}\`, ` +
			"below the workspace root. Oxlint reads `options` only from the root config. " +
			"Move `options` to the workspace-root config.",
	);
}

/**
 * Whether native-only mode drops a preset fragment: it needs a jsPlugin, and at
 * least one of them is not kept in that mode.
 *
 * @param fragment - The preset fragment.
 * @returns Whether the fragment is dropped.
 */
function droppedByNativeOnly(fragment: TypedOxlintConfigItem): boolean {
	const fragmentJsPlugins = fragment.jsPlugins ?? [];
	return (
		fragmentJsPlugins.length > 0 &&
		fragmentJsPlugins.some((entry) => !NATIVE_ONLY_JS_PLUGINS.has(jsPluginKey(entry)))
	);
}

/**
 * Turn off the rules of a preset fragment that stay in ESLint. They are set to
 * `"off"` rather than removed, so `categories` cannot switch them back on.
 *
 * @param fragment - The preset fragment.
 * @param kept - The oxlint names of the rules that stay in ESLint.
 * @returns The fragment with those rules off.
 */
function withoutKeptRules(
	fragment: TypedOxlintConfigItem,
	kept: ReadonlySet<string>,
): TypedOxlintConfigItem {
	if (fragment.rules === undefined) {
		return fragment;
	}

	return {
		...fragment,
		rules: Object.fromEntries(
			Object.entries(fragment.rules).map(([rule, entry]) => {
				return [rule, kept.has(rule) ? "off" : entry];
			}),
		),
	};
}

/**
 * Resolve the jsPlugin specifiers of a preset fragment the config keeps.
 *
 * @param fragment - The preset fragment.
 * @returns The fragment with absolute jsPlugin specifiers.
 */
function withResolvedJsPlugins(fragment: TypedOxlintConfigItem): TypedOxlintConfigItem {
	if (fragment.jsPlugins === undefined || fragment.jsPlugins === null) {
		return fragment;
	}

	return {
		...fragment,
		jsPlugins: fragment.jsPlugins.map((entry) => {
			return typeof entry === "string"
				? entry
				: { ...entry, specifier: resolveJsPluginSpecifier(entry.specifier) };
		}),
	};
}

/**
 * Build the oxlint configuration once every package it needs is installed.
 *
 * @param factoryOptions - The options for generating the oxlint configuration.
 * @param userConfigs - Additional oxlint config fragments (merged as
 *   overrides).
 * @returns The oxlint configuration.
 */
function buildOxlintConfig(
	factoryOptions?: OxlintFactoryOptions,
	...userConfigs: Array<TypedOxlintConfigItem>
): OxlintConfig {
	const options = factoryOptions ?? { name: "isentinel" };
	const {
		antiSlop = false,
		categories,
		componentExts: componentExtensions = [],
		e18e: enableE18e = true,
		env,
		eslintPlugin: enableEslintPlugin = false,
		formatter = "eslint",
		formatters,
		gitignore: enableGitignore = true,
		globals,
		ignores,
		jsdoc: enableJsdoc = true,
		jsPlugins: userJsPlugins,
		jsx: enableJsx = true,
		keepInEslint,
		options: linterOptions,
		oxc: enableOxc = true,
		projectStructure: enableProjectStructure = false,
		react: enableReact = false,
		root: customRootGlobs,
		rules = {},
		spellCheck: enableSpellCheck,
		test: enableTest = false,
		warnDroppedOverrides: enableDroppedOverrideWarning = true,
	} = options;

	const { excludes: rootExcludes, files: rootGlobs } = resolveRootGlobs(customRootGlobs);
	const enableRoblox = options.roblox !== false;
	const reactOptions = resolveSubOptions(options, "react");
	const typescriptOptions = resolveSubOptions(options, "typescript");
	const testingLibrarySettings = options.settings?.["testing-library"];
	const configuredDomPackage =
		isRecord(testingLibrarySettings) && typeof testingLibrarySettings["domPackage"] === "string"
			? testingLibrarySettings["domPackage"]
			: undefined;
	const restrictedDomPackage =
		enableReact !== false && reactOptions.testing === true ? configuredDomPackage : undefined;

	// Native-only mode: oxlint runs its Rust rules (and tsgolint) and nothing
	// else. Every preset fragment that needs a jsPlugin is stripped, so the
	// ESLint side (`oxlint: "native"`) keeps those rules.
	const nativeOnly = userJsPlugins === false;

	// See the ESLint factory: files outside a scoped `roblox` glob form the
	// standard-TS/Node complement. `undefined` means no complement (default /
	// unscoped) or the whole tree is the complement (`roblox: false`).
	const robloxScopedFiles =
		typeof options.roblox === "object" && options.roblox.files !== undefined
			? options.roblox.files.flat()
			: undefined;
	const hasComplement = !enableRoblox || robloxScopedFiles !== undefined;
	const needsComplementOverlay = enableRoblox && robloxScopedFiles !== undefined;

	const typeAware = linterOptions?.typeAware ?? hasTypeAwareBackend();

	const workspaceRoot = findWorkspaceRootSync();
	const { configDirectory } = options;
	assertOptionsInRootConfig(configDirectory, workspaceRoot, linterOptions);
	// Two different roots on purpose. The assertion uses the workspace root, so
	// it gives the same answer from any run directory. Oxlint itself picks the
	// nearest config at or above the run directory as root, so emission follows
	// `process.cwd()`. Oxlint rejects every `options` key in a nested config. A
	// config below the run directory is nested, so it omits the key; rule
	// selection above still uses `typeAware`, so its rules match a root config's.
	// An explicit `-c` config is the only config oxlint loads, so it is the root.
	const isNestedConfig =
		configDirectory !== undefined &&
		isSubdirectory(configDirectory, process.cwd()) &&
		!hasExplicitOxlintConfig();

	let { defaultSeverity, isInEditor } = options;
	isInEditor ??= isInEditorEnvironment();
	// Parity with the ESLint factory: warnings fail outside the editor.
	if (defaultSeverity === undefined && !isInEditor) {
		defaultSeverity = "error";
	}

	const projectType = resolveProjectType(options.type, enableRoblox);

	if (formatter === "standalone") {
		warnStandaloneOptions(options);
	}

	// Standalone oxfmt never sees these, so the widths must not use them.
	const formatterOptions =
		formatter !== "standalone" && typeof formatters === "object" ? formatters : {};
	// Standalone oxfmt formats whatever these options say, so the widths and
	// style must always come from its config.
	const oxfmtFormats =
		formatter === "standalone" || (formatters !== false && options.stylistic !== false);
	// Shared with the ESLint factory: these settings feed rule options (for
	// example `flawless/arrow-return-style`'s `maxLen`), so both engines must
	// resolve them identically or their fixes disagree.
	const explain = explainMode(options.explain);
	const readsFormatter = readsFormatterConfig(explain);
	const prettierSettings: Record<string, unknown> = readsFormatter
		? resolvePrettierSettings(formatterOptions.prettierOptions)
		: { ...PRETTIER_DEFAULTS, ...formatterOptions.prettierOptions };
	const oxfmtConfigOptions =
		oxfmtFormats && readsFormatter ? resolveOxfmtConfigOptionsSync() : {};
	const oxfmtOptions = buildOxfmtOptions({
		oxfmtConfigOptions,
		oxfmtOptions: formatterOptions.oxfmtOptions,
		prettierOptions: prettierSettings,
	});

	const stylisticOptions = (() => {
		if (options.stylistic === false) {
			return false;
		}

		if (typeof options.stylistic === "object") {
			return options.stylistic;
		}

		return {};
	})();

	if (stylisticOptions !== false && !("jsx" in stylisticOptions)) {
		stylisticOptions.jsx = enableJsx;
	}

	const widthSettings = withOxfmtWidths(prettierSettings, oxfmtOptions);

	const configs = [
		oxlintJavascript({
			...getOverrides(options, "javascript"),
			isInEditor,
			roblox: enableRoblox,
			stylistic: stylisticOptions,
		}),
		oxlintImports({ roblox: enableRoblox, stylistic: stylisticOptions }),
		oxlintPromise(),
		oxlintSonarjs({ isInEditor, roblox: enableRoblox }),
		oxlintTypescript({
			...typescriptOptions,
			...getOverrides(options, "typescript"),
			componentExts: componentExtensions,
			roblox: enableRoblox,
			stylistic: stylisticOptions,
			typeAware,
		}),
		oxlintUnicorn({
			...resolveSubOptions(options, "unicorn"),
			roblox: enableRoblox,
			root: rootGlobs,
			rootExcludes,
			stylistic: stylisticOptions,
		}),
	];

	if (enableJsdoc !== false) {
		configs.push(
			oxlintJsdoc({
				...resolveSubOptions(options, "jsdoc"),
				stylistic: stylisticOptions,
				type: projectType,
			}),
		);
	}

	if (enableRoblox) {
		configs.push(
			oxlintRoblox({
				...getOverrides(options, "roblox"),
				componentExts: componentExtensions,
				stylistic: stylisticOptions,
			}),
		);
	}

	// Re-apply the non-roblox rules to the complement (files outside the roblox
	// scope), overriding the roblox-flavored base there. Keep the base order:
	// the TS fragment must follow the JS one so its "off" entries win.
	if (needsComplementOverlay) {
		configs.push(
			oxlintJavascript({
				...getOverrides(options, "javascript"),
				excludeFiles: robloxScopedFiles,
				isInEditor,
				roblox: false,
				stylistic: stylisticOptions,
			}),
			oxlintImports({
				excludeFiles: robloxScopedFiles,
				roblox: false,
				stylistic: stylisticOptions,
			}),
			oxlintSonarjs({ excludeFiles: robloxScopedFiles, isInEditor, roblox: false }),
			oxlintTypescript({
				...typescriptOptions,
				...getOverrides(options, "typescript"),
				componentExts: componentExtensions,
				excludeFiles: robloxScopedFiles,
				roblox: false,
				stylistic: stylisticOptions,
				typeAware,
			}),
			oxlintUnicorn({
				...resolveSubOptions(options, "unicorn"),
				excludeFiles: robloxScopedFiles,
				roblox: false,
				stylistic: stylisticOptions,
			}),
		);
	}

	if (enableE18e !== false && hasComplement) {
		configs.push(
			oxlintE18e({
				excludeFiles: robloxScopedFiles,
				isInEditor,
				nodeMajor: resolveNodeMajor(options.settings),
				type: projectType,
				...(enableE18e === true ? {} : enableE18e),
			}),
		);
	}

	// Node rules cover the complement regardless of the game/package distinction.
	if (hasComplement) {
		configs.push(
			oxlintNode({
				excludeFiles: robloxScopedFiles,
				nodeMajor: resolveNodeMajor(options.settings),
			}),
		);
	}

	if (enableTest !== false) {
		const testOptions = typeof enableTest === "object" ? enableTest : {};
		configs.push(
			oxlintTest({
				...getOverrides(options, "test"),
				isInEditor,
				roblox: enableRoblox,
				stylistic: stylisticOptions,
				type: projectType,
				...testOptions,
			}),
		);
	}

	if (stylisticOptions !== false) {
		configs.push(
			oxlintPerfectionist({
				...resolveSubOptions(options, "perfectionist"),
				type: projectType,
			}),
			// Only the JS/TS stylistic rules follow oxfmt's indent and quotes:
			// other consumers (TOML) format files oxfmt does not touch.
			oxlintStylistic(
				oxfmtFormats ? withOxfmtStyle(stylisticOptions, oxfmtOptions) : stylisticOptions,
			),
		);
	}

	if (enableReact !== false) {
		configs.push(
			oxlintReact({
				roblox: enableRoblox,
				settings: options.settings,
				stylistic: stylisticOptions,
				...reactOptions,
			}),
		);
	}

	if (enableSpellCheck !== false) {
		configs.push(
			oxlintSpelling({
				...resolveSubOptions(options, "spellCheck"),
				componentExts: componentExtensions,
				isInEditor,
			}),
		);
	}

	if (enableEslintPlugin !== false) {
		configs.push(
			oxlintEslintPlugin({
				...getOverrides(options, "eslintPlugin"),
			}),
		);
	}

	if (enableProjectStructure !== false) {
		configs.push(oxlintProjectStructure(resolveSubOptions(options, "projectStructure")));
	}

	if (enableOxc) {
		configs.push(oxlintOxc({ roblox: enableRoblox }));
		if (needsComplementOverlay) {
			configs.push(oxlintOxc({ excludeFiles: robloxScopedFiles, roblox: false }));
		}
	}

	configs.push(
		oxlintSmallRules({
			componentExts: componentExtensions,
			isInEditor,
			stylistic: stylisticOptions,
		}),
		oxlintFlawless(
			{ antiSlop, roblox: enableRoblox, stylistic: stylisticOptions },
			widthSettings,
		),
		// The complement re-applies the non-roblox rules last, so it wins for
		// files outside the roblox scope.
		...(needsComplementOverlay
			? [
					oxlintFlawless(
						{
							antiSlop,
							excludeFiles: robloxScopedFiles,
							roblox: false,
							stylistic: stylisticOptions,
						},
						widthSettings,
					),
				]
			: []),
		oxlintComments({ prettierOptions: widthSettings, stylistic: stylisticOptions }),
		oxlintDisables({
			configDirectory,
			root: rootGlobs,
			rootExcludes,
			workspaceRoot,
		}),
	);

	if (stylisticOptions !== false && formatters !== false) {
		// Oxfmt must be the last config
		configs.push(
			oxlintOxfmt({
				componentExts: componentExtensions,
				editorConfigOverrides: readsFormatter
					? editorConfigOverrides({ root: oxfmtConfigOptions })
					: [],
				oxfmtOptions,
				standalone: formatter === "standalone",
			}),
		);
	}

	// Merge fragments into overrides; hoist settings and jsPlugins to the top
	// level, deduplicated.
	const jsPlugins = new Map<string, ExternalPluginEntry>();
	const nativePlugins = new Set<OxlintPlugin>();
	// Only the plugins some fragment asks for across the whole tree. The rest
	// ride on their own override, so `categories` reaches them where their
	// `files` glob says and nowhere else.
	const globalPlugins = new Set<OxlintPlugin>();
	const overrides: Array<OxlintOverride> = [];
	const mergedSettings: OxlintSettings = {};

	const gitignorePatterns = enableGitignore !== false ? oxlintGitignore() : [];
	const ignorePatterns = resolveIgnores([...GLOB_EXCLUDE, ...gitignorePatterns], ignores);

	/**
	 * Merge a fragment into the accumulated overrides.
	 *
	 * @param config - The fragment to merge.
	 */
	function mergeFragment(config: TypedOxlintConfigItem): void {
		const fragmentJsPlugins = config.jsPlugins ?? [];
		const fragmentPlugins = config.plugins ?? [];

		for (const plugin of fragmentPlugins) {
			nativePlugins.add(plugin);
		}

		// A disable does not list its plugin in `plugins`, but its rule still
		// counts as registered for native-only stripping.
		for (const plugin of namedNativePlugins(config.rules)) {
			nativePlugins.add(plugin);
		}

		// A fragment covering the whole tree keeps its plugins at the top level,
		// where `categories` reaches them; a narrower one carries them on its
		// own override instead. Registering a plugin project-wide is what opts
		// it into a consumer's categories, so a hand-written `plugins` entry on
		// a whole-tree fragment stays the way to ask for that. Generated
		// fragments list only plugins with an enabled rule, so a plugin named
		// only by disables is not hoisted.
		if (isUnscopedFragment(config)) {
			for (const plugin of fragmentPlugins) {
				globalPlugins.add(plugin);
			}
		}

		for (const jsPlugin of fragmentJsPlugins) {
			jsPlugins.set(jsPluginKey(jsPlugin), jsPlugin);
		}

		if (config.settings) {
			Object.assign(mergedSettings, config.settings);
		}

		// `plugins` stays on the override; `scopeOverridePlugins` decides which
		// of them are hoisted away once every fragment has been seen.
		const { name: _name, settings: _settings, ...override } = config;
		const restrictedImports = override.rules?.["no-restricted-imports"];
		if (restrictedDomPackage !== undefined && restrictedImports !== undefined) {
			const mergedRestrictedImports = mergeRestrictedDomImportRule(
				// Both engines use the core-rule schema.
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- schema match.
				restrictedImports as Parameters<typeof mergeRestrictedDomImportRule>[0],
				restrictedDomPackage,
			);
			override.rules = {
				...override.rules,
				// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- preserves the native rule shape.
				"no-restricted-imports": mergedRestrictedImports as unknown as NonNullable<
					typeof restrictedImports
				>,
			};
		}

		override.files = override.files.map(anchorOxlintGlob);
		if (override.excludeFiles !== undefined) {
			override.excludeFiles = override.excludeFiles.map(anchorOxlintGlob);
		}

		overrides.push(override);
	}

	// Native-only mode drops the preset's jsPlugin fragments outright (bar the
	// `NATIVE_ONLY_JS_PLUGINS` exception). Every one is produced separately from
	// its native sibling (see `createOxlintConfigs`) or hand-written as a plugin
	// registration, so the whole fragment goes — except its `settings`, which are
	// engine-wide and stay in fragment order so the same writer wins as it would
	// with the fragment kept.
	// Rules native-only mode removed, whether with their fragment or one by one
	// below. A user override among them is reported rather than dropped mutely.
	const removedRules = new Set<string>();
	const kept = keptOxlintNames(keepInEslint);

	for (const fragment of configs.flat()) {
		if (nativeOnly && droppedByNativeOnly(fragment)) {
			if (fragment.settings) {
				Object.assign(mergedSettings, fragment.settings);
			}

			const fragmentRules = Object.keys(fragment.rules ?? {});
			for (const rule of fragmentRules) {
				removedRules.add(rule);
			}

			continue;
		}

		mergeFragment(withoutKeptRules(withResolvedJsPlugins(fragment), kept));
	}

	if (Object.keys(rules).length > 0) {
		const optionsFragments = createOxlintConfigs({
			name: "isentinel/options-rules",
			files: [GLOB_SRC],
			keepUnmappedOff: true,
			// The split accepts eslint-named rules and translates them; the
			// oxlint-facing `OxlintRules` typing cannot express that input.
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- OxlintRules and Rules share a runtime shape; only the key naming differs.
			rules: rules as Rules,
		});
		for (const fragment of optionsFragments) {
			// `options.rules` must not pull a jsPlugin back in under native-only
			// mode. The rules stay: the strip below keeps the ones whose plugin a
			// user config still registers and drops the rest.
			const { jsPlugins: _fragmentJsPlugins, ...withoutJsPlugins } = fragment;
			mergeFragment(nativeOnly ? withoutJsPlugins : withResolvedJsPlugins(fragment));
		}
	}

	// With type-aware linting enabled, override the preset and top-level
	// `rules` on root files. Later user configs can re-enable rules by file.
	if (typeAware && typescriptOptions.typeAwareRoot === false && rootGlobs.length > 0) {
		const rootRules: Record<string, "off"> = {};
		for (const override of overrides) {
			const entries = Object.entries(override.rules ?? {});
			for (const [rule, entry] of entries) {
				if (
					entry !== undefined &&
					!isOffEntry(entry) &&
					typeAwareNativeOxlintRuleNames.has(rule)
				) {
					rootRules[rule] = "off";
				}
			}
		}

		if (Object.keys(rootRules).length > 0) {
			mergeFragment({
				name: "isentinel/typescript/type-aware-root",
				excludeFiles: rootExcludes,
				files: rootGlobs.map(toSourceGlob),
				rules: rootRules,
			});
		}
	}

	if (globals && Object.keys(globals).length > 0) {
		mergeFragment({
			name: "isentinel/options-globals",
			files: [GLOB_SRC],
			globals,
		});
	}

	for (const userConfig of userConfigs) {
		mergeFragment(userConfig);
	}

	if (Array.isArray(userJsPlugins)) {
		for (const jsPlugin of userJsPlugins) {
			jsPlugins.set(jsPluginKey(jsPlugin), jsPlugin);
		}
	}

	// Oxlint rejects the whole config when a rule names a plugin that is not
	// registered, so a rule left over from a plugin native-only mode dropped
	// (a `sonar/*` entry in the consumer's own config, say) would fail the
	// build rather than sit inert. Drop those; the ESLint side runs them.
	if (nativeOnly) {
		const stripped = stripUnregisteredPluginRules(
			overrides,
			new Set([...nativePlugins, ...jsPlugins.keys()]),
		);
		for (const rule of stripped) {
			removedRules.add(rule);
		}
	}

	scopeOverridePlugins(overrides, globalPlugins);

	if (defaultSeverity) {
		const severityExcludeRules = new Set(["sonar/todo-tag"]);

		for (const override of overrides) {
			if (override.rules) {
				override.rules = overrideRuleSeverity(
					override.rules,
					defaultSeverity,
					severityExcludeRules,
				) as DummyRuleMap;
			}
		}
	}

	const { dropped, emitted } = takeOverrideDiagnostics();
	for (const rule of removedRules) {
		if (emitted.has(rule)) {
			dropped.push({ reason: "native-only", rule });
		}
	}

	if (enableDroppedOverrideWarning) {
		warnDroppedOverrides(dropped);
	}

	// A consumer's enabled categories follow the same default severity as
	// explicit rule entries, so a `"warn"` category also fails a CLI run.
	const resolvedCategories: RuleCategories = { ...DEFAULT_CATEGORIES, ...categories };

	const config = defineConfig({
		categories: defaultSeverity
			? (overrideRuleSeverity(resolvedCategories, defaultSeverity) as RuleCategories)
			: resolvedCategories,
		...(env ? { env } : {}),
		...(globals ? { globals } : {}),
		ignorePatterns,
		jsPlugins: [...jsPlugins.values()],
		...(isNestedConfig ? {} : { options: { typeAware, ...linterOptions } }),
		overrides,
		plugins: [...globalPlugins],
		settings: mergedSettings,
	});

	return explain === undefined ? config : applyExplainMode(config, explain);
}
