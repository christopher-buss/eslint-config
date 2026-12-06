import type { ESLint } from "eslint";
import path from "node:path";
import process from "node:process";
import { describe, it, vi } from "vitest";

import { NO_ESLINT_ARGS } from "../src/lint-cli/lib/cli/eslint-args.ts";
import { replayedOutcomes } from "../src/lint-cli/lib/exec/replay.ts";
import { FAST_PASS, TYPED_PASS } from "../src/lint-cli/lib/plan/passes.ts";
import type { PassPlan } from "../src/lint-cli/lib/plan/sizing.ts";
import { writeEslintReport } from "../src/lint-cli/lib/report/report.ts";

const CWD = process.cwd();

function result(severity: 1 | 2): ESLint.LintResult {
	return {
		errorCount: severity === 2 ? 1 : 0,
		fatalErrorCount: 0,
		filePath: path.join(CWD, "src", "a.ts"),
		fixableErrorCount: 0,
		fixableWarningCount: 0,
		messages: [{ column: 3, line: 2, message: "Cached", ruleId: "no-op", severity }],
		suppressedMessages: [],
		usedDeprecatedRules: [],
		warningCount: severity === 1 ? 1 : 0,
	};
}

function pass(replay: Array<ESLint.LintResult> | undefined, shouldRun = false): PassPlan {
	return {
		cacheFile: ".eslintcache-typed",
		concurrency: "off",
		descriptor: TYPED_PASS,
		dirtyCount: 0,
		heap: undefined,
		replay,
		shouldRun,
		skipReason: undefined,
		verdict: replay === undefined ? undefined : new Map(),
	};
}

/**
 * Run a callback with stdout and stderr captured.
 *
 * @template T - The callback's value.
 * @param run - The callback.
 * @returns Its value and the captured text.
 */
async function captured<T>(run: () => Promise<T> | T): Promise<{
	stderr: string;
	stdout: string;
	value: T;
}> {
	let stdout = "";
	let stderr = "";
	const out = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
		stdout += String(chunk);
		return true;
	});
	const error = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
		stderr += String(chunk);
		return true;
	});
	try {
		const value = await run();
		return { stderr, stdout, value };
	} finally {
		out.mockRestore();
		error.mockRestore();
	}
}

describe(replayedOutcomes, () => {
	it("should turn a skipped pass's cached results into one outcome", async ({ expect }) => {
		expect.assertions(2);

		const cached = [result(2)];
		const { stderr, value } = await captured(() => replayedOutcomes([pass(cached)]));

		expect(value).toStrictEqual([
			{ kind: "results", results: cached, rulesMeta: {}, verdict: new Map() },
		]);
		expect(stderr).toContain("typed pass: replayed the cached results of 1 file(s)");
	});

	it("should add nothing for a pass that ran", async ({ expect }) => {
		expect.assertions(2);

		const { stderr, value } = await captured(() => {
			return replayedOutcomes([
				pass([result(2)], true),
				{ ...pass(undefined), descriptor: FAST_PASS },
			]);
		});

		expect(value).toStrictEqual([]);
		expect(stderr).toBe("");
	});

	it("should keep the vote of a skipped pass that holds no message, without a notice", async ({
		expect,
	}) => {
		expect.assertions(2);

		const { stderr, value } = await captured(() => replayedOutcomes([pass([])]));

		expect(value).toStrictEqual([
			{ kind: "results", results: [], rulesMeta: {}, verdict: new Map() },
		]);
		expect(stderr).toBe("");
	});

	it("should fail the report on a cached error", async ({ expect }) => {
		expect.assertions(2);

		const { stdout, value } = await captured(async () => {
			return writeEslintReport(replayedOutcomes([pass([result(2)])]), {
				agents: true,
				cwd: CWD,
				eslintArgs: NO_ESLINT_ARGS,
			});
		});

		expect(value).toBe(1);
		expect(stdout).toContain(`${path.join("src", "a.ts")}:2:3: error no-op: Cached`);
	});

	it("should apply --max-warnings to cached warnings", async ({ expect }) => {
		expect.assertions(1);

		const { value } = await captured(async () => {
			return writeEslintReport(replayedOutcomes([pass([result(1)])]), {
				agents: true,
				cwd: CWD,
				eslintArgs: { ...NO_ESLINT_ARGS, maxWarnings: 0 },
			});
		});

		expect(value).toBe(1);
	});
});
