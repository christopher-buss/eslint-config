import { describe, it } from "vitest";

import { dropOxlintCoveredRules } from "../src/eslint/oxlint-drop.ts";
import type { TypedFlatConfigItem } from "../src/eslint/types.ts";
import { GLOB_ROOT, GLOB_ROOT_EXCLUDE } from "../src/globs.ts";
import { isentinel as oxlintIsentinel } from "../src/oxlint/index.ts";
import type { OxlintConfig } from "../src/oxlint/index.ts";
import { runsInTsgolint } from "../src/oxlint/routing.ts";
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
	it("should emit tsgolint rules when type-aware is enabled", ({ expect }) => {
		expect.assertions(2);

		const config = oxlintIsentinel({
			name: "test/type-aware-on",
			...baseOptions,
			options: { typeAware: true },
		});

		expect(config.options!.typeAware).toBe(true);
		expect(allRuleNames(config).has("typescript/no-floating-promises")).toBe(true);
	});

	it("should drop tsgolint rules but keep native rules when type-aware is disabled", ({
		expect,
	}) => {
		expect.assertions(3);

		const config = oxlintIsentinel({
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

	it("should keep type-aware rules enabled on root files by default", ({ expect }) => {
		expect.assertions(2);

		const config = oxlintIsentinel(rootOptions);

		expect(effectiveOxlintRules(config, rootFile).get(typeAwareRule)).toBe("enabled");
		expect(config.overrides!.some(({ rules = {} }) => rules[typeAwareRule] === "off")).toBe(
			false,
		);
	});

	it("should disable every enabled tsgolint rule on root files only", ({ expect }) => {
		expect.assertions(5);

		const baseline = oxlintIsentinel(rootOptions);
		const config = oxlintIsentinel({ ...rootOptions, typescript: { typeAwareRoot: false } });
		const rootRules = [...enabledOxlintRules(baseline)].filter(runsInTsgolint);
		const rootOverride = config.overrides!.find(
			({ rules = {} }) => rules[typeAwareRule] === "off",
		);
		const rootFileRules = effectiveOxlintRules(config, rootFile);

		expect(rootOverride).toMatchObject({
			excludeFiles: GLOB_ROOT_EXCLUDE,
			files: GLOB_ROOT.map(toSourceGlob).map(anchorOxlintGlob),
		});
		expect(rootOverride!.rules).toStrictEqual(
			Object.fromEntries(rootRules.map((rule) => [rule, "off"])),
		);
		expect(rootFileRules.get(typeAwareRule)).toBe("off");
		expect(rootFileRules.get("typescript/consistent-type-assertions")).toBe("enabled");
		expect(
			effectiveOxlintRules(config, "packages/example/src/index.ts").get(typeAwareRule),
		).toBe("enabled");
	});

	it("should respect custom root inclusions and exclusions", ({ expect }) => {
		expect.assertions(3);

		const config = oxlintIsentinel({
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

	it("should let user rules re-enable type-aware linting on root files", ({ expect }) => {
		expect.assertions(2);

		const config = oxlintIsentinel(
			{
				...rootOptions,
				rules: { [typeAwareRule]: "error" },
				typescript: { typeAwareRoot: false },
			},
			{
				name: "test/root-type-aware",
				files: [rootFile],
				rules: { "typescript/no-floating-promises": "error" },
			},
		);

		const rootFileRules = effectiveOxlintRules(config, rootFile);

		expect(rootFileRules.get(typeAwareRule)).toBe("enabled");
		expect(rootFileRules.get("typescript/no-floating-promises")).toBe("enabled");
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
