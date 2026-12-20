import { ESLint } from "eslint";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, it } from "vitest";

import { test as eslintTest } from "../src/eslint/configs/test.ts";
import { isentinel } from "../src/oxlint/index.ts";
import { OXLINT_FIXTURES_TEMP, OXLINT_TIMEOUT, runOxlint } from "./oxlint-run.ts";

const SLEEP_FIXTURE =
	'import { it } from "vitest";\n\nit("waits", async () => {\n\tawait new Promise((resolve) => setTimeout(resolve, 100));\n});\n';

const LANDMINES_RULES = {
	"landmines/no-cold-import-in-test": "error",
	"landmines/no-elapsed-time-bound": "error",
	"landmines/no-fixed-sleep": "error",
	"landmines/no-parameter-branch": "error",
};

/**
 * Collect the `landmines/*` entries from a list of rule maps.
 *
 * @param ruleMaps - The rule maps, in config order.
 * @returns The merged `landmines/*` entries.
 */
function landminesEntries(ruleMaps: Array<Record<string, unknown> | undefined>): object {
	const merged: Record<string, unknown> = {};
	for (const ruleMap of ruleMaps) {
		Object.assign(merged, ruleMap);
	}

	return Object.fromEntries(
		Object.entries(merged).filter(([name]) => name.startsWith("landmines/")),
	);
}

describe("landmines", () => {
	it("should report a fixed sleep in a test under ESLint", async ({ expect }) => {
		expect.assertions(2);

		const configs = await eslintTest({ roblox: false, type: "package", vitest: true });

		expect(landminesEntries(configs.map(({ rules }) => rules))).toStrictEqual(LANDMINES_RULES);

		const eslint = new ESLint({
			overrideConfig: configs
				.filter(({ name }) => {
					return ["isentinel/test/vitest/rules", "isentinel/test/vitest/setup"].includes(
						name!,
					);
				})
				.map((config) => {
					return { ...config, rules: landminesEntries([config.rules]) };
				}),
			overrideConfigFile: true,
		});
		const [result] = await eslint.lintText(SLEEP_FIXTURE, { filePath: "src/wait.spec.ts" });

		expect(result!.messages.map(({ ruleId }) => ruleId)).toContain("landmines/no-fixed-sleep");
	});

	it(
		"should report a fixed sleep in a test under oxlint",
		{ timeout: OXLINT_TIMEOUT },
		async ({ expect }) => {
			expect.assertions(3);

			const config = await isentinel({
				name: "test/landmines",
				roblox: false,
				spellCheck: false,
				test: true,
				type: "package",
			});

			expect(config.jsPlugins).toContainEqual(expect.objectContaining({ name: "landmines" }));

			expect(landminesEntries(config.overrides!.map(({ rules }) => rules))).toStrictEqual(
				LANDMINES_RULES,
			);

			await fs.mkdir(OXLINT_FIXTURES_TEMP, { recursive: true });
			const directory = await fs.mkdtemp(path.join(OXLINT_FIXTURES_TEMP, "landmines-"));
			await fs.mkdir(path.join(directory, "src"));
			await fs.writeFile(path.join(directory, "src", "wait.spec.ts"), SLEEP_FIXTURE);
			await fs.writeFile(path.join(directory, ".oxlintrc.json"), JSON.stringify(config));

			expect(runOxlint(directory)).toContainEqual(expect.stringContaining("no-fixed-sleep"));
		},
	);

	it("should turn a rule off through overrides under ESLint", async ({ expect }) => {
		expect.assertions(1);

		const configs = await eslintTest({
			overrides: { "landmines/no-fixed-sleep": "off" },
			roblox: false,
			type: "package",
			vitest: true,
		});

		expect(landminesEntries(configs.map(({ rules }) => rules))).toStrictEqual({
			...LANDMINES_RULES,
			"landmines/no-fixed-sleep": "off",
		});
	});

	it("should turn a rule off through overrides under oxlint", async ({ expect }) => {
		expect.assertions(1);

		const config = await isentinel({
			name: "test/landmines-overrides",
			roblox: false,
			spellCheck: false,
			test: { overrides: { "landmines/no-fixed-sleep": "off" } },
			type: "package",
		});

		expect(landminesEntries(config.overrides!.map(({ rules }) => rules))).toStrictEqual({
			...LANDMINES_RULES,
			"landmines/no-fixed-sleep": "off",
		});
	});

	it("should scope the rules to the per-framework files", async ({ expect }) => {
		expect.assertions(2);

		const scoped = ["custom/**/*.check.ts"];
		const configs = await eslintTest({
			roblox: false,
			type: "package",
			vitest: { files: scoped },
		});
		const config = await isentinel({
			name: "test/landmines-files",
			roblox: false,
			spellCheck: false,
			test: { vitest: { files: scoped } },
			type: "package",
		});

		expect(
			configs
				.filter(({ rules }) => Object.keys(landminesEntries([rules])).length > 0)
				.map(({ files }) => files),
		).toStrictEqual([scoped]);
		expect(
			config
				.overrides!.filter(({ rules }) => Object.keys(landminesEntries([rules])).length > 0)
				.map(({ files }) => files),
		).toStrictEqual([scoped]);
	});

	it("should skip the framework ignores under oxlint", async ({ expect }) => {
		expect.assertions(1);

		const config = await isentinel({
			name: "test/landmines-ignores",
			roblox: false,
			spellCheck: false,
			test: { vitest: { ignores: ["**/ignored/**"] } },
			type: "package",
		});

		expect(
			config
				.overrides!.filter(({ rules }) => Object.keys(landminesEntries([rules])).length > 0)
				.map(({ excludeFiles }) => excludeFiles),
		).toStrictEqual([["**/ignored/**"]]);
	});

	it("should leave the rules out when test is off", async ({ expect }) => {
		expect.assertions(1);

		const config = await isentinel({
			name: "test/landmines-off",
			roblox: false,
			spellCheck: false,
			type: "package",
		});

		expect(JSON.stringify(config)).not.toContain("landmines");
	});
});
