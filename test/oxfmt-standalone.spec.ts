// cspell:words cjsx ctsx mjsx mtsx
import { ESLint } from "eslint";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import type { TestContext } from "vitest";
import { describe, it, vi } from "vitest";

import { expandBraces, unformattedFilePatterns } from "../src/formatted-files.ts";
import { GLOB_EXCLUDE } from "../src/globs.ts";
import { isRecord } from "../src/guards.ts";
import { isentinel } from "../src/index.ts";
import { isentinelOxfmt } from "../src/oxfmt/index.ts";
import { isentinel as oxlint } from "../src/oxlint/index.ts";
import { effectiveOxlintRules } from "./oxlint-helpers.ts";

const OXFMT_ENTRY = pathToFileURL(path.resolve(import.meta.dirname, "../src/oxfmt/index.ts")).href;

/**
 * Point `process.cwd()` at a throwaway project holding the given files.
 *
 * @param onTestFinished - Registers the cleanup.
 * @param files - File names mapped to their contents.
 * @returns The project directory.
 */
function useProject(
	onTestFinished: TestContext["onTestFinished"],
	files: Record<string, string>,
): string {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "isentinel-oxfmt-"));
	onTestFinished(() => {
		vi.restoreAllMocks();
		fs.rmSync(directory, { force: true, recursive: true });
	});
	for (const [name, contents] of Object.entries(files)) {
		fs.writeFileSync(path.join(directory, name), contents, "utf-8");
	}

	vi.spyOn(process, "cwd").mockReturnValue(directory);
	return directory;
}

/**
 * Build an `oxfmt.config.ts` that calls `isentinelOxfmt` with `options`.
 *
 * @param options - Source text of the options object.
 * @returns The module source.
 */
function oxfmtConfigModule(options: string): string {
	return `import { isentinelOxfmt } from ${JSON.stringify(OXFMT_ENTRY)};\nexport default isentinelOxfmt(${options});\n`;
}

function ruleEntry(rules: unknown, rule: string): unknown {
	return isRecord(rules) ? rules[rule] : undefined;
}

function ruleOptions(rules: unknown, rule: string): unknown {
	const entry = isRecord(rules) ? rules[rule] : undefined;
	return Array.isArray(entry) ? entry[1] : undefined;
}

async function effectiveRules(
	file: string,
	options: Parameters<typeof isentinel>[0] = {},
): Promise<unknown> {
	const configs = await isentinel({ roblox: false, type: "package", ...options });
	const eslint = new ESLint({ overrideConfig: [...configs], overrideConfigFile: true });
	const config: unknown = await eslint.calculateConfigForFile(file);
	return isRecord(config) ? config["rules"] : undefined;
}

function severityOf(rules: unknown, rule: string): unknown {
	const entry = ruleEntry(rules, rule);
	return Array.isArray(entry) ? entry[0] : entry;
}

function enablesOxfmt(rules: unknown): boolean {
	const entry = isRecord(rules) ? rules["oxfmt/oxfmt"] : undefined;
	const severity: unknown = Array.isArray(entry) ? entry[0] : entry;
	return severity !== undefined && severity !== "off" && severity !== 0;
}

/**
 * The `files` globs of every config that enables `oxfmt/oxfmt`.
 *
 * @param configs - The resolved configs.
 * @returns The globs, as strings.
 */
function formattedGlobs(
	configs: ReadonlyArray<{ files?: unknown; rules?: unknown }>,
): Array<string> {
	return configs
		.filter((config) => enablesOxfmt(config.rules))
		.flatMap((config) => [config.files ?? []].flat(2))
		.map(String);
}

describe(isentinelOxfmt, () => {
	it("should append ignore patterns and overrides, and replace other keys", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(5);

		useProject(onTestFinished, {});
		const config = isentinelOxfmt({
			ignorePatterns: ["generated/**"],
			overrides: [{ files: ["*.json"], options: { tabWidth: 8 } }],
			printWidth: 120,
			sortImports: false,
		});

		expect(config.printWidth).toBe(120);
		expect(config.sortImports).toBe(false);
		expect(config.ignorePatterns).toStrictEqual([
			...unformattedFilePatterns(),
			...GLOB_EXCLUDE,
			"generated/**",
		]);
		expect(config.overrides!.map((override) => override.files)).toStrictEqual([
			["**/*.md"],
			["**/*.toml"],
			["**/*.y{,a}ml"],
			["**/*.json5"],
			["./*.json"],
		]);
		expect(config.overrides![0]!.options).toMatchObject({
			embeddedLanguageFormatting: "off",
			printWidth: 80,
			proseWrap: "always",
		});
	});

	it("should pass the preset's ignore patterns to an ignorePatterns function", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(4);

		useProject(onTestFinished, {});
		let received: Array<string> = [];
		const config = isentinelOxfmt({
			ignorePatterns: (originals) => {
				received = originals;
				return [
					...originals.filter((pattern) => pattern !== "**/coverage"),
					"**/.mise/locks/**",
				];
			},
		});

		expect(received).toStrictEqual([...unformattedFilePatterns(), ...GLOB_EXCLUDE]);
		expect(received).toContain("**/coverage");
		expect(config.ignorePatterns).not.toContain("**/coverage");
		expect(config.ignorePatterns).toStrictEqual([
			...unformattedFilePatterns(),
			...GLOB_EXCLUDE.filter((pattern) => pattern !== "**/coverage"),
			"**/.mise/locks/**",
		]);
	});

	it("should format only the files ESLint mode formats", ({ expect }) => {
		expect.assertions(5);

		const patterns = unformattedFilePatterns();

		expect(patterns.slice(0, 2)).toStrictEqual(["*", "!*/"]);
		expect(patterns).toContain("!**/*.cjs");
		expect(patterns).toContain("!**/*.json5");
		expect(patterns).toContain("!**/*.toml");
		expect(
			patterns.filter((pattern) => /mdx|markdown|htm$|gql|vue/.test(pattern)),
		).toStrictEqual([]);
	});

	it("should take componentExts and formatters as the factories do", ({ expect }) => {
		expect.assertions(3);

		const patterns = unformattedFilePatterns({
			componentExts: ["vue"],
			formatters: { css: false, markdown: false },
		});

		expect(patterns).toContain("!**/*.vue");
		expect(patterns).not.toContain("!**/*.md");
		expect(unformattedFilePatterns({ formatters: false })).toStrictEqual([
			"*",
			"!*/",
			"!**/*.js",
			"!**/*.cjs",
			"!**/*.mjs",
			"!**/*.jsx",
			"!**/*.cjsx",
			"!**/*.mjsx",
			"!**/*.ts",
			"!**/*.cts",
			"!**/*.mts",
			"!**/*.tsx",
			"!**/*.ctsx",
			"!**/*.mtsx",
		]);
	});

	it("should expand brace sets for ignore files", ({ expect }) => {
		expect.assertions(2);

		expect(expandBraces("**/*.y{,a}ml")).toStrictEqual(["**/*.yml", "**/*.yaml"]);
		expect(expandBraces("a{b,{c,d}}e")).toStrictEqual(["abe", "ace", "ade"]);
	});

	it("should start from the preset defaults", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		useProject(onTestFinished, {});

		expect(isentinelOxfmt()).toMatchObject({ printWidth: 100, tabWidth: 4, useTabs: true });
	});
});

describe("oxfmt.config.ts loading", () => {
	it("should keep maxLen and hand oxfmt's printWidth to arrow-return-style", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		useProject(onTestFinished, { "oxfmt.config.ts": oxfmtConfigModule("{ printWidth: 100 }") });

		const eslintConfigs = await isentinel({
			roblox: false,
			stylistic: { maxLen: 80 },
			type: "package",
		});
		const { rules } = eslintConfigs.find(
			(config) => config.name === "isentinel/flawless/rules",
		)!;

		expect(ruleOptions(rules, "flawless/arrow-return-style")).toMatchObject({
			maxLen: 80,
			useOxfmt: { printWidth: 100 },
		});

		const oxlintConfig = await oxlint({
			name: "test/oxfmt",
			roblox: false,
			stylistic: { maxLen: 80 },
			type: "package",
		});
		const oxlintRules = oxlintConfig.overrides!.find(
			(override) => override.rules!["flawless/arrow-return-style"] !== undefined,
		)!.rules;

		expect(ruleOptions(oxlintRules, "flawless/arrow-return-style")).toMatchObject({
			maxLen: 80,
			useOxfmt: { printWidth: 100 },
		});
	});

	it("should read printWidth and tabWidth from the config", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		useProject(onTestFinished, {
			"oxfmt.config.ts": oxfmtConfigModule("{ printWidth: 120, tabWidth: 2 }"),
		});

		const eslintConfigs = await isentinel({ roblox: false, type: "package" });
		const flawlessRules = eslintConfigs.find(
			(config) => config.name === "isentinel/flawless/rules",
		)!.rules;
		const oxfmtRules = eslintConfigs.find(
			(config) => config.name === "isentinel/oxfmt/typescript",
		)!.rules;

		expect(ruleOptions(flawlessRules, "flawless/arrow-return-style")).toMatchObject({
			maxLen: 120,
			tabWidth: 2,
			useOxfmt: { printWidth: 120 },
		});

		const formatOptions = ruleOptions(oxfmtRules, "oxfmt/oxfmt");

		expect(formatOptions).toMatchObject({ printWidth: 120, tabWidth: 2 });
		expect(formatOptions).not.toHaveProperty("ignorePatterns");
	});

	it.for([
		{
			changed: "oxfmt.config.ts",
			files: { "oxfmt.config.ts": oxfmtConfigModule("{ printWidth: 101 }") },
			next: oxfmtConfigModule("{ printWidth: 102 }"),
		},
		{
			changed: ".prettierrc",
			files: {
				".prettierrc": '{ "printWidth": 101 }',
				"oxfmt.config.ts": oxfmtConfigModule(""),
			},
			next: '{ "printWidth": 102 }',
		},
	])(
		"should read the config again after $changed changes",
		async ({ changed, files, next }, { expect, onTestFinished }) => {
			expect.assertions(2);

			const directory = useProject(onTestFinished, files);
			async function printWidth(): Promise<unknown> {
				const configs = await isentinel({ roblox: false, type: "package" });
				const { rules } = configs.find(
					(config) => config.name === "isentinel/flawless/rules",
				)!;
				return ruleOptions(rules, "flawless/arrow-return-style");
			}

			await expect(printWidth()).resolves.toMatchObject({ useOxfmt: { printWidth: 101 } });

			fs.writeFileSync(path.join(directory, changed), next, "utf-8");

			await expect(printWidth()).resolves.toMatchObject({ useOxfmt: { printWidth: 102 } });
		},
	);

	it("should fail clearly when the config cannot load", async ({ expect, onTestFinished }) => {
		expect.assertions(2);

		useProject(onTestFinished, { "oxfmt.config.ts": "throw new Error('boom');\n" });

		await expect(isentinel({ roblox: false, type: "package" })).rejects.toThrow(
			/Failed to load oxfmt\.config\.ts/,
		);
		await expect(
			oxlint({ name: "test/oxfmt", roblox: false, type: "package" }),
		).rejects.toThrow(/Failed to load oxfmt\.config\.ts/);
	});

	it("should warn when an override changes the width of JS/TS files", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		useProject(onTestFinished, {
			"oxfmt.config.ts": oxfmtConfigModule(
				'{ overrides: [{ files: ["**/*.ts"], options: { printWidth: 80 } }] }',
			),
		});
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

		await isentinel({ roblox: false, type: "package" });

		expect(warn).toHaveBeenCalledWith(expect.stringContaining("use the root values"));
	});
});

describe("oxfmt config discovery", () => {
	it("should hand the oxlint factory a non-default width from the config", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		useProject(onTestFinished, {
			"oxfmt.config.ts": oxfmtConfigModule("{ printWidth: 123, tabWidth: 3 }"),
		});

		const oxlintConfig = await oxlint({ name: "test/oxfmt", roblox: false, type: "package" });
		const oxlintRules = oxlintConfig.overrides!.find(
			(override) => override.rules!["flawless/arrow-return-style"] !== undefined,
		)!.rules;

		expect(ruleOptions(oxlintRules, "flawless/arrow-return-style")).toMatchObject({
			maxLen: 123,
			tabWidth: 3,
			useOxfmt: { printWidth: 123 },
		});
	});

	it("should find the config in a parent directory", async ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const root = useProject(onTestFinished, { ".oxfmtrc.json": '{ "printWidth": 111 }' });
		const nested = path.join(root, "packages", "app");
		fs.mkdirSync(nested, { recursive: true });
		vi.spyOn(process, "cwd").mockReturnValue(nested);

		const configs = await isentinel({ roblox: false, type: "package" });
		const { rules } = configs.find((config) => config.name === "isentinel/oxfmt/typescript")!;

		expect(ruleOptions(rules, "oxfmt/oxfmt")).toMatchObject({ printWidth: 111 });
	});

	it("should refuse two config files in one directory, as oxfmt does", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		useProject(onTestFinished, {
			".oxfmtrc.json": "{}",
			"oxfmt.config.ts": oxfmtConfigModule("{}"),
		});

		await expect(
			oxlint({ name: "test/oxfmt", roblox: false, type: "package" }),
		).rejects.toThrow(/Both '\.oxfmtrc\.json' and 'oxfmt\.config\.ts' found/);
	});

	it("should ignore config modules oxfmt does not discover", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		useProject(onTestFinished, { "oxfmt.config.js": "export default { printWidth: 111 };\n" });

		const configs = await isentinel({ roblox: false, type: "package" });
		const { rules } = configs.find((config) => config.name === "isentinel/oxfmt/typescript")!;

		expect(ruleOptions(rules, "oxfmt/oxfmt")).toMatchObject({ printWidth: 100 });
	});

	it("should strip ignorePatterns and overrides from .oxfmtrc.json", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		useProject(onTestFinished, {
			".oxfmtrc.json": JSON.stringify({
				ignorePatterns: ["dist"],
				overrides: [{ files: ["*.md"], options: { printWidth: 60 } }],
				printWidth: 90,
			}),
		});

		const configs = await isentinel({ roblox: false, type: "package" });
		const { rules } = configs.find((config) => config.name === "isentinel/oxfmt/typescript")!;
		const options = ruleOptions(rules, "oxfmt/oxfmt");

		expect(options).toMatchObject({ printWidth: 90 });
		expect(options).not.toHaveProperty("ignorePatterns");
		expect(options).not.toHaveProperty("overrides");
	});

	it("should warn for an override whose brace set reaches JS/TS files", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const state: Record<symbol, unknown> = globalThis;
		delete state[Symbol.for("@isentinel/eslint-config/oxfmt-override-warned")];
		useProject(onTestFinished, {
			"oxfmt.config.ts": oxfmtConfigModule(
				'{ overrides: [{ files: ["src/**/*.{json,mts}"], options: { tabWidth: 2 } }] }',
			),
		});
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

		await isentinel({ roblox: false, type: "package" });

		expect(warn).toHaveBeenCalledOnce();
	});
});

describe(".prettierrc overrides", () => {
	const prettierrc = JSON.stringify({
		overrides: [
			{ files: "*.md", options: { printWidth: 60 } },
			{ files: ["sub/**"], options: { jsdocPrintWidth: 10, semi: false } },
		],
	});

	it("should append them last, with array files and anchored globs", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		useProject(onTestFinished, { ".prettierrc": prettierrc });

		const { overrides } = isentinelOxfmt({
			overrides: [{ files: ["*.ts"], options: { semi: false } }],
		});

		expect(overrides!.slice(-3)).toStrictEqual([
			{ files: ["./*.ts"], options: { semi: false } },
			{ files: ["./*.md"], options: { printWidth: 60 } },
			{ files: ["sub/**"], options: { semi: false } },
		]);
	});

	it("should not crash ESLint mode on a string files", async ({ expect, onTestFinished }) => {
		expect.assertions(1);

		useProject(onTestFinished, { ".prettierrc": prettierrc });

		const configs = await isentinel({ roblox: false, type: "package" });
		const eslint = new ESLint({ overrideConfig: [...configs], overrideConfigFile: true });

		await expect(
			eslint.lintText(`const a = 1;${String.fromCharCode(10)}`, { filePath: "a.ts" }),
		).resolves.toBeDefined();
	});
});

describe(".editorconfig sections", () => {
	const editorconfig = [
		"root = true",
		"[*]",
		"indent_style = tab",
		"[*.json]",
		"max_line_length = 40",
		"[*.md]",
		"max_line_length = 60",
		"tab_width = 3",
	].join(String.fromCharCode(10));

	it("should become overrides after the preset's, without keys set in the root", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		useProject(onTestFinished, { ".editorconfig": editorconfig });

		const { overrides } = isentinelOxfmt({ tabWidth: 4 });

		expect(overrides!.slice(-2)).toStrictEqual([
			{ files: ["**/*.json"], options: { printWidth: 40 } },
			{ files: ["**/*.md"], options: { printWidth: 60 } },
		]);
	});

	it("should reach the rule as overrides, which outrank its inline options", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		useProject(onTestFinished, { ".editorconfig": editorconfig });
		const sections = [
			{ files: ["**/*.json"], options: { printWidth: 40 } },
			{ files: ["**/*.md"], options: { printWidth: 60, tabWidth: 3 } },
		];

		const configs = await isentinel({ name: "test/oxfmt", roblox: false, type: "package" });
		const eslintRules = configs.find(
			(config) => config.name === "isentinel/oxfmt/markdown",
		)!.rules;
		const oxlintConfig = await oxlint({ name: "test/oxfmt", roblox: false, type: "package" });
		const oxlintRules = oxlintConfig.overrides!.find(
			(override) => override.rules!["oxfmt/oxfmt"] !== undefined,
		)!.rules;

		expect(ruleOptions(eslintRules, "oxfmt/oxfmt")).toMatchObject({ overrides: sections });
		expect(ruleOptions(oxlintRules, "oxfmt/oxfmt")).toMatchObject({ overrides: sections });
	});

	it.for([
		{
			expected: '{\n    "first": 1,\n    "second": 2\n}\n',
			file: "data.json",
			rule: "jsonc/indent",
			sections: [
				"[*.json]",
				"indent_style = space",
				"indent_size = 2",
				"[*]",
				"indent_style = space",
				"indent_size = 4",
			],
			source: '{\n"first":1,"second":2\n}\n',
			title: "a later wildcard section win over an earlier JSON section",
		},
		{
			expected: '{\n  "first": 1,\n  "second": 2\n}\n',
			file: "data.json",
			rule: "jsonc/indent",
			sections: ["[{data.json,other.json}]", "indent_style = space", "indent_size = 2"],
			source: '{\n"first":1,"second":2\n}\n',
			title: "JSON layout rules yield to brace alternatives with full filenames",
		},
		{
			expected: "export const message = 'hello';\n",
			file: "message.js",
			rule: "style/quotes",
			sections: ["[*.js]", "quote_type = single"],
			source: 'export const message = "hello";\n',
			title: "the JavaScript quote rule yield to a file-specific quote style",
		},
	])(
		"should let $title",
		async ({ expected, file, rule, sections, source }, { expect, onTestFinished }) => {
			expect.assertions(1);

			const directory = useProject(onTestFinished, {
				".editorconfig": ["root = true", ...sections].join("\n"),
			});
			const configs = await isentinel({ roblox: false, type: "package" });
			const eslint = new ESLint({
				cwd: directory,
				fix: true,
				overrideConfig: [...configs],
				overrideConfigFile: true,
			});
			const results = await Promise.all(
				[file, `sub/${file}`].map(async (filePath) => {
					const [result] = await eslint.lintText(source, { filePath });
					const config: unknown = await eslint.calculateConfigForFile(filePath);
					return {
						messages: result!.messages,
						output: result!.output,
						severity: severityOf(ruleEntry(config, "rules"), rule),
					};
				}),
			);
			const expectedResult = { messages: [], output: expected, severity: 0 };

			expect(results).toStrictEqual([expectedResult, expectedResult]);
		},
	);

	it("should scope Oxlint's quote disable to the files covered by the formatter override", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		useProject(onTestFinished, {
			".editorconfig": "root = true\n[*.js]\nquote_type = single\n",
		});
		const config = await oxlint({ name: "test/oxfmt-quotes", roblox: false, type: "package" });

		expect(effectiveOxlintRules(config, "sub/message.js").get("style/quotes")).toBe("off");
		expect(effectiveOxlintRules(config, "sub/message.ts").get("style/quotes")).toBe("enabled");
	});

	it("should be named as the source of a JS/TS width warning in standalone mode", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		useProject(onTestFinished, {
			".editorconfig": ["root = true", "[sub/**]", "tab_width = 2"].join(
				String.fromCharCode(10),
			),
			"oxfmt.config.ts": oxfmtConfigModule("{}"),
		});
		const state: Record<symbol, unknown> = globalThis;
		const key = Symbol.for("@isentinel/eslint-config/oxfmt-override-warned");
		delete state[key];
		onTestFinished(() => {
			delete state[key];
		});
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

		await isentinel({ formatter: "standalone", roblox: false, type: "package" });

		expect(
			warn.mock.calls
				.map(([message]) => String(message))
				.filter((message) => message.includes("printWidth or tabWidth")),
		).toStrictEqual([expect.stringContaining("] .editorconfig has an override")]);
	});
});

describe("markdown code blocks", () => {
	const newline = String.fromCharCode(10);
	// Prose over 80 columns, a TypeScript line between 80 and 100 columns, and
	// a YAML block out of shape.
	const markdown = [
		"Some prose text that is long enough to need wrapping at eighty columns when it is formatted.",
		"",
		"```ts",
		"function a(): void {",
		"	if (b) {",
		"		d((attemptNumber: number) => Math.min(1000 * 2 ** attemptNumber, 30000), eeeeeee);",
		"	}",
		"}",
		"```",
		"",
		"```yaml",
		"a:",
		"        b: 1",
		"```",
		"",
	].join(newline);

	async function fix(formatter: "eslint" | "standalone", directory: string): Promise<string> {
		const configs = await isentinel({ formatter, roblox: false, type: "package" });
		const eslint = new ESLint({
			cwd: directory,
			fix: true,
			overrideConfig: [...configs],
			overrideConfigFile: true,
		});
		const [result] = await eslint.lintText(markdown, { filePath: "docs/a.md" });
		return result!.output ?? markdown;
	}

	it.for(["eslint", "standalone"] as const)(
		"should format each code block with the options of its language (%s)",
		async (formatter, { expect, onTestFinished }) => {
			expect.assertions(2);

			const directory = useProject(onTestFinished, {});
			const output = await fix(formatter, directory);

			// The TypeScript line fits the root printWidth, so it stays whole.
			expect(output).toContain(
				"		d((attemptNumber: number) => Math.min(1000 * 2 ** attemptNumber, 30000), eeeeeee);",
			);
			expect(output).toContain(["```yaml", "a:", "  b: 1", "```"].join(newline));
		},
	);

	it("should format the prose at the Markdown width in eslint mode", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = useProject(onTestFinished, {});
		const output = await fix("eslint", directory);

		expect(output.split(newline).slice(0, 2)).toStrictEqual([
			"Some prose text that is long enough to need wrapping at eighty columns when it",
			"is formatted.",
		]);
	});

	it.for(["eslint", "standalone"] as const)(
		"should keep path overrides out of code blocks (%s)",
		async (formatter, { expect, onTestFinished }) => {
			expect.assertions(1);

			const directory = useProject(onTestFinished, {
				".oxfmtrc.json": JSON.stringify({
					overrides: [{ files: ["sub/**/*.ts"], options: { semi: false } }],
				}),
			});
			const configs = await isentinel({ formatter, roblox: false, type: "package" });
			const eslint = new ESLint({
				cwd: directory,
				fix: true,
				overrideConfig: [...configs],
				overrideConfigFile: true,
			});
			const [block] = await eslint.lintText(
				["```ts", "const a = 1", "```", ""].join(newline),
				{ filePath: "sub/a.md" },
			);

			// A TypeScript file in `sub/` would lose its semicolon.
			expect(block!.output).toContain("const a = 1;");
		},
	);

	it("should keep the config's ignore patterns for code blocks", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = useProject(onTestFinished, {
			".oxfmtrc.json": JSON.stringify({ ignorePatterns: ["old/**"] }),
		});
		const configs = await isentinel({ roblox: false, type: "package" });
		const eslint = new ESLint({
			cwd: directory,
			fix: true,
			overrideConfig: [...configs],
			overrideConfigFile: true,
		});
		const [result] = await eslint.lintText(
			["```ts", "const   a = 1", "```", ""].join(newline),
			{
				filePath: "old/a.md",
			},
		);

		expect(result!.output).toBeUndefined();
	});

	it("should leave code blocks alone when Markdown is not formatted", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		useProject(onTestFinished, {});
		const rules = await effectiveRules("docs/a.md/0.ts", { formatters: false });

		expect(severityOf(rules, "oxfmt/oxfmt")).toBe(0);
	});

	it("should give code blocks the lint rule options of a source file", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		useProject(onTestFinished, {});

		const [source, block] = await Promise.all([
			effectiveRules("src/a.ts"),
			effectiveRules("docs/a.md/0.ts"),
		]);

		expect(ruleEntry(block, "flawless/arrow-return-style")).toStrictEqual(
			ruleEntry(source, "flawless/arrow-return-style"),
		);
		expect(ruleEntry(block, "comment-length/limit-single-line-comments")).toStrictEqual(
			ruleEntry(source, "comment-length/limit-single-line-comments"),
		);
	});
});

describe("oxfmt style", () => {
	it("should give oxfmt's indent and quotes to the JS/TS rules only", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		useProject(onTestFinished, {});

		const configs = await isentinel({
			formatters: { prettierOptions: { singleQuote: true, useTabs: false }, toml: false },
			roblox: false,
			type: "package",
		});
		const toml = configs.find((config) => config.name === "isentinel/toml/rules");
		const style = configs.find((config) => config.name === "isentinel/stylistic");

		expect(ruleEntry(toml!.rules, "toml/indent")).toStrictEqual(["error", 2]);
		expect(ruleEntry(style!.rules, "style/quotes")).toContain("single");
	});

	it("should format TOML with two spaces and drop the TOML layout rules", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(4);

		useProject(onTestFinished, {});

		const configs = await isentinel({ roblox: false, type: "package" });
		const toml = configs.find((config) => config.name === "isentinel/toml/rules");
		const format = configs.find((config) => config.name === "isentinel/oxfmt/toml");

		expect(ruleEntry(toml!.rules, "toml/indent")).toBeUndefined();
		expect(ruleEntry(toml!.rules, "toml/array-element-newline")).toBeUndefined();
		expect(ruleEntry(toml!.rules, "style/no-multiple-empty-lines")).toBeDefined();
		expect(ruleOptions(format!.rules, "oxfmt/oxfmt")).toMatchObject({
			tabWidth: 2,
			useTabs: false,
		});
	});

	it("should not format TOML when the TOML config is off", async ({ expect, onTestFinished }) => {
		expect.assertions(1);

		useProject(onTestFinished, {});

		const configs = await isentinel({ roblox: false, toml: false, type: "package" });

		expect(configs.some((config) => config.name === "isentinel/oxfmt/toml")).toBe(false);
	});

	it("should turn off the JSON layout rules where an override changes the layout", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		useProject(onTestFinished, {
			".editorconfig": ["root = true", "[*.json]", "indent_style = space"].join(
				String.fromCharCode(10),
			),
		});

		expect(ruleEntry(await effectiveRules("data.json"), "jsonc/indent")).toContain(0);
		expect(ruleEntry(await effectiveRules("data.jsonc"), "jsonc/indent")).toContain("tab");
	});
});

describe("formatter: standalone", () => {
	function useWarnings(onTestFinished: TestContext["onTestFinished"]): () => Array<string> {
		const state: Record<symbol, unknown> = globalThis;
		const key = Symbol.for("@isentinel/eslint-config/standalone-options-warned");
		delete state[key];
		onTestFinished(() => {
			delete state[key];
		});
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		return () => {
			return warn.mock.calls
				.map(([message]) => String(message))
				.filter((message) => message.includes('With formatter: "standalone"'));
		};
	}

	const unseenOptions = {
		componentExts: ["vue"],
		formatters: { prettierOptions: { printWidth: 60 } },
		gitignore: false,
		ignores: ["dist/**"],
		roblox: false,
		stylistic: false,
		type: "package" as const,
	};

	it("should warn once about options oxfmt does not see", async ({ expect, onTestFinished }) => {
		expect.assertions(2);

		useProject(onTestFinished, {});
		const warnings = useWarnings(onTestFinished);

		await isentinel({ ...unseenOptions, formatter: "standalone" });
		await isentinel({ ...unseenOptions, formatter: "standalone" });

		expect(warnings()).toHaveLength(1);
		expect(warnings()[0]).toContain("formatters, componentExts, ignores, gitignore.");
	});

	it("should keep those options out of the widths", async ({ expect, onTestFinished }) => {
		expect.assertions(1);

		useProject(onTestFinished, {});
		useWarnings(onTestFinished);

		const configs = await isentinel({
			formatter: "standalone",
			formatters: { prettierOptions: { printWidth: 60 } },
			roblox: false,
			type: "package",
		});
		const { rules } = configs.find((config) => config.name === "isentinel/flawless/rules")!;

		expect(ruleOptions(rules, "flawless/arrow-return-style")).toMatchObject({
			useOxfmt: { printWidth: 100 },
		});
	});

	it.for([
		["eslint mode", { ...unseenOptions, formatter: "eslint" }],
		["default options", { formatter: "standalone", roblox: false, type: "package" }],
		["stylistic: false", { formatter: "standalone", stylistic: false, type: "package" }],
	] as const)("should not warn for %s", async ([, options], { expect, onTestFinished }) => {
		expect.assertions(1);

		useProject(onTestFinished, {});
		const warnings = useWarnings(onTestFinished);

		await isentinel(options);

		expect(warnings()).toStrictEqual([]);
	});

	it("should not warn in a child isentinel-lint quiets", async ({ expect, onTestFinished }) => {
		expect.assertions(1);

		useProject(onTestFinished, {});
		const warnings = useWarnings(onTestFinished);
		vi.stubEnv("ISENTINEL_QUIET_CONFIG_WARNINGS", "1");
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});

		await isentinel({ ...unseenOptions, formatter: "standalone" });

		expect(warnings()).toStrictEqual([]);
	});

	it("should give the comment rules the oxfmt tabWidth", async ({ expect, onTestFinished }) => {
		expect.assertions(1);

		useProject(onTestFinished, { ".oxfmtrc.json": JSON.stringify({ tabWidth: 2 }) });

		const configs = await isentinel({ roblox: false, type: "package" });
		const { rules } = configs.find(
			(config) => config.name === "isentinel/eslint/comments/src",
		)!;

		expect(ruleOptions(rules, "comment-length/limit-single-line-comments")).toMatchObject({
			tabSize: 2,
		});
	});

	it("should read the oxfmt config widths with formatters: false", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		useProject(onTestFinished, { ".oxfmtrc.json": JSON.stringify({ printWidth: 90 }) });

		const configs = await isentinel({
			formatter: "standalone",
			formatters: false,
			roblox: false,
			type: "package",
		});
		const { rules } = configs.find((config) => config.name === "isentinel/flawless/rules")!;

		expect(ruleOptions(rules, "flawless/arrow-return-style")).toMatchObject({
			useOxfmt: { printWidth: 90 },
		});
	});

	it("should keep Stylua in ESLint", async ({ expect }) => {
		expect.assertions(1);

		const configs = await isentinel({ formatter: "standalone", type: "game" });

		expect(
			configs.some((config) => ruleEntry(config.rules, "format-lua/stylua") === "error"),
		).toBe(true);
	});

	it("should enable oxfmt/oxfmt in ESLint for Markdown code blocks only, and keep the conflict disables", async ({
		expect,
	}) => {
		expect.assertions(2);

		const configs = await isentinel({
			formatter: "standalone",
			roblox: false,
			type: "package",
		});

		expect(
			formattedGlobs(configs).filter((glob) => !glob.startsWith("**/*.md/")),
		).toStrictEqual([]);
		expect(
			configs.find((config) => config.name === "isentinel/oxfmt/typescript")!.rules![
				"style/indent"
			],
		).toBe("off");
	});

	it("should turn the formatter-conflict rules off in Markdown code blocks", async ({
		expect,
	}) => {
		expect.assertions(2);

		const rules = await effectiveRules("docs/guide.md/0_0.ts");

		expect(severityOf(rules, "style/indent")).toBe(0);
		expect(severityOf(rules, "arrow-body-style")).toBe(0);
	});

	it("should enable oxfmt/oxfmt nowhere in oxlint", async ({ expect }) => {
		expect.assertions(1);

		const config = await oxlint({
			name: "test/oxfmt",
			formatter: "standalone",
			roblox: false,
			type: "package",
		});

		expect(config.overrides!.some((override) => enablesOxfmt(override.rules))).toBe(false);
	});
});
