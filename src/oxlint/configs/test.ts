import { GLOB_TEST_FOLDER, GLOB_TESTS, GLOB_TYPE_TESTS } from "../../globs.ts";
import { landminesTestRules } from "../../rules/landmines.ts";
import { smallRulesTestRules } from "../../rules/small-rules.ts";
import { sonarjsTestRules } from "../../rules/sonarjs.ts";
import { jestHelperRules, jestRules, typeTestRules, vitestRules } from "../../rules/test.ts";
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
} from "../../types.ts";
import type { TypedOxlintConfigItem } from "../types.ts";
import { createOxlintConfigs } from "../utils.ts";

/**
 * Which test frameworks the test config enables. An explicit `jest` or
 * `vitest` wins; otherwise roblox projects and games get Jest, and other
 * packages get Vitest.
 *
 * @param options - The test framework, project type and roblox options.
 * @returns Whether Jest and Vitest are enabled, and their options.
 */
export function resolveTestFrameworks({
	jest = false,
	roblox: isRoblox = true,
	type = "game",
	vitest = false,
}: OptionsHasRoblox & OptionsProjectType & OptionsTestFramework): {
	enableJest: boolean;
	enableVitest: boolean;
	jestOptions: OptionsJest;
	vitestOptions: OptionsVitest;
} {
	const vitestOptions: OptionsVitest = typeof vitest === "object" ? vitest : {};
	const vitestEnabled = vitest === true || typeof vitest === "object";
	const jestOptions: OptionsJest = typeof jest === "object" ? jest : {};
	const jestEnabled = jest === true || typeof jest === "object";

	return {
		enableJest: jestEnabled || (!vitestEnabled && (type === "game" || isRoblox)),
		enableVitest: vitestEnabled || (!jestEnabled && type === "package" && !isRoblox),
		jestOptions,
		vitestOptions,
	};
}

/**
 * Test rules for standalone oxlint.
 *
 * Jest runs through `eslint-plugin-jest` as a jsPlugin: the native oxlint
 * jest plugin does not support `settings.jest.globalPackage`
 * (https://github.com/oxc-project/oxc/issues/23290). Vitest uses native
 * Oxlint rules by default, with jsPlugin fallbacks such as `prefer-vi-mocked`.
 * The four type-aware Jest rules stay in ESLint, where type information is
 * available to the plugin.
 *
 * @param options - The test rule options.
 * @returns The generated config fragments.
 */
export function oxlintTest({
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
	OptionsTestFramework = {}): Array<TypedOxlintConfigItem> {
	const { enableJest, enableVitest, jestOptions, vitestOptions } = resolveTestFrameworks({
		jest,
		roblox: isRoblox,
		type,
		vitest,
	});

	const configs: Array<TypedOxlintConfigItem> = [];

	if (enableJest) {
		const jestFiles = jestOptions.files ?? files;
		const helpers = jestOptions.helpers ?? (jestFiles === undefined ? [GLOB_TEST_FOLDER] : []);
		const rules = {
			...jestRules({
				extended: jestOptions.extended === true,
				isInEditor,
				roblox: isRoblox,
				stylistic,
			}),
			...sonarjsTestRules({ jest: true, roblox: isRoblox }),
			...smallRulesTestRules(),
			...landminesTestRules(),
		};

		const shared = {
			...(jestOptions.ignores ? { excludeFiles: jestOptions.ignores } : {}),
			overrides: { ...overrides, ...jestOptions.overrides },
			settings: {
				jest: {
					globalPackage: "@rbxts/jest-globals",
					version: 27,
				},
			},
		};

		configs.push(
			// Before the spec files, so a file that matches both gets every rule.
			...(helpers.length > 0
				? createOxlintConfigs({
						...shared,
						name: "isentinel/test/jest/helpers",
						files: helpers.flat(),
						rules: { ...rules, ...jestHelperRules(rules) },
					})
				: []),
			...createOxlintConfigs({
				...shared,
				name: "isentinel/test/jest",
				files: (jestFiles ?? GLOB_TESTS).flat(),
				rules,
			}),
			...createOxlintConfigs({
				name: "isentinel/test/jest/type-tests",
				files: [GLOB_TYPE_TESTS],
				keepUnmappedOff: true,
				rules: typeTestRules("jest"),
			}),
		);
	}

	if (enableVitest) {
		configs.push(
			...createOxlintConfigs({
				name: "isentinel/test/vitest",
				...(vitestOptions.ignores ? { excludeFiles: vitestOptions.ignores } : {}),
				files: (vitestOptions.files ?? files ?? GLOB_TESTS).flat(),
				overrides: { ...overrides, ...vitestOptions.overrides },
				rules: {
					...vitestRules({
						extended: vitestOptions.extended === true,
						isInEditor,
						stylistic,
					}),
					...sonarjsTestRules({ roblox: isRoblox }),
					...landminesTestRules(),
				},
				settings: {
					vitest: {
						typecheck: vitestOptions.typecheck ?? true,
					},
				},
			}),
			...createOxlintConfigs({
				name: "isentinel/test/vitest/type-tests",
				files: [GLOB_TYPE_TESTS],
				keepUnmappedOff: true,
				rules: typeTestRules("vitest"),
			}),
		);
	}

	return configs;
}
