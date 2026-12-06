import type { ESLint } from "eslint";
import path from "node:path";
import process from "node:process";
import { describe, it, vi } from "vitest";

import { replaySkippedPasses } from "../src/lint-cli/lib/exec/replay.ts";
import { FAST_PASS, TYPED_PASS } from "../src/lint-cli/lib/plan/passes.ts";
import type { PassPlan } from "../src/lint-cli/lib/plan/sizing.ts";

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
	};
}

/**
 * Run a replay and collect what it writes.
 *
 * @param passes - The planned passes.
 * @returns The exit code and the stdout and stderr text.
 */
async function runReplay(passes: Array<PassPlan>): Promise<{
	code: number;
	stderr: string;
	stdout: string;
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
		const code = await replaySkippedPasses(passes, {
			agents: true,
			cwd: CWD,
		});
		return { code, stderr, stdout };
	} finally {
		out.mockRestore();
		error.mockRestore();
	}
}

describe("replaySkippedPasses", () => {
	it("prints a skipped pass's cached error and fails the run", async ({ expect }) => {
		expect.assertions(3);

		const { code, stderr, stdout } = await runReplay([pass([result(2)])]);

		expect(code).toBe(1);
		expect(stdout).toContain(`${path.join("src", "a.ts")}:2:3: error no-op: Cached`);
		expect(stderr).toContain("replayed cached results of 1 file(s)");
	});

	it("prints a cached warning without failing the run", async ({ expect }) => {
		expect.assertions(2);

		const { code, stdout } = await runReplay([pass([result(1)])]);

		expect(code).toBe(0);
		expect(stdout).toContain("warning no-op: Cached");
	});

	it("prints nothing for a pass that ran or holds no message", async ({ expect }) => {
		expect.assertions(3);

		const { code, stderr, stdout } = await runReplay([
			pass([result(2)], true),
			pass([]),
			{ ...pass(undefined), descriptor: FAST_PASS },
		]);

		expect(code).toBe(0);
		expect(stdout).toBe("");
		expect(stderr).toBe("");
	});
});
