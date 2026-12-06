/**
 * Runs `vitest run` inside one lease of the machine budget that every dev tool
 * on this machine shares, so a test run on a loaded machine waits for room and
 * starts only the workers it was granted.
 *
 * The lease is taken before Vitest starts, because Vitest fixes the size of its
 * worker pool when it starts: the grant goes in as `--maxWorkers`. A
 * `globalSetup` runs after the pool is sized, so it could only wait, not bound
 * the pool. Every argument is passed on to Vitest.
 *
 * The budget is a courtesy to the rest of the machine and must never fail the
 * tests: when it cannot load, open or lease, Vitest runs unbudgeted.
 */
import type {
	Lease,
	LeaseRequest,
	MachineBudget,
	MachineBudgetOptions,
} from "@isentinel/machine-budget";

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const BYTES_PER_MB = 1024 * 1024;

/**
 * The memory one Vitest worker is counted for. The workers build TypeScript
 * programs and run ESLint in process; the lint runs they start lease their own
 * memory.
 */
export const TEST_WORKER_MEMORY_MB = 1024;

/**
 * The share of the machine the budget's main lane holds, and the threads its
 * small-job lane keeps, as `@isentinel/machine-budget` 0.2.1 sizes them.
 */
const MAIN_MEMORY_SHARE = 0.5;
const SMALL_LANE_THREADS = 2;
const MIN_MAIN_THREADS = 2;

/** Vitest flags that set the pool size; a run that sets one is not leased. */
const POOL_SIZE_FLAGS = ["--maxWorkers", "--max-workers", "--no-file-parallelism"];

/** The machine the lease is sized for. */
export interface Machine {
	/** The threads the machine runs at once (`os.availableParallelism()`). */
	threads: number;
	/** The memory of the machine, in bytes. */
	totalMemory: number;
}

/** The parts of `@isentinel/machine-budget` the test run calls. */
export interface TestBudgetModule {
	openMachineBudget: (
		options: MachineBudgetOptions,
	) => Pick<MachineBudget, "close" | "isShared" | "leaseAsync">;
}

/** What the test run holds of the machine budget while Vitest runs. */
export interface TestLease {
	/** Give the workers back and leave the budget. Safe to call twice. */
	release: () => void;
	/**
	 * The workers Vitest may start, or `undefined` to leave Vitest's own
	 * default (the run holds no lease).
	 */
	workers: number | undefined;
}

const UNBUDGETED: TestLease = { release: doNothing, workers: undefined };

/** What {@link leaseTestRun} needs. */
export interface LeaseTestRunOptions {
	/** Loads `@isentinel/machine-budget`. */
	load: () => Promise<TestBudgetModule>;
	/** Prints the budget's lines, such as why the lease waits. */
	log: (line: string) => void;
	/** The threads and memory of the machine. */
	machine: Machine;
	/** The root of this clone. */
	workspaceRoot: string;
}

type TestBudget = ReturnType<TestBudgetModule["openMachineBudget"]>;

/**
 * Size the lease of one test run.
 *
 * The lint CLI tests start lint runs that lease from the same budget while
 * this lease is held, and this lease is only given back once those runs end.
 * So the lease must never take what they need, or they wait for it forever:
 *
 * - It stays out of the small-job lane (`isMainLaneOnly`). That lane then
 *   only holds short leases, and a lint run of a test fixture (one worker, a
 *   small request) can always get a place in it once those end. A machine
 *   with too few threads for that lane gets no lease at all.
 * - It asks for at most half of the main lane's threads and memory, so the
 *   main lane keeps room for lint runs too big for the small lane.
 * - It names no cost to learn. A learned cost could grow each worker past
 *   {@link TEST_WORKER_MEMORY_MB} and so the lease past half the main lane.
 *
 * @param machine - The threads and memory of the machine.
 * @returns The request, or `undefined` when the run should not lease.
 */
export function testRequest(machine: Machine): LeaseRequest | undefined {
	const smallLane = Math.min(SMALL_LANE_THREADS, Math.max(0, machine.threads - MIN_MAIN_THREADS));
	if (smallLane === 0) {
		return undefined;
	}

	const memoryPerWorker = TEST_WORKER_MEMORY_MB * BYTES_PER_MB;
	const mainThreads = machine.threads - smallLane;
	const mainMemory = machine.totalMemory * MAIN_MEMORY_SHARE;
	// Vitest's own default for `vitest run`.
	const vitestDefault = machine.threads - 1;
	const maxWorkers = Math.max(
		1,
		Math.min(
			vitestDefault,
			Math.floor(mainThreads / 2),
			Math.floor(mainMemory / 2 / memoryPerWorker),
		),
	);

	return { isMainLaneOnly: true, maxWorkers, memoryPerWorker, minWorkers: 1 };
}

/**
 * Wait for the lease of one test run.
 *
 * With the budget off (`MACHINE_BUDGET=off`, or CI) the run holds no lease and
 * Vitest keeps its own default, rather than the capped request.
 *
 * @param options - The machine, the workspace root, the logger and the loader.
 * @returns The lease, or one that holds nothing when the run goes unbudgeted.
 */
export async function leaseTestRun(options: LeaseTestRunOptions): Promise<TestLease> {
	const request = testRequest(options.machine);
	if (request === undefined) {
		return UNBUDGETED;
	}

	const budget = await openBudget(options);
	if (budget === undefined) {
		return UNBUDGETED;
	}

	if (!budget.isShared) {
		budget.close();
		return UNBUDGETED;
	}

	return leaseFrom(budget, request, options.log);
}

/**
 * The arguments of the leased Vitest run: `run`, the granted pool size and the
 * caller's arguments.
 *
 * @param args - The arguments given to this script.
 * @param workers - The granted workers, or `undefined` for Vitest's default.
 * @returns The arguments for the Vitest bin.
 */
export function vitestArgs(
	args: ReadonlyArray<string>,
	workers: number | undefined,
): Array<string> {
	return workers === undefined
		? ["run", ...args]
		: ["run", `--maxWorkers=${String(workers)}`, ...args];
}

/**
 * Whether the caller already set Vitest's pool size.
 *
 * @param args - The arguments given to this script.
 * @returns True when one of them sizes the pool.
 */
export function setsPoolSize(args: ReadonlyArray<string>): boolean {
	return args.some((argument) => {
		return POOL_SIZE_FLAGS.some((flag) => argument === flag || argument.startsWith(`${flag}=`));
	});
}

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

async function openBudget({
	load,
	log,
	workspaceRoot,
}: LeaseTestRunOptions): Promise<TestBudget | undefined> {
	try {
		const module = await load();
		return module.openMachineBudget({ log, workspaceRoot });
	} catch (err) {
		log(`machine budget unavailable (${errorMessage(err)}); running unbudgeted`);
		return undefined;
	}
}

async function leaseFrom(
	budget: TestBudget,
	request: LeaseRequest,
	log: (line: string) => void,
): Promise<TestLease> {
	let lease: Lease;
	try {
		lease = await budget.leaseAsync(request);
	} catch (err) {
		budget.close();
		log(`machine budget failed to lease (${errorMessage(err)}); running unbudgeted`);
		return UNBUDGETED;
	}

	log(`machine budget: ${String(lease.workers)} of ${String(request.maxWorkers)} workers`);
	let isReleased = false;
	return {
		release: () => {
			if (isReleased) {
				return;
			}

			isReleased = true;
			lease.release();
			budget.close();
		},
		workers: lease.workers,
	};
}

function printLine(line: string): void {
	console.error(line);
}

function doNothing(): void {
	// The run holds no lease.
}

function exitCodeOf(code: null | number, signal: NodeJS.Signals | null): number {
	if (code !== null) {
		return code;
	}

	return signal === null ? 1 : 128 + os.constants.signals[signal];
}

function runVitest(args: ReadonlyArray<string>, lease: TestLease): void {
	const require = createRequire(import.meta.url);
	const vitestBin = path.join(path.dirname(require.resolve("vitest/package.json")), "vitest.mjs");
	const child = spawn(process.execPath, [vitestBin, ...vitestArgs(args, lease.workers)], {
		stdio: "inherit",
	});

	// Ctrl+C reaches Vitest from the terminal, so this process only waits for
	// it to exit and then gives the lease back. A SIGTERM sent to this process
	// alone is passed on.
	process.on("SIGINT", doNothing);
	process.on("SIGTERM", () => {
		child.kill("SIGTERM");
	});
	child.on("error", (err) => {
		lease.release();
		printLine(`failed to start vitest: ${err.message}`);
		process.exitCode = 1;
	});
	child.on("exit", (code, signal) => {
		lease.release();
		process.exitCode = exitCodeOf(code, signal);
	});
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const lease = setsPoolSize(args)
		? UNBUDGETED
		: await leaseTestRun({
				load: async () => import("@isentinel/machine-budget"),
				log: printLine,
				machine: { threads: os.availableParallelism(), totalMemory: os.totalmem() },
				workspaceRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
			});

	runVitest(args, lease);
}

if (
	process.argv[1] !== undefined &&
	path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	await main();
}
