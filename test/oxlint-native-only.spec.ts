import { describe, it } from "vitest";

import { isentinel } from "../src/index.ts";
import type { OxlintConfig } from "../src/oxlint/index.ts";
import { isentinel as oxlintIsentinel, oxlintRuleMapping } from "../src/oxlint/index.ts";
import {
	isPresetRuleJsPlugin,
	resolveOxlintRule,
	translateRuleToOxlint,
} from "../src/oxlint/routing.ts";
import { jsPluginKey } from "../src/oxlint/utils.ts";
import {
	collectEnabledRules,
	effectiveEslintRules,
	enabledEslintRules,
	enabledFromEffective,
	enabledOxlintRules,
} from "./oxlint-helpers.ts";

const baseOptions = {
	gitignore: false,
	isInEditor: false,
	pnpm: false,
} as const;

async function eslintRules(options: Record<string, unknown>): Promise<Set<string>> {
	const composer = await isentinel({ name: "test/native-only", ...baseOptions, ...options });
	return enabledEslintRules([...composer]);
}

async function nativeOnlyOxlintConfig(): Promise<OxlintConfig> {
	return oxlintIsentinel({
		name: "test/oxlint-native-only",
		...baseOptions,
		jsPlugins: false,
	});
}

/**
 * The enabled rules of a generated config whose plugin prefix is not registered
 * where the rule sits. Oxlint fails the whole config build on any of these, and
 * it resolves each override against the top-level plugins plus that override's
 * own, so the check has to be per-override rather than against the config-wide
 * set.
 *
 * @param config - The generated oxlint config.
 * @returns The offending rule names.
 */
function unregisteredRules(config: OxlintConfig): Array<string> {
	const base = new Set<string>([
		...(config.plugins ?? []),
		...(config.jsPlugins ?? []).map((entry) => jsPluginKey(entry)),
	]);

	const offending: Array<string> = [];
	const scopes = [
		{ plugins: base, rules: config.rules },
		...(config.overrides ?? []).map((override) => {
			return {
				plugins: new Set<string>([
					...base,
					...(override.plugins ?? []),
					...(override.jsPlugins ?? []).map((entry) => jsPluginKey(entry)),
				]),
				rules: override.rules,
			};
		}),
	];

	for (const scope of scopes) {
		const enabled = new Set<string>();
		collectEnabledRules(scope.rules, enabled);
		for (const rule of enabled) {
			const slashIndex = rule.indexOf("/");
			if (slashIndex !== -1 && !scope.plugins.has(rule.slice(0, slashIndex))) {
				offending.push(rule);
			}
		}
	}

	return offending;
}

/**
 * Whether native-only mode must NOT drop this rule from ESLint: only rules the
 * resolver routes natively move to oxlint.
 *
 * Asks the resolver, not the generated compatibility view, because the drop
 * path does — the view omits preset rules that no sampled factory variant
 * leaves enabled (the formatter-disabled ones, say), and those are legitimately
 * dropped.
 *
 * @param rule - The canonical ESLint rule name.
 * @returns Whether dropping the rule would be a coverage loss.
 */
function mustStayInEslint(rule: string): boolean {
	return resolveOxlintRule(rule).kind !== "native";
}

describe("oxlint native-only hybrid mode", () => {
	it("should load only the directive jsPlugin when jsPlugins is false", async ({ expect }) => {
		expect.assertions(2);

		const config = await oxlintIsentinel({
			name: "test/oxlint-native-only",
			...baseOptions,
			jsPlugins: false,
			react: true,
			// `options.rules` goes through the same splitter as the preset
			// fragments, so it is the other way a jsPlugin could sneak back in.
			rules: { "perfectionist/sort-objects": "error", "sonar/cognitive-complexity": "off" },
			test: { jest: true },
		});

		// `oxlint-comments` is the documented exception: it lints the
		// `oxlint-disable` directives that native rules still need, and ESLint
		// cannot run it (its rules use oxlint's `createOnce` API).
		expect(config.jsPlugins!.map((entry) => jsPluginKey(entry))).toStrictEqual([
			"oxlint-comments",
		]);

		// Every rule left must belong to a plugin the config still registers —
		// oxlint fails the whole build otherwise.
		expect(unregisteredRules(config)).toStrictEqual([]);
	});

	it("should keep the oxlint-comments rules enabled in native-only mode", async ({ expect }) => {
		expect.assertions(2);

		const enabled = enabledOxlintRules(await nativeOnlyOxlintConfig());
		const directiveRules = [...enabled].filter((rule) => rule.startsWith("oxlint-comments/"));

		expect(directiveRules).toContain("oxlint-comments/require-description");
		expect(directiveRules.length).toBeGreaterThan(3);
	});

	it("should keep jsPlugin-mapped rules in ESLint", async ({ expect }) => {
		expect.assertions(3);

		const eslintOnly = await eslintRules({});
		const full = await eslintRules({ oxlint: true });
		const native = await eslintRules({ oxlint: "native" });

		const jsPluginRules = [...eslintOnly].filter((rule) => isPresetRuleJsPlugin(rule));

		// The mode only means something if the mapping has jsPlugin rules the
		// full hand-off moves out of ESLint.
		expect(jsPluginRules.length).toBeGreaterThan(10);

		const movedInFullMode = jsPluginRules.filter((rule) => !full.has(rule));

		expect(movedInFullMode).toStrictEqual(jsPluginRules);

		const movedInNativeMode = jsPluginRules.filter((rule) => !native.has(rule));

		expect(movedInNativeMode).toStrictEqual([]);
	});

	it("should still hand the native rules to oxlint", async ({ expect }) => {
		expect.assertions(3);

		const eslintOnly = await eslintRules({});
		const native = await eslintRules({ oxlint: "native" });
		const dropped = [...eslintOnly].filter((rule) => !native.has(rule));

		expect(dropped.length).toBeGreaterThan(100);

		// Only mapped, non-jsPlugin rules may leave ESLint in this mode...
		const wrongTarget = dropped.filter((rule) => mustStayInEslint(rule));

		expect(wrongTarget).toStrictEqual([]);

		// ...and each one must be enabled in the oxlint config, or it runs in
		// neither engine.
		const oxlintEnabled = enabledOxlintRules(await nativeOnlyOxlintConfig());
		const missing = dropped.filter((rule) => !oxlintEnabled.has(translateRuleToOxlint(rule)));

		expect(missing).toStrictEqual([]);
	});

	it("should keep formatting of real TS files in ESLint", async ({ expect }) => {
		expect.assertions(2);

		// Full hybrid leaves real JS/TS files to oxlint's oxfmt jsPlugin and
		// only formats Markdown code blocks; native-only loads no jsPlugin, so
		// ESLint must format the source files itself.
		const full = await isentinel({ name: "test/fmt-full", ...baseOptions, oxlint: true });
		const native = await isentinel({
			name: "test/fmt-native",
			...baseOptions,
			oxlint: "native",
		});

		const sourcePath = "src/index.ts";
		const fullRules = enabledFromEffective(effectiveEslintRules([...full], sourcePath));
		const nativeRules = enabledFromEffective(effectiveEslintRules([...native], sourcePath));

		expect(fullRules.has("oxfmt/oxfmt")).toBe(false);
		expect(nativeRules.has("oxfmt/oxfmt")).toBe(true);
	});

	// Oxlint's native ports of these rules do not use type information, so they
	// do not follow `settings.vitest.typecheck`.
	it.for([
		{ oxlint: true, oxlintOptions: {} },
		{ oxlint: "native", oxlintOptions: { jsPlugins: false } },
	] as const)(
		"should keep the vitest title rules in ESLint with oxlint: $oxlint",
		async ({ oxlint, oxlintOptions }, { expect }) => {
			expect.assertions(4);

			const testOptions = { vitest: true };
			const composer = await isentinel({
				name: "test/valid-title",
				...baseOptions,
				oxlint,
				test: testOptions,
			});
			const rules = enabledFromEffective(
				effectiveEslintRules([...composer], "src/a.spec.ts"),
			);
			const oxlintEnabled = enabledOxlintRules(
				await oxlintIsentinel({
					name: "test/oxlint-valid-title",
					...baseOptions,
					...oxlintOptions,
					test: testOptions,
				}),
			);

			expect(rules.has("vitest/valid-title")).toBe(true);
			expect(oxlintEnabled.has("vitest/valid-title")).toBe(false);
			expect(rules.has("vitest/prefer-describe-function-title")).toBe(true);
			expect(oxlintEnabled.has("vitest/prefer-describe-function-title")).toBe(false);
		},
	);

	it("should stamp the hybrid marker", async ({ expect }) => {
		expect.assertions(1);

		const composer = await isentinel({
			name: "test/native-only-marker",
			...baseOptions,
			oxlint: "native",
		});
		const marker = [...composer].find((config) => config.name === "isentinel/oxlint-marker");

		expect(marker!.settings!["isentinel/oxlint"]).toBe(true);
	});

	it("should not double-lint a rule in both engines", async ({ expect }) => {
		expect.assertions(1);

		const native = await eslintRules({ oxlint: "native" });
		const oxlintEnabled = enabledOxlintRules(await nativeOnlyOxlintConfig());

		const shared = [...native]
			.filter((rule) => oxlintRuleMapping[rule] !== undefined)
			.filter((rule) => oxlintEnabled.has(translateRuleToOxlint(rule)));

		expect(shared).toStrictEqual([]);
	});
});
