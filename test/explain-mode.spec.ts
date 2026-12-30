import type { Linter, Rule } from "eslint";
import { ESLint } from "eslint";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import type { TestContext } from "vitest";
import { describe, it, vi } from "vitest";

import type { ExplainMode, OptionsConfig } from "../src/index.ts";
import { applyExplainMode, explainMode, isentinel } from "../src/index.ts";
import {
	applyExplainMode as applyOxlintExplainMode,
	isentinel as oxlintConfig,
} from "../src/oxlint/index.ts";
import { OXLINT_FIXTURES_TEMP, OXLINT_TIMEOUT, runOxlint } from "./oxlint-run.ts";

type Options = Partial<Omit<OptionsConfig, "ignores" | "namedConfigs">>;

type OxlintResult = Awaited<ReturnType<typeof oxlintConfig>>;

interface ChildReport {
	packages: Array<string>;
	rules: Array<string>;
}

interface FormatterReport {
	/** Rules outside the formatter prefixes whose entries differ. */
	differences: Array<string>;
	/** Loads of `oxfmt.config.ts` by the ESLint factory in explain mode. */
	explainLoads: number;
	/** The same, with a formatter rule listed. */
	formatterRuleLoads: number;
	/** The same, for both factories with explain mode off. */
	fullLoads: number;
	/** The same as `explainLoads`, for the oxlint factory. */
	oxlintExplainLoads: number;
}

const PROJECT_ROOT = path.resolve(import.meta.dirname, "..");
const SAMPLE = path.join(PROJECT_ROOT, "fixtures", "explain", "src", "sample.spec.ts");
const FORMATTER_DIRECTORY = path.join(PROJECT_ROOT, "fixtures", "explain", "formatter");
const SOURCE = path.join(PROJECT_ROOT, "fixtures", "explain", "src", "source.ts");
const SAMPLE_JSON = path.join(PROJECT_ROOT, "fixtures", "explain", "sample.json");
const SAMPLE_YAML = path.join(PROJECT_ROOT, "fixtures", "explain", "sample.yaml");

/** `ts/no-floating-promises` needs types, and `max-lines` does not fire. */
const LISTED = [
	"flawless/no-conditional-in-test",
	"max-lines",
	"no-var",
	"roblox/no-null",
	"ts/no-floating-promises",
	"vitest/no-hooks",
];

const PACKAGE: Options = { roblox: false, test: { vitest: true }, type: "package" };

const PRESETS: Record<string, Options> = {
	hybrid: { ...PACKAGE, oxlint: true },
	package: PACKAGE,
	roblox: {},
};

const FILES = [
	"fixtures/explain/src/sample.spec.ts",
	"src/index.ts",
	"src/component.tsx",
	"scripts/build.js",
	"package.json",
	"pnpm-workspace.yaml",
	"mise.toml",
	"README.md",
];

const OXLINT_OPTIONS = {
	name: "test/explain-mode",
	gitignore: false,
	roblox: false,
	test: { vitest: true },
	type: "package",
} as const;

const OXLINT_LISTED = ["no-var", "ts/no-explicit-any", "unicorn/no-null", "vitest/no-hooks"];

/** A consumer rule that reports every file. */
const consumerRule: Rule.RuleModule = {
	create(context) {
		return {
			Program(node): void {
				context.report({ message: "flagged", node });
			},
		};
	},
};

const consumer: Linter.Config = {
	name: "consumer/rules",
	files: ["**/*.ts"],
	plugins: { mine: { rules: { flag: consumerRule, other: consumerRule } } },
	rules: { "mine/flag": "error", "mine/other": "error" },
};

const consumerWithoutPlugin: Linter.Config = {
	name: "consumer/rules",
	files: ["**/*.ts"],
	rules: { "mine/flag": "error", "mine/other": "error" },
};

function linter(config: ReadonlyArray<Linter.Config>): ESLint {
	return new ESLint({
		cwd: PROJECT_ROOT,
		overrideConfig: [...config],
		overrideConfigFile: true,
	});
}

async function build(options: Options, ...userConfigs: Array<Linter.Config>): Promise<ESLint> {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the consumer plugin's rules are not in the typed rule map
	return linter(await isentinel({ gitignore: false, ...options }, ...(userConfigs as [])));
}

async function rulesFor(eslint: ESLint, file: string): Promise<Record<string, unknown>> {
	const config: unknown = await eslint.calculateConfigForFile(path.join(PROJECT_ROOT, file));
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the resolved config of a file
	return (config as undefined | { rules?: Record<string, unknown> })?.rules ?? {};
}

async function rulesForAll(eslint: ESLint): Promise<Record<string, Record<string, unknown>>> {
	const entries = await Promise.all(
		FILES.map(async (file) => [file, await rulesFor(eslint, file)] as const),
	);
	return Object.fromEntries(entries);
}

function pick(rules: Record<string, unknown>, names: Array<string>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(rules).filter(([rule]) => names.includes(rule)));
}

function pickAll(
	byFile: Record<string, Record<string, unknown>>,
): Record<string, Record<string, unknown>> {
	return Object.fromEntries(
		Object.entries(byFile).map(([file, rules]) => [file, pick(rules, LISTED)]),
	);
}

async function ruleIds(eslint: ESLint, file = SAMPLE): Promise<Array<string>> {
	const [result] = await eslint.lintFiles([file]);
	const ids = result?.messages.map((message) => message.ruleId ?? message.message);
	return [...new Set(ids)].toSorted();
}

function explainOn(onTestFinished: TestContext["onTestFinished"]): void {
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	vi.stubEnv("ESLINT_EXPLAIN", "1");
}

function modeFor(rules: Array<string>): ExplainMode {
	const mode = explainMode(rules);
	if (mode === undefined) {
		throw new Error("explain mode is off");
	}

	return mode;
}

function runChild(options: Options, file = SAMPLE): ChildReport {
	const output = execFileSync(
		process.execPath,
		[path.join(import.meta.dirname, "explain-child.ts"), "lint", file, JSON.stringify(options)],
		{ cwd: PROJECT_ROOT, encoding: "utf8", env: process.env },
	);
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the child prints this shape
	return JSON.parse(output) as ChildReport;
}

function runFormatterChild(options: Options): FormatterReport {
	const output = execFileSync(
		process.execPath,
		[
			path.join(import.meta.dirname, "explain-child.ts"),
			"formatter",
			"sample.spec.ts",
			JSON.stringify(options),
		],
		{ cwd: FORMATTER_DIRECTORY, encoding: "utf8", env: process.env },
	);
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the child prints this shape
	return JSON.parse(output) as FormatterReport;
}

function lintPackages({ packages }: ChildReport): Array<string> {
	return packages.filter((name) => /plugin|parser|markdown|stylistic/.test(name));
}

function ruleEntries(config: OxlintResult, names?: ReadonlySet<string>): Array<unknown> {
	return (config.overrides ?? []).flatMap(({ excludeFiles, files, rules = {} }) => {
		const kept = Object.entries(rules).filter(([rule]) => names?.has(rule) !== false);
		return kept.length === 0 ? [] : [{ excludeFiles, files, rules: Object.fromEntries(kept) }];
	});
}

function jsPluginNames(config: Pick<OxlintResult, "jsPlugins">): Array<string> {
	return (config.jsPlugins ?? []).map((entry) => {
		return typeof entry === "string" ? entry : entry.name;
	});
}

function overrideJsPluginNames(config: OxlintResult): Array<string> {
	const names = (config.overrides ?? []).flatMap((override) => jsPluginNames(override));
	return [...new Set(names)].toSorted();
}

function categoryValues(config: OxlintResult): Set<unknown> {
	return new Set(Object.values(config.categories ?? {}));
}

function typeAware(config: OxlintResult): boolean | undefined {
	return config.options?.typeAware;
}

function codes(diagnostics: Array<string>): Array<string> {
	return diagnostics.map((diagnostic) => diagnostic.slice(diagnostic.indexOf(" ") + 1));
}

describe("explain mode in the ESLint factory", () => {
	it.for(Object.entries(PRESETS))(
		"should give each listed rule the entries of the full config (%s)",
		async ([, options], { expect, onTestFinished }) => {
			expect.assertions(1);

			const full = await build({ ...options, explain: LISTED, typeAware: false });
			explainOn(onTestFinished);
			const explain = await build({ ...options, explain: LISTED });

			await expect(rulesForAll(explain)).resolves.toStrictEqual(
				pickAll(await rulesForAll(full)),
			);
		},
	);

	it("should report only the listed rules", async ({ expect, onTestFinished }) => {
		expect.assertions(2);

		explainOn(onTestFinished);

		const roblox = await build({ explain: LISTED });
		const packaged = await build({ ...PACKAGE, explain: LISTED });

		await expect(ruleIds(roblox)).resolves.toStrictEqual(["no-var", "roblox/no-null"]);
		await expect(ruleIds(packaged)).resolves.toStrictEqual([
			"flawless/no-conditional-in-test",
			"no-var",
			"vitest/no-hooks",
		]);
	});

	it("should lint a file of another language", async ({ expect, onTestFinished }) => {
		expect.assertions(2);

		explainOn(onTestFinished);

		const explain = await build({ explain: ["jsonc/no-dupe-keys", "yaml/plain-scalar"] });

		await expect(ruleIds(explain, SAMPLE_JSON)).resolves.toStrictEqual(["jsonc/no-dupe-keys"]);
		await expect(ruleIds(explain, SAMPLE_YAML)).resolves.toStrictEqual(["yaml/plain-scalar"]);
	});

	it("should leave a hybrid rule to oxlint", async ({ expect, onTestFinished }) => {
		expect.assertions(1);

		explainOn(onTestFinished);

		const hybrid = await build({ ...PACKAGE, explain: LISTED, oxlint: true });

		await expect(ruleIds(hybrid)).resolves.toStrictEqual([]);
	});

	it("should run no rule that needs type information", async ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const full = await build({ ...PACKAGE, explain: LISTED });
		explainOn(onTestFinished);
		const explain = await build({ ...PACKAGE, explain: LISTED, typeAware: true });

		await expect(rulesFor(full, "src/index.ts")).resolves.toHaveProperty([
			"ts/no-floating-promises",
		]);
		await expect(rulesFor(explain, "src/index.ts")).resolves.not.toHaveProperty([
			"ts/no-floating-promises",
		]);
	});

	it("should run no rule when the list is empty", async ({ expect, onTestFinished }) => {
		expect.assertions(1);

		explainOn(onTestFinished);

		const explain = await build({});

		await expect(ruleIds(explain)).resolves.toStrictEqual([]);
	});

	it("should build the full config when the variable is not set", async ({ expect }) => {
		expect.assertions(2);

		const withList = await build({ explain: LISTED });
		const without = await build({});

		expect(explainMode(LISTED)).toBeUndefined();
		await expect(rulesFor(withList, "src/index.ts")).resolves.toStrictEqual(
			await rulesFor(without, "src/index.ts"),
		);
	});

	it("should load only the plugins of the listed rules", ({ expect, onTestFinished }) => {
		expect.assertions(3);

		const options = {
			...PACKAGE,
			explain: ["no-var", "vitest/no-hooks"],
			projectStructure: true,
		};
		const full = runChild(options);
		explainOn(onTestFinished);
		const explain = runChild(options);

		expect(lintPackages(full)).toStrictEqual(
			expect.arrayContaining([
				"@stylistic/eslint-plugin",
				"eslint-plugin-project-structure",
				"eslint-plugin-unicorn",
				"toml-eslint-parser",
			]),
		);
		expect(lintPackages(explain)).toStrictEqual([
			// Part of `eslint`.
			"@eslint/plugin-kit",
			// Its presets decide which core rules are off in TypeScript files.
			"@typescript-eslint/eslint-plugin",
			"@typescript-eslint/parser",
			"@vitest/eslint-plugin",
		]);
		expect(explain.rules.toSorted()).toStrictEqual(["no-var", "vitest/no-hooks"]);
	});

	it("should load a test plugin only for a test file", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		explainOn(onTestFinished);

		const explain = runChild({ ...PACKAGE, explain: ["no-var", "vitest/no-hooks"] }, SOURCE);

		expect(lintPackages(explain)).toStrictEqual([
			"@eslint/plugin-kit",
			"@typescript-eslint/eslint-plugin",
			"@typescript-eslint/parser",
		]);
	});

	it("should read the formatter config only for a rule that uses it", ({ expect }) => {
		expect.assertions(2);

		const { differences, ...loads } = runFormatterChild(PACKAGE);

		expect(loads).toStrictEqual({
			explainLoads: 0,
			formatterRuleLoads: 1,
			fullLoads: 2,
			oxlintExplainLoads: 0,
		});
		expect(differences).toStrictEqual([]);
	});

	it("should run a listed consumer rule and no unlisted one", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		explainOn(onTestFinished);

		const explain = await build({ explain: ["mine/flag"] }, consumer);

		await expect(ruleIds(explain)).resolves.toStrictEqual(["mine/flag"]);
	});

	it("should let a consumer leave out a plugin that has no listed rule", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		explainOn(onTestFinished);

		const mode = modeFor(["no-var"]);
		const explain = await build({ explain: ["no-var"] }, consumerWithoutPlugin);

		expect(mode.rules).toStrictEqual(new Set(["no-var"]));
		expect(mode.usesPlugin("mine")).toBe(false);
		await expect(ruleIds(explain)).resolves.toStrictEqual(["no-var"]);
	});

	it("should filter configs that a consumer adds after the factory", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		explainOn(onTestFinished);

		const base = await isentinel({ explain: ["mine/flag"], gitignore: false });
		const explain = linter(applyExplainMode([...base, consumer], modeFor(["mine/flag"])));

		await expect(ruleIds(explain)).resolves.toStrictEqual(["mine/flag"]);
	});

	it("should keep a preset plugin for a rule that a later config enables", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		explainOn(onTestFinished);

		const listed = ["unicorn/no-null"];
		const later: Linter.Config = { files: ["**/*.ts"], rules: { "unicorn/no-null": "error" } };
		const base = await isentinel({ explain: listed, gitignore: false });
		const explain = linter(applyExplainMode([...base, later], modeFor(listed)));

		await expect(ruleIds(linter(base))).resolves.toStrictEqual([]);
		await expect(ruleIds(explain)).resolves.toStrictEqual(["unicorn/no-null"]);
	});
});

describe("explain mode in the oxlint factory", () => {
	it("should give each listed rule the entries of the full config", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const full = await oxlintConfig({ ...OXLINT_OPTIONS, explain: OXLINT_LISTED });
		explainOn(onTestFinished);
		const explain = await oxlintConfig({ ...OXLINT_OPTIONS, explain: OXLINT_LISTED });

		const expected = ruleEntries(
			full,
			new Set(["no-var", "typescript/no-explicit-any", "unicorn/no-null", "vitest/no-hooks"]),
		);

		expect(expected.length).toBeGreaterThan(2);
		expect(ruleEntries(explain)).toStrictEqual(expected);
	});

	it("should load only the jsPlugins of the listed rules", async ({ expect, onTestFinished }) => {
		expect.assertions(3);

		const listed = ["flawless/no-conditional-in-test"];
		const full = await oxlintConfig({ ...OXLINT_OPTIONS, explain: listed });
		explainOn(onTestFinished);
		const explain = await oxlintConfig({ ...OXLINT_OPTIONS, explain: listed });
		const native = await oxlintConfig({ ...OXLINT_OPTIONS, explain: OXLINT_LISTED });

		expect(jsPluginNames(full).length).toBeGreaterThan(5);
		expect(jsPluginNames(explain)).toStrictEqual(["flawless"]);
		expect(jsPluginNames(native)).toStrictEqual([]);
	});

	it("should turn off categories and type-aware linting", async ({ expect, onTestFinished }) => {
		expect.assertions(3);

		explainOn(onTestFinished);

		const explain = await oxlintConfig({
			...OXLINT_OPTIONS,
			categories: { correctness: "error" },
			explain: OXLINT_LISTED,
			options: { typeAware: true },
		});
		const typed = await oxlintConfig({
			...OXLINT_OPTIONS,
			explain: ["ts/no-floating-promises"],
			options: { typeAware: true },
		});

		expect(categoryValues(explain)).toStrictEqual(new Set(["off"]));
		expect(typeAware(explain)).toBe(false);
		expect(typeAware(typed)).toBe(true);
	});

	it(
		"should report only the listed rules",
		async ({ expect, onTestFinished }) => {
			expect.assertions(1);

			explainOn(onTestFinished);

			const directory = path.resolve(OXLINT_FIXTURES_TEMP, "explain-mode");
			await fs.mkdir(path.join(directory, "src"), { recursive: true });
			await fs.copyFile(SAMPLE, path.join(directory, "src", "sample.spec.ts"));
			const config = await oxlintConfig({
				...OXLINT_OPTIONS,
				explain: ["flawless/no-conditional-in-test", "no-var", "vitest/no-hooks"],
			});
			await fs.writeFile(path.join(directory, ".oxlintrc.json"), JSON.stringify(config));

			const diagnostics = runOxlint(directory);
			await fs.rm(directory, { force: true, recursive: true });

			expect(codes(diagnostics)).toStrictEqual([
				"eslint(no-var)",
				"flawless(no-conditional-in-test)",
				"vitest(no-hooks)",
			]);
		},
		OXLINT_TIMEOUT,
	);

	it("should register only the jsPlugins of the listed rules on overrides", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const full = await oxlintConfig({ ...OXLINT_OPTIONS, explain: ["max-lines"] });
		explainOn(onTestFinished);
		const native = await oxlintConfig({
			...OXLINT_OPTIONS,
			explain: ["max-lines", "vitest/no-hooks"],
		});
		const explain = await oxlintConfig({
			...OXLINT_OPTIONS,
			explain: ["flawless/no-conditional-in-test"],
		});

		expect(overrideJsPluginNames(full).length).toBeGreaterThan(5);
		expect(overrideJsPluginNames(native)).toStrictEqual([]);
		expect(overrideJsPluginNames(explain)).toStrictEqual(["flawless"]);
	});

	it("should keep the jsPlugin of each listed rule that stays", ({ expect, onTestFinished }) => {
		expect.assertions(3);

		explainOn(onTestFinished);

		const named = { name: "custom", specifier: "eslint-plugin-custom" };
		const other = { name: "other", specifier: "eslint-plugin-other" };
		const mode = modeFor(["custom/rule"]);
		const off = applyOxlintExplainMode(
			{ jsPlugins: [named, other], rules: { "custom/rule": "off", "other/rule": "error" } },
			mode,
		);
		const bare = applyOxlintExplainMode(
			{ jsPlugins: ["eslint-plugin-custom", other], rules: { "custom/rule": "error" } },
			mode,
		);
		const known = applyOxlintExplainMode(
			{ jsPlugins: ["eslint-plugin-unused", named], rules: { "custom/rule": "error" } },
			mode,
		);

		expect(off.jsPlugins).toStrictEqual([named]);
		expect(bare.jsPlugins).toStrictEqual(["eslint-plugin-custom"]);
		expect(known.jsPlugins).toStrictEqual([named]);
	});

	it("should know a type-aware rule by its other plugin name", ({ expect, onTestFinished }) => {
		expect.assertions(2);

		explainOn(onTestFinished);

		const explain = applyOxlintExplainMode(
			{
				options: { typeAware: true },
				rules: { "@typescript-eslint/no-floating-promises": "error", "no-var": "error" },
			},
			modeFor(["ts/no-floating-promises"]),
		);

		expect(explain.rules).toStrictEqual({ "@typescript-eslint/no-floating-promises": "error" });
		expect(typeAware(explain)).toBe(true);
	});

	it("should turn off each category that the config does not name", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		explainOn(onTestFinished);

		const explain = applyOxlintExplainMode({ rules: {} }, modeFor(["no-var"]));

		expect(explain.categories).toStrictEqual({
			correctness: "off",
			nursery: "off",
			pedantic: "off",
			perf: "off",
			restriction: "off",
			style: "off",
			suspicious: "off",
		});
	});

	it("should filter consumer fragments and later configs", async ({ expect, onTestFinished }) => {
		expect.assertions(2);

		explainOn(onTestFinished);

		const rules = { "no-console": "error", "no-debugger": "error" } as const;
		const explain = await oxlintConfig(
			{ ...OXLINT_OPTIONS, explain: ["no-debugger"] },
			{ name: "consumer", files: ["**/*.ts"], rules },
		);
		const later = applyOxlintExplainMode(
			{ overrides: [{ files: ["**/*.ts"], rules }] },
			modeFor(["no-debugger"]),
		);

		expect(ruleEntries(explain).at(-1)).toStrictEqual({
			excludeFiles: undefined,
			files: ["**/*.ts"],
			rules: { "no-debugger": "error" },
		});
		expect(later.overrides).toStrictEqual([
			{ files: ["**/*.ts"], rules: { "no-debugger": "error" } },
		]);
	});
});
