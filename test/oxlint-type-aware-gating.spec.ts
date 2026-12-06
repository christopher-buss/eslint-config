import { describe, it } from "vitest";

import { dropOxlintCoveredRules } from "../src/eslint/oxlint-drop.ts";
import type { TypedFlatConfigItem } from "../src/eslint/types.ts";
import { typeAwareNativeOxlintRuleNames } from "../src/generated/oxlint-native.ts";
import { GLOB_ROOT, GLOB_ROOT_EXCLUDE } from "../src/globs.ts";
import type { OxlintConfig } from "../src/oxlint/index.ts";
import { isentinel as oxlintIsentinel } from "../src/oxlint/index.ts";
import { anchorOxlintGlob } from "../src/oxlint/utils.ts";
import { toSourceGlob } from "../src/utils.ts";
import { effectiveOxlintRules, enabledOxlintRules } from "./oxlint-helpers.ts";

function typeAwareRulesConfig(): TypedFlatConfigItem {
	return {
		name: "isentinel/typescript/rules-type-aware",
		files: ["**/*.ts"],
		ignores: ["**/*.md/**"],
		rules: {
			"no-console": "error",
			"ts/no-floating-promises": "error",
		},
	};
}

const baseOptions = {
	gitignore: false,
	isInEditor: false,
} as const;

function allRuleNames(config: OxlintConfig): Set<string> {
	const names = new Set<string>();
	const topLevelRules = Object.keys(config.rules ?? {});
	for (const rule of topLevelRules) {
		names.add(rule);
	}

	const overrides = config.overrides ?? [];
	for (const override of overrides) {
		const overrideRules = Object.keys(override.rules ?? {});
		for (const rule of overrideRules) {
			names.add(rule);
		}
	}

	return names;
}

describe("oxlint tsgolint gating", () => {
	it("should emit tsgolint rules when type-aware is enabled", async ({ expect }) => {
		expect.assertions(2);

		const config = await oxlintIsentinel({
			name: "test/type-aware-on",
			...baseOptions,
			options: { typeAware: true },
		});

		expect(config.options!.typeAware).toBe(true);
		expect(allRuleNames(config).has("typescript/no-floating-promises")).toBe(true);
	});

	it("should drop tsgolint rules but keep native rules when type-aware is disabled", async ({
		expect,
	}) => {
		expect.assertions(3);

		const config = await oxlintIsentinel({
			name: "test/type-aware-off",
			...baseOptions,
			options: { typeAware: false },
		});
		const names = allRuleNames(config);

		expect(config.options!.typeAware).toBe(false);
		expect(names.has("typescript/no-floating-promises")).toBe(false);
		expect(names.has("typescript/consistent-type-assertions")).toBe(true);
	});
});

describe("oxlint root type-aware rules", () => {
	const rootOptions = {
		...baseOptions,
		name: "test/root-type-aware",
		options: { typeAware: true },
	} as const;
	const rootFile = "eslint.config.ts";
	const typeAwareRule = "typescript/no-unsafe-assignment";

	it("should keep type-aware rules enabled on root files by default", async ({ expect }) => {
		expect.assertions(2);

		const config = await oxlintIsentinel(rootOptions);

		expect(effectiveOxlintRules(config, rootFile).get(typeAwareRule)).toBe("enabled");
		expect(config.overrides!.some(({ rules = {} }) => rules[typeAwareRule] === "off")).toBe(
			false,
		);
	});

	it("should disable every enabled tsgolint rule on root files only", async ({ expect }) => {
		expect.assertions(5);

		const baseline = await oxlintIsentinel(rootOptions);
		const config = await oxlintIsentinel({
			...rootOptions,
			typescript: { typeAwareRoot: false },
		});
		const rootRules = enabledOxlintRules(baseline).intersection(typeAwareNativeOxlintRuleNames);
		const rootOverride = config.overrides!.find(
			({ rules = {} }) => rules[typeAwareRule] === "off",
		);
		const rootFileRules = effectiveOxlintRules(config, rootFile);

		expect(rootOverride).toMatchObject({
			excludeFiles: GLOB_ROOT_EXCLUDE,
			files: GLOB_ROOT.map(toSourceGlob).map(anchorOxlintGlob),
		});
		expect(rootOverride!.rules).toStrictEqual(
			Object.fromEntries(Array.from(rootRules, (rule) => [rule, "off"])),
		);
		expect(rootFileRules.get(typeAwareRule)).toBe("off");
		expect(rootFileRules.get("typescript/consistent-type-assertions")).toBe("enabled");
		expect(
			effectiveOxlintRules(config, "packages/example/src/index.ts").get(typeAwareRule),
		).toBe("enabled");
	});

	it.for([
		{ name: "scoped Roblox", roblox: { files: ["game/**/*.ts"] } },
		{ name: "Roblox disabled", roblox: false as const },
	])(
		"should disable the extra non-Roblox tsgolint rules on root files with $name",
		async ({ roblox }, { expect }) => {
			expect.assertions(2);

			const config = await oxlintIsentinel({
				...rootOptions,
				roblox,
				typescript: { typeAwareRoot: false },
			});
			const extraRules = [
				"typescript/prefer-regexp-exec",
				"typescript/prefer-string-starts-ends-with",
				"typescript/related-getter-setter-pairs",
				"typescript/require-array-sort-compare",
			];
			const rootFileRules = effectiveOxlintRules(config, rootFile);
			const sourceFileRules = effectiveOxlintRules(config, "packages/example/src/index.ts");

			expect(extraRules.map((rule) => rootFileRules.get(rule))).toStrictEqual(
				extraRules.map(() => "off"),
			);
			expect(extraRules.map((rule) => sourceFileRules.get(rule))).toStrictEqual(
				extraRules.map(() => "enabled"),
			);
		},
	);

	it("should skip the root override when type-aware linting is disabled", async ({ expect }) => {
		expect.assertions(1);

		const options = {
			...rootOptions,
			options: { typeAware: false },
			rules: { [typeAwareRule]: "error" },
		} as const;
		const baseline = await oxlintIsentinel(options);
		const config = await oxlintIsentinel({ ...options, typescript: { typeAwareRoot: false } });

		expect(config.overrides).toStrictEqual(baseline.overrides);
	});

	it("should respect custom root inclusions and exclusions", async ({ expect }) => {
		expect.assertions(3);

		const config = await oxlintIsentinel({
			...rootOptions,
			root: ["tools/**", "!tools/typed/**", "!*"],
			typescript: { typeAwareRoot: false },
		});

		expect(effectiveOxlintRules(config, "tools/config/index.ts").get(typeAwareRule)).toBe(
			"off",
		);
		expect(effectiveOxlintRules(config, "tools/typed/index.ts").get(typeAwareRule)).toBe(
			"enabled",
		);
		expect(effectiveOxlintRules(config, rootFile).get(typeAwareRule)).toBe("enabled");
	});

	it("should keep top-level type-aware rules disabled on root files", async ({ expect }) => {
		expect.assertions(2);

		const rule = "typescript/no-floating-promises";
		const config = await oxlintIsentinel({
			...rootOptions,
			rules: { [rule]: ["error", { ignoreVoid: false }] },
			typescript: { typeAwareRoot: false },
		});

		expect(effectiveOxlintRules(config, rootFile).get(rule)).toBe("off");
		expect(effectiveOxlintRules(config, "packages/example/src/index.ts").get(rule)).toBe(
			"enabled",
		);
	});

	it("should let a user config re-enable type-aware linting on matching root files", async ({
		expect,
	}) => {
		expect.assertions(2);

		const config = await oxlintIsentinel(
			{
				...rootOptions,
				typescript: { typeAwareRoot: false },
			},
			{
				name: "test/root-type-aware",
				files: [rootFile],
				rules: { [typeAwareRule]: "error" },
			},
		);

		expect(effectiveOxlintRules(config, rootFile).get(typeAwareRule)).toBe("enabled");
		expect(effectiveOxlintRules(config, "vitest.config.ts").get(typeAwareRule)).toBe("off");
	});
});

describe("hybrid tsgolint drop gating", () => {
	it("should keep tsgolint rules in ESLint without a type-aware backend", ({ expect }) => {
		expect.assertions(2);

		const configs = [typeAwareRulesConfig()];
		dropOxlintCoveredRules(configs, false);

		expect(configs[0]!.rules!["ts/no-floating-promises"]).toBe("error");
		expect(configs[0]!.rules!["no-console"]).toBeUndefined();
	});

	it("should drop tsgolint rules from ESLint with a type-aware backend", ({ expect }) => {
		expect.assertions(1);

		const configs = [typeAwareRulesConfig()];
		dropOxlintCoveredRules(configs, true);

		expect(configs[0]!.rules!["ts/no-floating-promises"]).toBeUndefined();
	});
});
