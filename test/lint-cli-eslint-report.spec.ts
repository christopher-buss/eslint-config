import type { Buffer } from "node:buffer";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { TestContext } from "vitest";
import { describe, it } from "vitest";

import { isRecord } from "../src/guards.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = path.join(REPO_ROOT, "src", "lint-cli", "index.ts");

/**
 * A config that splits like the preset does: the fast pass (`off`) runs
 * `prefer-const`, the type-aware pass (`only`) runs `no-var`, and the full
 * config runs both.
 */
const SPLIT_CONFIG = `
const mode = process.env.ESLINT_TYPE_AWARE;
const rules = {};
if (mode !== "only") rules["prefer-const"] = "warn";
if (mode !== "off") rules["no-var"] = "warn";
export default [{ files: ["**/*.ts"], rules }];
`;

/** One warning for each pass, on the same file. */
const SOURCE = "var first = 1;\nlet second = 2;\nexport default first + second;\n";

/** What a run of the CLI printed and returned. */
interface CliRun {
	code: null | number;
	stderr: string;
	stdout: string;
}

function gitFreeEnvironment(): NodeJS.ProcessEnv {
	const environment: NodeJS.ProcessEnv = { ...process.env };
	for (const key of ["CI", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) {
		delete environment[key];
	}

	return environment;
}

/**
 * A git repository with {@link SPLIT_CONFIG} and one `a.ts`, linted by the
 * repository's own ESLint.
 *
 * @param onTestFinished - Registers the cleanup.
 * @param config - The `eslint.config.mjs` source.
 * @returns The fixture root.
 */
function fixture(onTestFinished: TestContext["onTestFinished"], config = SPLIT_CONFIG): string {
	const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-report-")));
	onTestFinished(() => {
		fs.rmSync(directory, { force: true, recursive: true });
	});

	execFileSync("git", ["init", "-q", "."], { cwd: directory, env: gitFreeEnvironment() });
	fs.writeFileSync(path.join(directory, "eslint.config.mjs"), config);
	fs.writeFileSync(path.join(directory, "tsconfig.json"), JSON.stringify({ include: ["*.ts"] }));
	fs.writeFileSync(path.join(directory, "a.ts"), SOURCE);
	return directory;
}

async function runCli(directory: string, argv: Array<string>): Promise<CliRun> {
	const child = spawn(
		process.execPath,
		[CLI_ENTRY, "--eslint", "--no-agents", "--no-cache", ...argv],
		{ cwd: directory, env: gitFreeEnvironment(), stdio: ["ignore", "pipe", "pipe"] },
	);
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (chunk: Buffer) => {
		stdout += chunk.toString("utf8");
	});
	child.stderr.on("data", (chunk: Buffer) => {
		stderr += chunk.toString("utf8");
	});

	return new Promise((resolve) => {
		child.on("close", (code) => {
			resolve({ code, stderr, stdout });
		});
	});
}

/**
 * The report in a run's stdout, without the exit lines of its children.
 *
 * @param stdout - What the run printed.
 * @returns The report's lines.
 */
function reportOf(stdout: string): string {
	return stdout
		.split("\n")
		.filter((line) => !/^\[\w+\] /.test(line))
		.join("\n");
}

/**
 * The rule ids of each file in a JSON report.
 *
 * @param report - ESLint's `json` formatter output.
 * @returns The file names and their rule ids, in report order.
 */
function rulesByFile(report: string): Array<[string, Array<unknown>]> {
	const parsed: unknown = JSON.parse(report);
	const results: Array<unknown> = Array.isArray(parsed) ? parsed : [];
	return results.filter(isRecord).map((result) => {
		const messages: Array<unknown> = Array.isArray(result["messages"])
			? result["messages"]
			: [];
		return [
			path.basename(String(result["filePath"])),
			messages.filter(isRecord).map((message) => message["ruleId"]),
		];
	});
}

describe("the run's ESLint report", () => {
	it("should hold the fast and typed messages for one file once, in one report", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = fixture(onTestFinished);
		const { code, stderr, stdout } = await runCli(directory, []);

		expect(code).toBe(0);
		// Both passes ran...
		expect(stderr).toMatch(/\[fast\] spawned eslint[\s\S]*\[typed\] spawned eslint/);
		// ...and the stylish report names the file once, with both warnings.
		expect(stdout.split("\n").filter((line) => line.endsWith("a.ts"))).toHaveLength(1);
	}, 60_000);

	it("should format with --format json, into --output-file", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = fixture(onTestFinished);
		const { code } = await runCli(directory, [
			"--eslint-args",
			"--format json --output-file out/report.json",
		]);

		expect(code).toBe(0);
		expect(
			rulesByFile(fs.readFileSync(path.join(directory, "out", "report.json"), "utf8")),
		).toStrictEqual([
			["a.ts", ["no-var", "prefer-const"]],
			["eslint.config.mjs", []],
		]);
	}, 60_000);

	it("should count --max-warnings over the warnings of both passes", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		// Each pass reports one warning, so only the run's total exceeds one.
		const directory = fixture(onTestFinished);
		const { code, stderr } = await runCli(directory, ["--eslint-args", "--max-warnings 1"]);

		expect(code).toBe(1);
		expect(stderr).toContain("ESLint found too many warnings (maximum: 1).");
	}, 60_000);

	it("should drop the warnings under --quiet", async ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const directory = fixture(onTestFinished);
		const { code, stdout } = await runCli(directory, ["--eslint-args", "--quiet"]);

		expect(code).toBe(0);
		expect(stdout).not.toContain("a.ts");
	}, 60_000);

	it("should hide but count the warnings under --quiet --max-warnings, as ESLint does", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = fixture(onTestFinished);
		const { code, stderr, stdout } = await runCli(directory, [
			"--eslint-args",
			"--quiet --max-warnings 0",
		]);

		expect(code).toBe(1);
		expect(stderr).toContain("ESLint found too many warnings (maximum: 0).");
		expect(stdout).not.toContain("a.ts");
	}, 60_000);

	it("should apply only error fixes under --quiet --fix --max-warnings", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = fixture(
			onTestFinished,
			'export default [{ files: ["**/*.ts"], rules: { "no-var": "warn", "prefer-const": "error" } }];\n',
		);
		const { code } = await runCli(directory, [
			"--fix",
			"--eslint-args",
			"--quiet --max-warnings 5",
		]);

		expect(code).toBe(0);
		expect(fs.readFileSync(path.join(directory, "a.ts"), "utf8")).toBe(
			"var first = 1;\nconst second = 2;\nexport default first + second;\n",
		);
	}, 60_000);

	it("should not apply an unused-directive warning's fix under --quiet --fix", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = fixture(
			onTestFinished,
			'export default [{ files: ["**/*.ts"], linterOptions: { reportUnusedDisableDirectives: "warn" }, rules: { "no-debugger": "error" } }];\n',
		);
		const source = "// eslint-disable-next-line no-debugger\nexport default 1;\n";
		fs.writeFileSync(path.join(directory, "a.ts"), source);
		const { code } = await runCli(directory, ["--fix", "--eslint-args", "--quiet"]);

		expect(code).toBe(0);
		expect(fs.readFileSync(path.join(directory, "a.ts"), "utf8")).toBe(source);
	}, 60_000);

	it("should run only the error rules under --quiet --fix, so a warning is not fixed", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = fixture(onTestFinished);
		const { code } = await runCli(directory, ["--fix", "--eslint-args", "--quiet"]);

		expect(code).toBe(0);
		expect(fs.readFileSync(path.join(directory, "a.ts"), "utf8")).toBe(SOURCE);
	}, 60_000);

	it("should leave no file without errors in a --quiet JSON report", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = fixture(onTestFinished);
		const { code, stdout } = await runCli(directory, [
			"--eslint-args",
			"--quiet --format json",
		]);

		expect(code).toBe(0);
		expect(rulesByFile(reportOf(stdout))).toStrictEqual([]);
	}, 60_000);

	it("should print only the fix step's report under --fix", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = fixture(onTestFinished);
		const { code, stdout } = await runCli(directory, [
			"--fix",
			"--eslint-args",
			"--format json",
		]);

		expect(code).toBe(0);
		// The checks reported both warnings; one JSON report, fixed clean, is
		// the fix step's alone.
		expect(rulesByFile(reportOf(stdout))).toStrictEqual([
			["a.ts", []],
			["eslint.config.mjs", []],
		]);
	}, 60_000);

	it("should hand the formatter the workers' rule metadata", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = fixture(onTestFinished);
		const { code, stdout } = await runCli(directory, [
			"--eslint-args",
			"--format json-with-metadata",
		]);

		expect(code).toBe(0);
		expect(JSON.parse(reportOf(stdout))).toMatchObject({
			metadata: { rulesMeta: { "no-var": { fixable: "code", type: "suggestion" } } },
		});
	}, 60_000);

	it("should hand a --format formatter each result's source and output, as ESLint does", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		// `prefer-const` is an error the fix child fixes; `no-console` one it
		// cannot, so both runs report the file.
		const directory = fixture(
			onTestFinished,
			'export default [{ files: ["**/*.ts"], rules: { "no-console": "error", "prefer-const": "error" } }];\n',
		);
		fs.writeFileSync(path.join(directory, "a.ts"), "let a = 1;\nconsole.log(a);\n");
		fs.writeFileSync(
			path.join(directory, "formatter.cjs"),
			"module.exports = (results) => JSON.stringify(results.map(({ output, source }) => ({ output, source })));\n",
		);
		const format = ["--eslint-args", "--format ./formatter.cjs"];
		const check = await runCli(directory, format);
		const fix = await runCli(directory, ["--fix", ...format]);

		// ESLint sets `source` on a file with problems it did not fix, and
		// `output` on a file it fixed.
		expect(JSON.parse(reportOf(check.stdout))).toContainEqual({
			source: "let a = 1;\nconsole.log(a);\n",
		});
		expect(JSON.parse(reportOf(fix.stdout))).toContainEqual({
			output: "const a = 1;\nconsole.log(a);\n",
		});
		expect(fix.code).toBe(1);
	}, 60_000);

	it("should exit 2 with ESLint's message when the config is broken", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = fixture(onTestFinished, 'throw new Error("broken config");\n');
		const { code, stderr } = await runCli(directory, ["--type-aware=full"]);

		expect(code).toBe(2);
		expect(stderr).toContain("Oops! Something went wrong! :(");
		expect(stderr).toContain("broken config");
	}, 60_000);

	it("should exit 2 with ESLint's message under --fix when one check pass failed", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		// The fast pass reports a fixable warning, the typed pass throws, and the
		// full config the fix step uses loads cleanly.
		const directory = fixture(
			onTestFinished,
			`${SPLIT_CONFIG}if (process.env.ESLINT_TYPE_AWARE === "only") throw new Error("typed broke");\n`,
		);
		const { code, stderr } = await runCli(directory, ["--fix"]);

		expect(code).toBe(2);
		expect(stderr).toContain("Oops! Something went wrong! :(");
		expect(stderr).toContain("typed broke");
	}, 60_000);

	it("should print a --quiet --max-warnings command that exits as the run does", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = fixture(onTestFinished);
		const argv = ["--type-aware=full", "--eslint-args", "--quiet --max-warnings 0"];
		const run = await runCli(directory, argv);
		const printed = await runCli(directory, ["--print", ...argv]);
		const words = printed.stdout.trim().split(" ");
		const eslintArgv = words.slice(words.indexOf("eslint") + 1);
		const eslintBin = path.join(REPO_ROOT, "node_modules", "eslint", "bin", "eslint.js");
		const printedCode = spawnSync(process.execPath, [eslintBin, ...eslintArgv], {
			cwd: directory,
			env: gitFreeEnvironment(),
			stdio: "ignore",
		}).status;

		expect(eslintArgv).toContain("--quiet");
		expect(run.code).toBe(1);
		expect(printedCode).toBe(run.code);
	}, 60_000);

	it("should print the typed arguments back as ESLint flags", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = fixture(onTestFinished);
		const { stdout } = await runCli(directory, [
			"--print",
			"--type-aware=off",
			"--eslint-args",
			"--max-warnings 0 --flag unstable_a --no-inline-config",
		]);

		expect(stdout.trim()).toBe(
			"ESLINT_TYPE_AWARE=off ISENTINEL_WRITE_HYBRID_STATUS=1 eslint --no-warn-ignored " +
				"--concurrency off --report-unused-disable-directives-severity warn --flag unstable_a --no-inline-config --max-warnings 0 .",
		);
	}, 60_000);
});
