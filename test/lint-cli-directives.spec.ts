import type { Buffer } from "node:buffer";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { TestContext } from "vitest";
import { describe, it } from "vitest";

import { isRecord } from "../src/guards.ts";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = path.join(REPO_ROOT, "src", "lint-cli", "index.ts");

/**
 * The directive fixture, written out per test rather than committed as a tree:
 * a committed directory with its own ESLint config is linted with that config
 * whenever a hook passes its files, and its directives are meant to be unused.
 */
const CONFIG = `// Splits like the preset: the fast pass (\`off\`) runs \`prefer-const\` and the
// Markdown rule, the type-aware pass (\`only\`) runs \`no-var\`, the full config
// runs all of them. Like the preset, the split passes report no unused
// directives of their own.
import markdown from "@eslint/markdown";

const mode = process.env.ESLINT_TYPE_AWARE;
const rules = {};
if (mode !== "only") {
	rules["prefer-const"] = "warn";
}

if (mode !== "off") {
	rules["no-var"] = "warn";
}

const configs = [
	{ linterOptions: { reportUnusedDisableDirectives: "warn" } },
	{ files: ["**/*.ts"], rules },
];

if (mode !== "only") {
	configs.push({
		files: ["**/*.md"],
		language: "markdown/commonmark",
		plugins: { markdown },
		rules: { "markdown/no-multiple-h1": "warn" },
	});
}

if (mode !== undefined) {
	configs.push({ linterOptions: { reportUnusedDisableDirectives: "off" } });
}

export default configs;
`;

const CASES = `// Case 1: used only by the fast pass.
// eslint-disable-next-line prefer-const -- case 1
let fastOnly = 1;

// Case 2: used only by the typed pass.
// eslint-disable-next-line no-var -- case 2
var typedOnly = 2;

/* eslint-disable prefer-const, no-var -- case 3: both used */
let both = 3;
var bothToo = 3;
/* eslint-enable prefer-const, no-var -- case 3 */

// Case 4: used by neither pass.
// eslint-disable-next-line prefer-const, no-var -- case 4
export const neither = 4;

// Case 5: fast rule used, typed rule unused.
// eslint-disable-next-line prefer-const, no-var -- case 5
let partial = 5;

export { both, bothToo, fastOnly, partial, typedOnly };
`;

const FIXTURE_FILES: Readonly<Record<string, string>> = {
	"cases.ts": CASES,
	"eslint.config.mjs": CONFIG,
	"other.ts": "export const other = 1;\n",
	"README.md": `# Directives

<!-- eslint-disable markdown/no-multiple-h1 -->

Nothing here needs the directive.
`,
	"tsconfig.json": '{ "include": ["*.ts"] }\n',
};

/**
 * The unused directives no pass uses, as the full config reports them: the
 * Markdown file's own, case 4's whole comment and case 5's typed rule.
 */
const MERGED = [
	"README.md:3 Unused eslint-disable directive (no problems were reported from 'markdown/no-multiple-h1').",
	"cases.ts:15 Unused eslint-disable directive (no problems were reported from 'prefer-const' or 'no-var').",
	"cases.ts:19 Unused eslint-disable directive (no problems were reported from 'no-var').",
];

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
 * Write the directive fixture's files.
 *
 * @param directory - Where to write them; created when missing.
 */
function writeFixture(directory: string): void {
	fs.mkdirSync(directory, { recursive: true });
	for (const [name, content] of Object.entries(FIXTURE_FILES)) {
		fs.writeFileSync(path.join(directory, name), content);
	}
}

/**
 * A git repository holding a copy of the directive fixture. It sits under this
 * repository's `node_modules`, so its config can import `@eslint/markdown`.
 *
 * @param onTestFinished - Registers the cleanup.
 * @returns The fixture root.
 */
function fixture(onTestFinished: TestContext["onTestFinished"]): string {
	const parent = path.join(REPO_ROOT, "node_modules", ".cache", "lint-cli-directives");
	fs.mkdirSync(parent, { recursive: true });
	const directory = fs.mkdtempSync(path.join(parent, "fixture-"));
	onTestFinished(() => {
		fs.rmSync(directory, { force: true, recursive: true });
	});

	writeFixture(directory);
	execFileSync("git", ["init", "-q", "."], { cwd: directory, env: gitFreeEnvironment() });
	return directory;
}

async function runCli(directory: string, argv: Array<string>): Promise<CliRun> {
	const child = spawn(process.execPath, [CLI_ENTRY, "--eslint", "--no-agents", ...argv], {
		cwd: directory,
		env: gitFreeEnvironment(),
		stdio: ["ignore", "pipe", "pipe"],
	});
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
 * The messages of a JSON report, one line each, without the exit lines of the
 * run's children.
 *
 * @param stdout - What a `--format json` run printed.
 * @returns `file:line message` for each message, in report order.
 */
function messagesOf(stdout: string): Array<string> {
	const report = stdout
		.split("\n")
		.filter((line) => !/^\[\w+\] /.test(line))
		.join("\n");
	const parsed: unknown = JSON.parse(report);
	const results: Array<unknown> = Array.isArray(parsed) ? parsed : [];
	return results.filter(isRecord).flatMap((result) => {
		const messages: Array<unknown> = Array.isArray(result["messages"])
			? result["messages"]
			: [];
		const name = path.basename(String(result["filePath"]));
		return messages.filter(isRecord).map((message) => {
			return `${name}:${String(message["line"])} ${String(message["message"])}`;
		});
	});
}

async function reportOf(directory: string, argv: Array<string> = []): Promise<CliRun> {
	return runCli(directory, [...argv, "--eslint-args", "--format json"]);
}

describe("unused directives in the two-pass run", () => {
	it("should report only the directives no pass uses, as the full config does", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(4);

		const directory = fixture(onTestFinished);
		const split = await reportOf(directory);
		const full = await reportOf(directory, ["--type-aware=full", "--no-cache"]);

		expect(split.code).toBe(0);
		expect(split.stderr).toMatch(/\[fast\] spawned eslint[\s\S]*\[typed\] spawned eslint/);
		expect(messagesOf(split.stdout)).toStrictEqual(MERGED);
		expect(messagesOf(full.stdout)).toStrictEqual(MERGED);
	}, 60_000);

	it("should give the same report from the caches, with both passes run or skipped", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(5);

		const directory = fixture(onTestFinished);
		await reportOf(directory);
		const skipped = await reportOf(directory);
		// A change elsewhere makes both passes run, on cache hits for the
		// cases.
		fs.writeFileSync(path.join(directory, "other.ts"), "export const other = 2;\n");
		const warm = await reportOf(directory);

		expect(skipped.stderr).toContain("skipping the fast ESLint pass");
		expect(skipped.stderr).toContain("skipping the type-aware ESLint pass");
		expect(messagesOf(skipped.stdout)).toStrictEqual(MERGED);
		expect(warm.stderr).toContain("[typed] spawned eslint");
		expect(messagesOf(warm.stdout)).toStrictEqual(MERGED);
	}, 60_000);

	it("should report no unused directive from one split pass alone", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(4);

		const directory = fixture(onTestFinished);
		const fast = await reportOf(directory, ["--type-aware=off"]);
		const typed = await reportOf(directory, ["--type-aware=only"]);

		expect(fast.code).toBe(0);
		expect(messagesOf(fast.stdout)).toStrictEqual([]);
		expect(typed.code).toBe(0);
		expect(messagesOf(typed.stdout)).toStrictEqual([]);
	}, 60_000);

	it("should keep the merged report when the typed pass skips after a --type-aware=only run", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = fixture(onTestFinished);
		await reportOf(directory, ["--type-aware=only"]);
		const skipped = await reportOf(directory);

		expect(skipped.stderr).toContain("skipping the type-aware ESLint pass");
		expect(messagesOf(skipped.stdout)).toStrictEqual(MERGED);
	}, 60_000);

	it("should keep the merged report when the fast pass skips after a --type-aware=off run", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = fixture(onTestFinished);
		await reportOf(directory, ["--type-aware=off"]);
		const skipped = await reportOf(directory);

		expect(skipped.stderr).toContain("skipping the fast ESLint pass");
		expect(skipped.stderr).toContain("[typed] spawned eslint");
		expect(messagesOf(skipped.stdout)).toStrictEqual(MERGED);
	}, 60_000);

	it("should report no unused directive when a lone split pass replays its cache", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = fixture(onTestFinished);
		await reportOf(directory, ["--type-aware=only"]);
		const replayed = await reportOf(directory, ["--type-aware=only"]);

		expect(replayed.stderr).toContain("skipping the type-aware ESLint pass");
		expect(messagesOf(replayed.stdout)).toStrictEqual([]);
	}, 60_000);

	/**
	 * Nest a second copy of the fixture under `nested`, which the root config
	 * ignores: ESLint lints a file under it with the nearest config,
	 * `nested/eslint.config.mjs`.
	 *
	 * @param directory - The fixture root.
	 */
	function nestFixture(directory: string): void {
		writeFixture(path.join(directory, "nested"));
		fs.writeFileSync(
			path.join(directory, "eslint.config.mjs"),
			`${CONFIG}
configs.unshift({ ignores: ["nested"] });
`,
		);
	}

	const nestedTargets = ["nested/cases.ts", "nested/README.md"];

	it("should drop the fast reports of a nested-config file the typed pass has no verdict on", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = fixture(onTestFinished);
		nestFixture(directory);
		// The typed cache holds `cases.ts` alone, so it has no verdict on the
		// nested file.
		await reportOf(directory, ["--type-aware=only", "cases.ts"]);
		const nested = await reportOf(directory, nestedTargets);

		expect(nested.stderr).toContain("skipping the type-aware ESLint pass");
		// Only the fast-only Markdown file keeps its report.
		expect(messagesOf(nested.stdout)).toStrictEqual([MERGED[0]]);
	}, 60_000);

	it("should settle a nested-config file on the skipped typed pass's cached verdict", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = fixture(onTestFinished);
		nestFixture(directory);
		await reportOf(directory, ["--type-aware=only", ...nestedTargets]);
		const nested = await reportOf(directory, nestedTargets);

		expect(nested.stderr).toContain("skipping the type-aware ESLint pass");
		expect(messagesOf(nested.stdout)).toStrictEqual(MERGED);
	}, 60_000);

	it("should fail --max-warnings 0 on a directive no pass uses, and only then", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = fixture(onTestFinished);
		const failing = await runCli(directory, ["--eslint-args", "--max-warnings 0"]);
		// Without cases 4 and 5 and the Markdown file, each directive is used
		// by one pass, and unused only in the other.
		const cases = fs.readFileSync(path.join(directory, "cases.ts"), "utf8").split("\n");
		fs.writeFileSync(
			path.join(directory, "cases.ts"),
			[...cases.slice(0, 13), "export { both, bothToo, fastOnly, typedOnly };", ""].join(
				"\n",
			),
		);
		fs.rmSync(path.join(directory, "README.md"));
		const passing = await runCli(directory, ["--eslint-args", "--max-warnings 0"]);

		expect(failing.code).toBe(1);
		expect(passing.code).toBe(0);
	}, 60_000);

	it("should --fix only the directives no pass uses, and leave the next run clean", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(5);

		const directory = fixture(onTestFinished);
		const fixed = await runCli(directory, ["--fix"]);
		const cases = fs.readFileSync(path.join(directory, "cases.ts"), "utf8");
		const next = await reportOf(directory);

		expect(fixed.code).toBe(0);
		// Cases 1 to 3 are used by one pass or both, and stay.
		expect(cases).toContain(CASES.split("\n").slice(0, 13).join("\n"));
		// Case 4 loses its whole comment, case 5 only its unused rule.
		expect(cases).not.toContain("case 4\n");
		expect(cases).toContain("// eslint-disable-next-line prefer-const -- case 5\nlet partial");
		expect(messagesOf(next.stdout)).toStrictEqual([]);
	}, 60_000);
});
