import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import type { TestContext } from "vitest";
import { describe, it, vi } from "vitest";

import { isRecord } from "../src/guards.ts";
import { NO_ESLINT_ARGS } from "../src/lint-cli/lib/cli/eslint-args.ts";
import type { ChildCommand, EslintCommand } from "../src/lint-cli/lib/cli/types.ts";
import { resolveCacheKey } from "../src/lint-cli/lib/context.ts";
import { collectOutcomes, execute, outOfMemoryHint } from "../src/lint-cli/lib/exec/execute.ts";
import { computeWorkerCount, resolveWorkerLimits } from "../src/lint-cli/lib/plan/concurrency.ts";
import type { HeapBudget, MemoryFacts } from "../src/lint-cli/lib/plan/heap.ts";
import {
	capWorkersForHeap,
	heapPerWorkerMb,
	heapWorkerCap,
	resolveHeapBudget,
	resolveHeapSetting,
} from "../src/lint-cli/lib/plan/heap.ts";
import type { EslintOutcome } from "../src/lint-cli/lib/report/protocol.ts";
import { composeInDirectory, writeFakeEslint } from "./lint-cli-helpers.ts";

/**
 * A 32 GB machine with a 4 GB default heap: a 16 GB budget, which holds two
 * `auto` workers at twice the default each.
 */
const SMALL_MACHINE: MemoryFacts = { availableMb: 32_768, defaultHeapMb: 4096 };

/** A 96 GB machine with a 4 GB default heap: a 48 GB budget. */
const LARGE_MACHINE: MemoryFacts = { availableMb: 98_304, defaultHeapMb: 4096 };

/** One file's heap report from the probing rule below. */
interface HeapReport {
	/** The thread's heap limit in MB. */
	mb: number;
	/** Whether the file was linted on a worker thread. */
	worker: boolean;
}

function temporaryDirectory(onTestFinished: TestContext["onTestFinished"]): string {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-heap-"));
	onTestFinished(() => {
		fs.rmSync(directory, { force: true, recursive: true });
	});

	return fs.realpathSync(directory);
}

/** How many source files {@link writeSources} writes. */
const SOURCE_COUNT = 8;

/**
 * A fixture of {@link SOURCE_COUNT} TypeScript files, so a one-file-per-worker
 * run asks for that many type-aware workers.
 *
 * @param directory - The fixture root.
 */
function writeSources(directory: string): void {
	for (let index = 0; index < SOURCE_COUNT; index += 1) {
		fs.writeFileSync(path.join(directory, `file${String(index)}.ts`), "export const x = 1;\n");
	}
}

function byLabel(commands: Array<ChildCommand>, label: string): ChildCommand {
	const command = commands.find((entry) => entry.label === label);
	if (command === undefined) {
		throw new Error(`no ${label} child`);
	}

	return command;
}

function concurrencyOf(command: ChildCommand): string | undefined {
	return command.bin === "eslint" ? String(command.request.options.concurrency) : undefined;
}

/**
 * An ESLint child over the fixture.
 *
 * @param label - The pass it stands for.
 * @param watchHeap - Whether the runner watches it for running out of memory.
 * @param overrides - Its concurrency, environment and targets.
 * @param overrides.concurrency - ESLint's worker threads.
 * @param overrides.environment - Variables layered over the runner's own.
 * @param overrides.targets - What it lints.
 * @returns The child, linting through the fixture's ESLint.
 */
function eslintChild(
	label: ChildCommand["label"],
	watchHeap: boolean,
	{
		concurrency = "off",
		environment = {},
		targets = ["."],
	}: {
		concurrency?: "off" | number;
		environment?: ChildCommand["env"];
		targets?: Array<string>;
	} = {},
): EslintCommand {
	return {
		agentsFormatterPath: undefined,
		bin: "eslint",
		env: environment,
		eslintArgs: NO_ESLINT_ARGS,
		label,
		request: {
			options: {
				allowInlineConfig: true,
				cache: false,
				concurrency,
				fix: false,
				flags: [],
				warnIgnored: false,
			},
			targets,
		},
		watchHeap,
	};
}

/**
 * Read the probing rule's reports back out of a worker's outcomes. Each
 * message reads `<mb> worker` or `<mb> main`.
 *
 * @param outcomes - What the ESLint children came back with.
 * @returns One report per linted file.
 */
function readHeapReports(outcomes: Array<EslintOutcome>): Array<HeapReport> {
	const files = outcomes.flatMap((outcome) => {
		return outcome.kind === "results" ? outcome.results : [];
	});
	return files.flatMap((file) => {
		const messages: Array<unknown> =
			isRecord(file) && Array.isArray(file.messages) ? file.messages : [];
		return messages.flatMap((entry) => {
			const text = isRecord(entry) ? entry["message"] : undefined;
			const match = typeof text === "string" ? /^(\d+) (main|worker)$/.exec(text) : null;
			return match === null ? [] : [{ mb: Number(match[1]), worker: match[2] === "worker" }];
		});
	});
}

function budget(environment: NodeJS.ProcessEnv, memory: MemoryFacts): HeapBudget {
	return resolveHeapBudget(environment, memory);
}

describe(resolveHeapSetting, () => {
	it("should default to auto", ({ expect }) => {
		expect.assertions(1);

		expect(resolveHeapSetting({})).toStrictEqual({ kind: "auto" });
	});

	it("should read a size in MB, off, and fall back to auto on anything else", ({ expect }) => {
		expect.assertions(4);

		expect(resolveHeapSetting({ LINT_TYPED_HEAP_MB: "8192" })).toStrictEqual({
			kind: "fixed",
			mb: 8192,
		});
		expect(resolveHeapSetting({ LINT_TYPED_HEAP_MB: "off" })).toStrictEqual({ kind: "off" });
		expect(resolveHeapSetting({ LINT_TYPED_HEAP_MB: "8gb" })).toStrictEqual({ kind: "auto" });
		expect(resolveHeapSetting({ LINT_TYPED_HEAP_MB: "auto" })).toStrictEqual({ kind: "auto" });
	});

	it("should let a heap size already in NODE_OPTIONS win over LINT_TYPED_HEAP_MB", ({
		expect,
	}) => {
		expect.assertions(2);

		expect(
			resolveHeapSetting({
				LINT_TYPED_HEAP_MB: "8192",
				NODE_OPTIONS: "--enable-source-maps --max-old-space-size=2048",
			}),
		).toStrictEqual({ kind: "inherited" });
		expect(resolveHeapSetting({ NODE_OPTIONS: "--max_old_space_size=2048" })).toStrictEqual({
			kind: "inherited",
		});
	});
});

describe("heap budget", () => {
	it("should split half the memory across the workers under auto", ({ expect }) => {
		expect.assertions(3);

		const auto = budget({}, LARGE_MACHINE);

		expect(heapPerWorkerMb(auto, 6)).toBe(8192);
		expect(heapPerWorkerMb(auto, "off")).toBe(49_152);
		// A share at or below Node's default adds no flag.
		expect(heapPerWorkerMb(auto, 12)).toBeUndefined();
	});

	it("should cap the workers so each keeps twice Node's default heap", ({ expect }) => {
		expect.assertions(5);

		expect(heapWorkerCap(budget({}, SMALL_MACHINE))).toBe(2);
		expect(heapPerWorkerMb(budget({}, SMALL_MACHINE), 2)).toBe(8192);
		// Half of 16 GB holds one such worker, which gets all of it.
		expect(heapWorkerCap(budget({}, { availableMb: 16_384, defaultHeapMb: 4096 }))).toBe(1);
		// A requested size is what each worker may grow to.
		expect(heapWorkerCap(budget({ LINT_TYPED_HEAP_MB: "16384" }, SMALL_MACHINE))).toBe(1);
		// Never below one worker, however small the machine.
		expect(heapWorkerCap(budget({}, { availableMb: 2048, defaultHeapMb: 2048 }))).toBe(1);
	});

	it("should place no cap and add no flag when off or inherited", ({ expect }) => {
		expect.assertions(4);

		const off = budget({ LINT_TYPED_HEAP_MB: "off" }, SMALL_MACHINE);
		const inherited = budget({ NODE_OPTIONS: "--max-old-space-size=2048" }, SMALL_MACHINE);

		expect(heapWorkerCap(off)).toBeUndefined();
		expect(heapPerWorkerMb(off, 6)).toBeUndefined();
		expect(heapWorkerCap(inherited)).toBeUndefined();
		expect(heapPerWorkerMb(inherited, 6)).toBeUndefined();
	});

	it("should never tighten an explicit LINT_MAX_WORKERS", ({ expect }) => {
		expect.assertions(2);

		const explicit = resolveWorkerLimits({ LINT_MAX_WORKERS: "6" }, 32, false);
		const derived = resolveWorkerLimits({}, 32, false);

		expect(capWorkersForHeap(6, explicit.explicitMaxWorkers, budget({}, SMALL_MACHINE))).toBe(
			6,
		);
		expect(capWorkersForHeap(6, derived.explicitMaxWorkers, budget({}, SMALL_MACHINE))).toBe(2);
	});
});

describe("heap flag on composed children", () => {
	it("should give only the program-building child the flag", ({ expect, onTestFinished }) => {
		expect.assertions(5);

		const directory = temporaryDirectory(onTestFinished);
		const { commands } = composeInDirectory([], directory, { memory: LARGE_MACHINE });

		expect(byLabel(commands, "fast").watchHeap).toBe(false);
		expect(byLabel(commands, "typed").watchHeap).toBe(true);
		expect(byLabel(commands, "oxc").env).toStrictEqual({});
		expect(byLabel(commands, "fast").env).toStrictEqual({
			ESLINT_TYPE_AWARE: "off",
			ISENTINEL_WRITE_HYBRID_STATUS: "1",
		});
		expect(byLabel(commands, "typed").env).toStrictEqual({
			ESLINT_TYPE_AWARE: "only",
			ISENTINEL_QUIET_CONFIG_WARNINGS: "1",
			ISENTINEL_WRITE_HYBRID_STATUS: "1",
			NODE_OPTIONS: "--max-old-space-size=49152",
		});
	});

	it("should give the full pass the flag in CI", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const { commands } = composeInDirectory([], directory, {
			environment: { CI: "true" },
			memory: LARGE_MACHINE,
		});

		expect(byLabel(commands, "eslint").env["NODE_OPTIONS"]).toBe("--max-old-space-size=49152");
	});

	it("should append to an inherited NODE_OPTIONS without a heap size", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const { commands } = composeInDirectory([], directory, {
			environment: { NODE_OPTIONS: "--enable-source-maps" },
			memory: LARGE_MACHINE,
		});

		expect(byLabel(commands, "typed").env["NODE_OPTIONS"]).toBe(
			"--enable-source-maps --max-old-space-size=49152",
		);
	});

	it("should keep a heap size the user put in NODE_OPTIONS", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const { commands } = composeInDirectory([], directory, {
			environment: { LINT_TYPED_HEAP_MB: "8192", NODE_OPTIONS: "--max-old-space-size=2048" },
			memory: LARGE_MACHINE,
		});

		// No override: the child inherits the user's value as it stands.
		expect(Object.hasOwn(byLabel(commands, "typed").env, "NODE_OPTIONS")).toBe(false);
	});

	it("should use an explicit size as given", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const { commands } = composeInDirectory([], directory, {
			environment: { LINT_TYPED_HEAP_MB: "6144" },
			memory: LARGE_MACHINE,
		});

		expect(byLabel(commands, "typed").env["NODE_OPTIONS"]).toBe("--max-old-space-size=6144");
	});

	it("should run fewer workers on a small machine instead of overrunning its memory", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = temporaryDirectory(onTestFinished);
		writeSources(directory);
		const { commands } = composeInDirectory(["--type-aware=only"], directory, {
			environment: { FILES_PER_WORKER: "1" },
			memory: { availableMb: 8192, defaultHeapMb: 4096 },
		});
		const typed = byLabel(commands, "typed");

		// The 4 GB budget holds one default heap: one worker, at Node's default.
		expect(concurrencyOf(typed)).toBe("off");
		expect(Object.hasOwn(typed.env, "NODE_OPTIONS")).toBe(false);
	});

	it("should size workers exactly as before when off", ({ expect, onTestFinished }) => {
		expect.assertions(3);

		const directory = temporaryDirectory(onTestFinished);
		writeSources(directory);
		const environment = { FILES_PER_WORKER: "1", LINT_TYPED_HEAP_MB: "off" };
		const { commands } = composeInDirectory(["--type-aware=only"], directory, {
			environment,
			memory: { availableMb: 8192, defaultHeapMb: 4096 },
		});
		const typed = byLabel(commands, "typed");
		const { typedMaxWorkers } = resolveWorkerLimits(
			environment,
			os.availableParallelism(),
			false,
		);
		const expected = computeWorkerCount({
			dirtyCount: 8,
			filesPerWorker: 1,
			maxWorkers: typedMaxWorkers,
		});

		expect(concurrencyOf(typed)).toBe(String(expected));
		expect(Object.hasOwn(typed.env, "NODE_OPTIONS")).toBe(false);
		expect(typed.watchHeap).toBe(false);
	});

	it("should leave the cache key alone", ({ expect }) => {
		expect.assertions(1);

		expect(
			resolveCacheKey({
				LINT_TYPED_HEAP_MB: "8192",
				NODE_OPTIONS: "--max-old-space-size=2048",
			}),
		).toBe(resolveCacheKey({}));
	});
});

describe("out-of-memory hint", () => {
	const outOfMemory =
		"process.stderr.write('Error [ERR_WORKER_OUT_OF_MEMORY]: Worker terminated due to " +
		"reaching memory limit: JS heap out of memory\\n');process.exit(2);";

	const mainThreadOutOfMemory =
		"process.stderr.write('FATAL ERROR: Reached heap limit Allocation failed - " +
		"JavaScript heap out of memory\\n');process.exit(134);";

	function captureStderr(onTestFinished: TestContext["onTestFinished"]): () => string {
		const written: Array<string> = [];
		const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
			written.push(String(chunk));
			return true;
		});
		onTestFinished(() => {
			spy.mockRestore();
		});

		return () => written.join("");
	}

	it("should name the override after a concurrent typed child runs out of heap", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = temporaryDirectory(onTestFinished);
		writeFakeEslint(directory, outOfMemory);
		const stderr = captureStderr(onTestFinished);

		const outcomes: Array<EslintOutcome> = [];
		await execute([eslintChild("fast", false), eslintChild("typed", true)], directory, false, {
			sink: collectOutcomes(outcomes),
		});

		// A worker that dies replies nothing, which fails the run's ESLint part.
		expect(outcomes).toStrictEqual([{ kind: "died" }, { kind: "died" }]);
		expect(stderr()).toContain(outOfMemoryHint("typed"));
		// The fast pass gets no heap flag, so it gets no hint about one.
		expect(stderr()).not.toContain(outOfMemoryHint("fast"));
	}, 15_000);

	it("should name the override after a lone child runs out of heap, keeping its stderr", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = temporaryDirectory(onTestFinished);
		writeFakeEslint(directory, outOfMemory);
		const stderr = captureStderr(onTestFinished);

		const outcomes: Array<EslintOutcome> = [];
		await execute([eslintChild("eslint", true)], directory, true, {
			sink: collectOutcomes(outcomes),
		});

		expect(outcomes).toStrictEqual([{ kind: "died" }]);
		expect(stderr()).toContain("ERR_WORKER_OUT_OF_MEMORY");
		expect(stderr()).toContain(outOfMemoryHint("eslint"));
	}, 15_000);

	it("should stay quiet when the child fails for another reason", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		writeFakeEslint(directory, "process.stderr.write('boom\\n');process.exit(2);");
		const stderr = captureStderr(onTestFinished);

		await execute([eslintChild("typed", true)], directory, true);

		expect(stderr()).not.toContain("ran out of memory");
	}, 15_000);

	it("should name the override after the main thread runs out of heap", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		writeFakeEslint(directory, mainThreadOutOfMemory);
		const stderr = captureStderr(onTestFinished);

		await execute([eslintChild("typed", true)], directory, true);

		expect(stderr()).toContain(outOfMemoryHint("typed"));
	}, 15_000);

	it("should leave an unwatched child alone", async ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		writeFakeEslint(directory, outOfMemory);
		const stderr = captureStderr(onTestFinished);

		await execute([eslintChild("typed", false)], directory, true);

		expect(stderr()).not.toContain("ran out of memory");
	}, 15_000);
});

describe("eslint workers under the heap flag", () => {
	/**
	 * A config whose one rule reports, for every file, whether it ran on a
	 * worker thread and that thread's heap limit in MB.
	 */
	const heapReportConfig = `
import v8 from "node:v8";
import { isMainThread } from "node:worker_threads";

export default [{
	plugins: {
		heap: {
			rules: {
				report: {
					create(context) {
						return {
							Program(node) {
								const mb = Math.floor(v8.getHeapStatistics().heap_size_limit / 1048576);
								context.report({ message: String(mb) + (isMainThread ? " main" : " worker"), node });
							},
						};
					},
				},
			},
		},
	},
	rules: { "heap/report": "error" },
}];
`;

	it("should inherit the limit set through NODE_OPTIONS", async ({ expect, onTestFinished }) => {
		expect.assertions(4);

		const directory = temporaryDirectory(onTestFinished);
		fs.writeFileSync(path.join(directory, "eslint.config.mjs"), heapReportConfig);
		for (const name of ["a.js", "b.js"]) {
			fs.writeFileSync(path.join(directory, name), "export const x = 1;\n");
		}

		const heapMb = 1536;

		// Launched the way the runner launches every ESLint child: as the
		// ESLint worker, its request over IPC, the flag in the child's env.
		const outcomes: Array<EslintOutcome> = [];
		await execute(
			[
				eslintChild("typed", false, {
					concurrency: 2,
					environment: { NODE_OPTIONS: `--max-old-space-size=${String(heapMb)}` },
					targets: ["a.js", "b.js"],
				}),
			],
			directory,
			true,
			{ sink: collectOutcomes(outcomes) },
		);

		const reports = readHeapReports(outcomes);

		expect(reports).toHaveLength(2);
		expect(reports.every((report) => report.worker)).toBe(true);

		// The limit V8 reports adds the young generation on top of the flag.
		const limits = reports.map((report) => report.mb);

		expect(Math.min(...limits)).toBeGreaterThanOrEqual(heapMb);
		expect(Math.max(...limits)).toBeLessThan(heapMb + 512);
	}, 60_000);
});
