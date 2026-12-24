import { describe, it } from "vitest";

import { isentinel } from "../src/index.ts";
import { isentinel as oxlintIsentinel } from "../src/oxlint/index.ts";
import {
	effectiveOxlintRules,
	enabledEslintRules,
	enabledFromEffective,
	enabledOxlintRules,
} from "./oxlint-helpers.ts";

const baseOptions = {
	gitignore: false,
	isInEditor: false,
	spellCheck: false,
} as const;

const oxlintOptions = {
	name: "test/keep-in-eslint",
	...baseOptions,
	options: { typeAware: true },
} as const;

describe("keepInEslint in the ESLint factory", () => {
	it.for([true, "native"] as const)(
		"should keep a listed rule when oxlint is %s",
		async (oxlint, { expect }) => {
			expect.assertions(2);

			const options = { ...baseOptions, oxlint, pnpm: false };
			const dropped = enabledEslintRules([...(await isentinel(options))]);
			const kept = enabledEslintRules([
				...(await isentinel({ ...options, keepInEslint: ["ts/only-throw-error"] })),
			]);

			expect(dropped).not.toContain("ts/only-throw-error");
			expect(kept.difference(dropped)).toStrictEqual(new Set(["ts/only-throw-error"]));
		},
	);

	it("should report only the unlisted rules as dead", async ({ expect }) => {
		expect.assertions(2);

		const options = {
			...baseOptions,
			keepInEslint: ["ts/only-throw-error" as const],
			oxlint: true,
			pnpm: false,
		};

		await expect(
			isentinel(options, {
				name: "user/kept",
				rules: { "ts/only-throw-error": ["error", { allow: ["MyError"] }] },
			}),
		).resolves.toBeDefined();
		await expect(
			isentinel(options, {
				name: "user/mixed",
				rules: { "no-console": "off", "ts/only-throw-error": "off" },
			}),
		).rejects.toThrow(/remove them[^\n]*\n {2}- "no-console" in config "user\/mixed"\nSet/u);
	});

	it("should keep every rule that shares the oxlint rule", async ({ expect }) => {
		expect.assertions(1);

		const composer = await isentinel({
			...baseOptions,
			keepInEslint: ["no-shadow"],
			oxlint: true,
			pnpm: false,
		});

		expect(enabledEslintRules([...composer])).toContain("ts/no-shadow");
	});
});

describe("keepInEslint in the oxlint factory", () => {
	it("should turn off only the listed rules", async ({ expect }) => {
		expect.assertions(1);

		const before = enabledOxlintRules(await oxlintIsentinel(oxlintOptions));
		const after = enabledOxlintRules(
			await oxlintIsentinel({
				...oxlintOptions,
				keepInEslint: ["ts/only-throw-error", "perfectionist/sort-objects"],
			}),
		);

		expect(before.difference(after)).toStrictEqual(
			new Set(["perfectionist/sort-objects", "typescript/only-throw-error"]),
		);
	});

	it("should emit an off entry so a category cannot enable the rule", async ({ expect }) => {
		expect.assertions(1);

		const config = await oxlintIsentinel({
			...oxlintOptions,
			categories: { pedantic: "error" },
			keepInEslint: ["ts/only-throw-error"],
		});

		expect(effectiveOxlintRules(config, "src/a.ts").get("typescript/only-throw-error")).toBe(
			"off",
		);
	});

	it("should let a user config turn the rule back on", async ({ expect }) => {
		expect.assertions(1);

		const config = await oxlintIsentinel(
			{ ...oxlintOptions, keepInEslint: ["ts/only-throw-error"] },
			{
				name: "user/throw",
				files: ["src/**/*.ts"],
				rules: { "typescript/only-throw-error": "error" },
			},
		);

		expect(enabledFromEffective(effectiveOxlintRules(config, "src/a.ts"))).toContain(
			"typescript/only-throw-error",
		);
	});
});
