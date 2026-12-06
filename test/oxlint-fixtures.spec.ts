import { ESLint } from "eslint";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, it } from "vitest";

import { isentinel } from "../src/index.ts";
import { isentinel as oxlintIsentinel } from "../src/oxlint/index.ts";
import {
	OXLINT_FIXTURES_TEMP,
	runOxlint,
	runOxlintFix,
	OXLINT_TIMEOUT as timeout,
} from "./oxlint-run.ts";

const PROJECT_ROOT = path.resolve(import.meta.dirname, "..");
const FIXTURES_INPUT = path.resolve(PROJECT_ROOT, "fixtures", "input");

describe("oxlint standalone fixtures", () => {
	it(
		"should check top-level default export names in both engines",
		async ({ expect, onTestFinished }) => {
			expect.assertions(2);

			await fs.mkdir(OXLINT_FIXTURES_TEMP, { recursive: true });
			const directory = await fs.mkdtemp(path.join(OXLINT_FIXTURES_TEMP, "filename-"));
			onTestFinished(async () => {
				await fs.rm(directory, { force: true, recursive: true });
			});

			await fs.mkdir(path.join(directory, "src"));
			const fixtures = {
				"foo.ts": "export default class Bar {}\n",
				"src/ambient.d.ts":
					'declare module "*.luau" { const content: string; export default content; }\n',
				"src/declared.d.ts": "export default class Bar {}\n",
				"src/foo.ts": "export default class Bar {}\n",
			};
			await Promise.all(
				Object.entries(fixtures).map(async ([file, code]) => {
					return fs.writeFile(path.join(directory, file), code);
				}),
			);

			const options = {
				name: "test/filename-match-default-export",
				formatters: false,
				gitignore: false,
				isInEditor: false,
				spellCheck: false,
			} as const;
			const oxlint = await oxlintIsentinel({ ...options, options: { typeAware: false } });
			await fs.writeFile(path.join(directory, ".oxlintrc.json"), JSON.stringify(oxlint));
			const oxlintDiagnostics = runOxlint(directory, true).filter((message) => {
				return message.endsWith(" flawless(filename-match-default-export)");
			});

			const eslintConfigs = await isentinel({ ...options, typescript: { typeAware: false } });
			const eslint = new ESLint({
				cwd: directory,
				overrideConfig: [...eslintConfigs],
				overrideConfigFile: true,
			});
			const eslintResults = await eslint.lintFiles(Object.keys(fixtures));
			const eslintFiles = eslintResults
				.filter((result) => {
					return result.messages.some(
						(message) => message.ruleId === "flawless/filename-match-default-export",
					);
				})
				.map((result) => path.relative(directory, result.filePath).replaceAll("\\", "/"))
				.sort();

			expect(oxlintDiagnostics).toStrictEqual([
				"src/declared.d.ts:1 flawless(filename-match-default-export)",
				"src/foo.ts:1 flawless(filename-match-default-export)",
			]);
			expect(eslintFiles).toStrictEqual(["src/declared.d.ts", "src/foo.ts"]);
		},
		timeout,
	);

	it(
		"should produce the expected diagnostics",
		async ({ expect }) => {
			expect.assertions(1);

			const temporaryDirectory = path.resolve(OXLINT_FIXTURES_TEMP, "oxlint-standalone");
			await fs.cp(FIXTURES_INPUT, temporaryDirectory, { recursive: true });

			const config = await oxlintIsentinel({
				name: "test/oxlint-fixtures",
				gitignore: false,
				isInEditor: false,
				spellCheck: false,
			});

			const configPath = path.join(temporaryDirectory, ".oxlintrc.json");
			await fs.writeFile(configPath, JSON.stringify(config, undefined, "\t"));

			const diagnostics = runOxlint(temporaryDirectory);

			await fs.rm(temporaryDirectory, { force: true, recursive: true });

			expect(diagnostics).toMatchSnapshot();
		},
		timeout,
	);

	it(
		"should run the cspell jsPlugin end-to-end",
		async ({ expect }) => {
			expect.assertions(1);

			const temporaryDirectory = path.resolve(OXLINT_FIXTURES_TEMP, "oxlint-spellcheck");
			await fs.mkdir(temporaryDirectory, { recursive: true });
			await fs.writeFile(
				path.join(temporaryDirectory, "input.ts"),
				// eslint-disable-next-line @cspell/spellchecker -- deliberate misspellings
				'export const RECIEVE_MESAGE = "definately wrogn";\n',
			);

			const config = await oxlintIsentinel({
				name: "test/oxlint-spellcheck",
				gitignore: false,
				isInEditor: false,
			});

			const configPath = path.join(temporaryDirectory, ".oxlintrc.json");
			await fs.writeFile(configPath, JSON.stringify(config, undefined, "\t"));

			const diagnostics = runOxlint(temporaryDirectory);

			await fs.rm(temporaryDirectory, { force: true, recursive: true });

			expect(diagnostics.some((diagnostic) => diagnostic.includes("spellchecker"))).toBe(
				true,
			);
		},
		timeout,
	);

	it(
		"should fix unicorn/no-lonely-if through the JS implementation only",
		async ({ expect }) => {
			expect.assertions(3);

			const temporaryDirectory = path.resolve(
				OXLINT_FIXTURES_TEMP,
				"oxlint-unicorn-lonely-if",
			);
			await fs.mkdir(temporaryDirectory, { recursive: true });
			const inputPath = path.join(temporaryDirectory, "input.ts");
			await fs.writeFile(
				inputPath,
				[
					"declare const foo: boolean;",
					"declare const bar: boolean;",
					"declare function work(): void;",
					"if (foo) {",
					"\tif (bar) {",
					"\t\twork();",
					"\t}",
					"}",
					"",
				].join("\n"),
			);

			const config = await oxlintIsentinel({
				name: "test/oxlint-unicorn-lonely-if",
				formatters: false,
				gitignore: false,
				isInEditor: false,
				rules: { "no-lonely-if": "off" },
				spellCheck: false,
			});
			await fs.writeFile(
				path.join(temporaryDirectory, ".oxlintrc.json"),
				JSON.stringify(config, undefined, "\t"),
			);

			const before = runOxlint(temporaryDirectory).filter((diagnostic) => {
				return diagnostic.includes("no-lonely-if");
			});

			expect(before).toHaveLength(1);
			expect(before[0]).toContain("unicorn-js(no-lonely-if)");

			runOxlintFix(temporaryDirectory, "input.ts");

			const fixedInput = await fs.readFile(inputPath, "utf8");
			await fs.rm(temporaryDirectory, { force: true, recursive: true });

			expect(fixedInput).toContain("if (foo && bar)");
		},
		timeout,
	);
});
