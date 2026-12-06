import type { MachineBudgetOptions } from "@isentinel/machine-budget";
import type { FakeMachineBudget } from "@isentinel/machine-budget/testing";
import { createFakeMachineBudget } from "@isentinel/machine-budget/testing";

import { describe, it } from "vitest";

import type { Machine, TestBudgetModule } from "../scripts/vitest-budget.ts";
import {
	leaseTestRun,
	setsPoolSize,
	TEST_WORKER_MEMORY_MB,
	testRequest,
	vitestArgs,
} from "../scripts/vitest-budget.ts";

const GIB = 1024 ** 3;
const BIG_MACHINE: Machine = { threads: 16, totalMemory: 64 * GIB };

function moduleOf(fake: FakeMachineBudget, opened: Array<MachineBudgetOptions> = []) {
	return async (): Promise<TestBudgetModule> => {
		return {
			openMachineBudget: (options) => {
				opened.push(options);
				return fake.budget;
			},
		};
	};
}

async function lease(load: () => Promise<TestBudgetModule>, machine = BIG_MACHINE) {
	const lines: Array<string> = [];
	const result = await leaseTestRun({
		load,
		log: (line) => {
			lines.push(line);
		},
		machine,
		workspaceRoot: "/repo",
	});
	return { lines, result };
}

describe(testRequest, () => {
	it("should keep the lease out of the small lane and learn no cost", ({ expect }) => {
		expect.assertions(1);

		expect(testRequest(BIG_MACHINE)).toStrictEqual({
			isMainLaneOnly: true,
			// 16 threads: 14 in the main lane, half of them.
			maxWorkers: 7,
			memoryPerWorker: TEST_WORKER_MEMORY_MB * 1024 * 1024,
			minWorkers: 1,
		});
	});

	it("should ask for at most half the main lane's memory", ({ expect }) => {
		expect.assertions(1);

		// Main lane: 4 GiB; half of it holds two 1 GiB workers.
		expect(testRequest({ threads: 16, totalMemory: 8 * GIB })).toHaveProperty("maxWorkers", 2);
	});

	it("should ask for one worker at least", ({ expect }) => {
		expect.assertions(1);

		expect(testRequest({ threads: 3, totalMemory: 1 * GIB })).toHaveProperty("maxWorkers", 1);
	});

	it("should not lease on a machine with no small lane", ({ expect }) => {
		expect.assertions(2);

		expect(testRequest({ threads: 2, totalMemory: 64 * GIB })).toBeUndefined();
		expect(testRequest({ threads: 1, totalMemory: 64 * GIB })).toBeUndefined();
	});
});

describe(leaseTestRun, () => {
	it("should grant the workers and release once", async ({ expect }) => {
		expect.assertions(5);

		const fake = createFakeMachineBudget({ grant: () => 3, isShared: true });
		const opened: Array<MachineBudgetOptions> = [];
		const { lines, result } = await lease(moduleOf(fake, opened));

		expect(result.workers).toBe(3);
		expect(opened.map((options) => options.workspaceRoot)).toStrictEqual(["/repo"]);
		expect(lines).toStrictEqual(["machine budget: 3 of 7 workers"]);

		result.release();
		result.release();

		expect(fake.leases.map((granted) => granted.releases)).toStrictEqual([[undefined]]);
		expect(fake.closes).toBe(1);
	});

	it("should run unbudgeted when the budget is off", async ({ expect }) => {
		expect.assertions(3);

		const fake = createFakeMachineBudget({ isShared: false });
		const { result } = await lease(moduleOf(fake));

		expect(result.workers).toBeUndefined();
		expect(fake.leases).toHaveLength(0);
		expect(fake.closes).toBe(1);
	});

	it("should run unbudgeted when the package cannot load", async ({ expect }) => {
		expect.assertions(2);

		const { lines, result } = await lease(async () => {
			throw new Error("no ledger");
		});

		expect(result.workers).toBeUndefined();
		expect(lines).toStrictEqual(["machine budget unavailable (no ledger); running unbudgeted"]);
	});

	it("should run unbudgeted when the lease fails", async ({ expect }) => {
		expect.assertions(3);

		const fake = createFakeMachineBudget({ isShared: true });
		fake.budget.leaseAsync = async () => {
			throw new Error("ledger locked");
		};

		const { lines, result } = await lease(moduleOf(fake));

		expect(result.workers).toBeUndefined();
		expect(fake.closes).toBe(1);
		expect(lines).toStrictEqual([
			"machine budget failed to lease (ledger locked); running unbudgeted",
		]);
	});

	it("should not open the budget on a machine with no small lane", async ({ expect }) => {
		expect.assertions(2);

		const opened: Array<MachineBudgetOptions> = [];
		const fake = createFakeMachineBudget({ isShared: true });
		const { result } = await lease(moduleOf(fake, opened), {
			threads: 2,
			totalMemory: 64 * GIB,
		});

		expect(result.workers).toBeUndefined();
		expect(opened).toHaveLength(0);
	});
});

describe(vitestArgs, () => {
	it("should put the grant before the caller's arguments", ({ expect }) => {
		expect.assertions(2);

		expect(vitestArgs(["test/a.spec.ts"], 3)).toStrictEqual([
			"run",
			"--maxWorkers=3",
			"test/a.spec.ts",
		]);
		expect(vitestArgs(["test/a.spec.ts"], undefined)).toStrictEqual(["run", "test/a.spec.ts"]);
	});

	it("should see a pool size the caller set", ({ expect }) => {
		expect.assertions(4);

		expect(setsPoolSize(["--maxWorkers", "2"])).toBe(true);
		expect(setsPoolSize(["--max-workers=2"])).toBe(true);
		expect(setsPoolSize(["--no-file-parallelism"])).toBe(true);
		expect(setsPoolSize(["--maxWorkersX", "test/a.spec.ts"])).toBe(false);
	});
});
