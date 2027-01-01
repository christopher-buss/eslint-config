import type PluginLandmines from "@interfere/landmines";
import type PluginVitest from "@vitest/eslint-plugin";

import type PluginJest from "eslint-plugin-jest";

import { GLOB_TEST_FOLDER, GLOB_TESTS, GLOB_TYPE_TESTS } from "../../globs.ts";
import { landminesTestRules } from "../../rules/landmines.ts";
import { smallRulesTestRules } from "../../rules/small-rules.ts";
import { sonarjsTestRules } from "../../rules/sonarjs.ts";
import { jestHelperRules, jestRules, typeTestRules, vitestRules } from "../../rules/test.ts";
import { ensurePackages, interopDefault } from "../../utils.ts";
import { explainablePlugin } from "../explain.ts";
import type {
	OptionsFiles,
	OptionsHasRoblox,
	OptionsIsInEditor,
	OptionsJest,
	OptionsOverrides,
	OptionsProjectType,
	OptionsStylistic,
	OptionsTestFramework,
	OptionsVitest,
	TypedFlatConfigItem,
} from "../types.ts";

// Hold the references so we don't redeclare the plugins on each call
let pluginJest: typeof PluginJest | undefined;
let pluginJestExtended: unknown;
let pluginLandmines: typeof PluginLandmines | undefined;
let pluginVitest: typeof PluginVitest | undefined;

export async function test({
	files,
	isInEditor = false,
	jest = false,
	overrides = {},
	roblox: isRoblox = true,
	stylistic = true,
	type = "game",
	vitest = false,
}: OptionsFiles &
	OptionsHasRoblox &
	OptionsIsInEditor &
	OptionsOverrides &
	OptionsProjectType &
	OptionsStylistic &
	OptionsTestFramework = {}): Promise<Array<TypedFlatConfigItem>> {
	const vitestOptions: OptionsVitest = typeof vitest === "object" ? vitest : {};
	const vitestEnabled = vitest === true || typeof vitest === "object";
	const jestOptions: OptionsJest = typeof jest === "object" ? jest : {};
	const jestEnabled = jest === true || typeof jest === "object";
	const enableJest = jestEnabled || (!vitestEnabled && (type === "game" || isRoblox));
	const enableVitest = vitestEnabled || (!jestEnabled && type === "package" && !isRoblox);

	const configs: Array<TypedFlatConfigItem> = [];

	const landmines = enableJest || enableVitest ? await loadLandmines() : undefined;

	if (enableJest) {
		await ensurePackages(["eslint-plugin-jest"]);
		const jestPlugin = await explainablePlugin(
			"jest",
			async () => {
				pluginJest ??= { ...(await interopDefault(import("eslint-plugin-jest"))) };
				return pluginJest;
			},
			"eslint-plugin-jest",
		);

		const useJestExtended = jestOptions.extended === true;
		const jestExtendedPlugin = await loadJestExtended(useJestExtended);

		const jestFiles = jestOptions.files ?? files;
		const helpers = jestOptions.helpers ?? (jestFiles === undefined ? [GLOB_TEST_FOLDER] : []);
		const rules = {
			...jestRules({
				extended: useJestExtended,
				isInEditor,
				roblox: isRoblox,
				stylistic,
			}),
			...sonarjsTestRules({ jest: true, roblox: isRoblox }),
			...smallRulesTestRules(),
			...landminesTestRules(),
		};

		const settings = {
			jest: {
				globalPackage: "@rbxts/jest-globals",
				version: 27,
			},
		};
		const ignores = jestOptions.ignores ? { ignores: jestOptions.ignores } : {};

		configs.push(
			{
				name: "isentinel/test/jest/setup",
				plugins: {
					jest: jestPlugin,
					landmines,
					...(useJestExtended ? { "jest-extended": jestExtendedPlugin } : {}),
				},
			},
			// Before the spec files, so a file that matches both gets every rule.
			...(helpers.length > 0
				? [
						{
							name: "isentinel/test/jest/helpers",
							files: helpers,
							...ignores,
							rules: {
								...rules,
								...jestHelperRules(rules),
								...overrides,
								...jestOptions.overrides,
							},
							settings,
						},
					]
				: []),
			{
				name: "isentinel/test/jest/rules",
				files: jestFiles ?? GLOB_TESTS,
				...ignores,
				rules: {
					...rules,
					...overrides,
					...jestOptions.overrides,
				},
				settings,
			},
			{
				name: "isentinel/test/jest/type-tests",
				files: [GLOB_TYPE_TESTS],
				rules: typeTestRules("jest"),
			},
		);
	}

	if (enableVitest) {
		await ensurePackages(["@vitest/eslint-plugin"]);
		const vitestPlugin = await explainablePlugin(
			"vitest",
			async () => {
				pluginVitest ??= { ...(await interopDefault(import("@vitest/eslint-plugin"))) };
				return pluginVitest;
			},
			"@vitest/eslint-plugin",
		);

		const useJestExtended = vitestOptions.extended === true;
		const jestExtendedPlugin = await loadJestExtended(useJestExtended);

		configs.push(
			{
				name: "isentinel/test/vitest/setup",
				plugins: {
					landmines,
					vitest: vitestPlugin,
					...(useJestExtended ? { "jest-extended": jestExtendedPlugin } : {}),
				},
			},
			{
				name: "isentinel/test/vitest/rules",
				files: vitestOptions.files ?? files ?? GLOB_TESTS,
				...(vitestOptions.ignores ? { ignores: vitestOptions.ignores } : {}),
				rules: {
					...vitestRules({
						extended: useJestExtended,
						isInEditor,
						stylistic,
					}),
					...sonarjsTestRules({ roblox: isRoblox }),
					...landminesTestRules(),

					...overrides,
					...vitestOptions.overrides,
				},
				settings: {
					...(useJestExtended ? { jest: { globalPackage: "vitest" } } : {}),
					vitest: {
						typecheck: vitestOptions.typecheck ?? true,
					},
				},
			},
			{
				name: "isentinel/test/vitest/type-tests",
				files: [GLOB_TYPE_TESTS],
				rules: typeTestRules("vitest"),
			},
		);
	}

	return configs;
}

/**
 * Load `@interfere/landmines` for the framework configs.
 *
 * @returns The plugin.
 */
async function loadLandmines(): Promise<typeof PluginLandmines> {
	await ensurePackages(["@interfere/landmines"]);
	return explainablePlugin(
		"landmines",
		async () => {
			pluginLandmines ??= await interopDefault(import("@interfere/landmines"));
			return pluginLandmines;
		},
		"@interfere/landmines",
	);
}

/**
 * Load `eslint-plugin-jest-extended` when a framework turns it on.
 *
 * @param enabled - Whether the framework uses the plugin.
 * @returns The plugin, or `undefined` when it is off.
 */
async function loadJestExtended(enabled: boolean): Promise<unknown> {
	if (!enabled) {
		return undefined;
	}

	await ensurePackages(["eslint-plugin-jest-extended"]);
	return explainablePlugin("jest-extended", async (): Promise<unknown> => {
		pluginJestExtended ??= {
			// @ts-expect-error -- No types
			...(await interopDefault(import("eslint-plugin-jest-extended"))),
		};
		return pluginJestExtended;
	});
}
