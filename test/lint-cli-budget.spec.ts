import type { LeaseRequest, TreePeaks } from "@isentinel/machine-budget";

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import type { TestContext } from "vitest";
import { describe, it, vi } from "vitest";

import { NO_ESLINT_ARGS } from "../src/lint-cli/lib/cli/eslint-args.ts";
import type {
	ChildCommand,
	ComposeContext,
	EngineCommand,
	EslintCommand,
	LintCliOptions,
	WorkerDemand,
} from "../src/lint-cli/lib/cli/types.ts";
import type {
	BudgetBackend,
	ChildLease,
	JobLease,
	LeasedCommand,
	RunBudget,
} from "../src/lint-cli/lib/exec/budget.ts";
import {
	applyGrant,
	BUDGET_CLIENT,
	createRunBudget,
	joinOnFirstLease,
	openRunBudget,
	UNBUDGETED,
} from "../src/lint-cli/lib/exec/budget.ts";
import { execute, resetCancellation } from "../src/lint-cli/lib/exec/execute.ts";
import { composeEslintCommand, composeOxlintCommand } from "../src/lint-cli/lib/plan/command.ts";
import {
	FAST_WORKER_MEMORY_MB,
	OXLINT_THREAD_MEMORY_MB,
	PROGRAM_FILE_MEMORY_MB,
	PROGRAM_WORKER_MEMORY_MB,
	resolveOxlintThreads,
} from "../src/lint-cli/lib/plan/concurrency.ts";
import type { PassHeap } from "../src/lint-cli/lib/plan/heap.ts";
import { writeFakeEslint } from "./lint-cli-helpers.ts";

const MIB = 1024 * 1024;

/** What the fake budget recorded. */
interface FakeRecord {
	closed: number;
	releases: Array<Parameters<JobLease["release"]>[0]>;
	requests: Array<LeaseRequest>;
	watched: Array<number>;
}

interface FakeOptions {
	/** The workers the fake grants; defaults to the request's maximum. */
	grant?: (request: LeaseRequest) => number;
	/** The peaks the fake tree watch reports. */
	peaks?: TreePeaks;
	/** Makes `leaseAsync` reject. */
	reject?: Error;
	/** Gives each lease a job that starts its child. */
	spawn?: JobLease["spawn"];
}

function fakeBackend(fake: FakeOptions = {}): { backend: BudgetBackend; record: FakeRecord } {
	const record: FakeRecord = { closed: 0, releases: [], requests: [], watched: [] };
	const peaks = fake.peaks ?? { peakMemory: 900 * MIB, peakPerWorker: 300 * MIB };
	const backend: BudgetBackend = {
		budget: {
			close: () => {
				record.closed += 1;
			},
			leaseAsync: async (request) => {
				record.requests.push(request);
				if (fake.reject !== undefined) {
					throw fake.reject;
				}

				const lease: JobLease = {
					memoryPerWorker: request.memoryPerWorker,
					release: (report) => {
						record.releases.push(report);
					},
					spawn: fake.spawn,
					workers: fake.grant?.(request) ?? request.maxWorkers,
				};
				return lease;
			},
		},
		watchTree: (pid) => {
			record.watched.push(pid);
			return { stop: () => peaks };
		},
	};

	return { backend, record };
}

function unusedSpawn(): never {
	throw new Error("this test starts no child");
}

function demand(overrides: Partial<WorkerDemand> = {}): WorkerDemand {
	return {
		maxWorkers: 4,
		memoryPerWorkerMb: 512,
		pass: "eslint-fast",
		unit: "workers",
		...overrides,
	};
}

function options(overrides: Partial<LintCliOptions> = {}): LintCliOptions {
	return {
		agents: false,
		cache: true,
		concurrency: undefined,
		eslint: false,
		eslintArgs: NO_ESLINT_ARGS,
		filesFrom: undefined,
		fix: false,
		oxfmt: true,
		oxlint: false,
		oxlintArgs: [],
		oxlintTypeAware: true,
		paths: ["."],
		print: false,
		typeAware: undefined,
		...overrides,
	};
}

function baseContext(overrides: Partial<ComposeContext> = {}): ComposeContext {
	return {
		agentsFormatterPath: "/dist/formatter-agents.mjs",
		cacheLocation: ".eslintcache",
		ci: false,
		concurrency: "off",
		dirtyCount: 0,
		eslintLabel: "eslint",
		fix: false,
		heap: undefined,
		paths: ["."],
		typeAwareEnv: undefined,
		...overrides,
	};
}

function eslintChild(workers: WorkerDemand = demand()): EslintCommand {
	return {
		...composeEslintCommand(
			options(),
			baseContext({ concurrency: 4, eslintLabel: "fast", paths: ["src"] }),
		),
		workers,
	};
}

function concurrencyOf(command: ChildCommand): "off" | number | undefined {
	return command.bin === "eslint" ? command.request.options.concurrency : undefined;
}

function argsOf(command: ChildCommand): Array<string> {
	return command.bin === "eslint" ? [] : command.args;
}

describe(applyGrant, () => {
	it("should set the request's concurrency to the granted workers", ({ expect }) => {
		expect.assertions(2);

		const planned = eslintChild();
		const granted = applyGrant(planned, 3);

		expect(concurrencyOf(granted)).toBe(3);
		// Nothing else about the request changes.
		expect(granted).toStrictEqual({
			...planned,
			request: {
				...planned.request,
				options: { ...planned.request.options, concurrency: 3 },
			},
		});
	});

	it("should run ESLint on the main thread when one worker is granted", ({ expect }) => {
		expect.assertions(1);

		expect(concurrencyOf(applyGrant(eslintChild(), 1))).toBe("off");
	});

	it("should add the granted thread count to oxlint", ({ expect }) => {
		expect.assertions(1);

		const oxlint: EngineCommand = {
			args: ["--no-error-on-unmatched-pattern", "."],
			bin: "oxlint",
			env: {},
			label: "oxc",
			watchHeap: false,
			workers: demand({ pass: undefined, unit: "threads" }),
		};

		expect(argsOf(applyGrant(oxlint, 2))).toStrictEqual([
			"--threads",
			"2",
			"--no-error-on-unmatched-pattern",
			".",
		]);
	});
});

describe(createRunBudget, () => {
	it("should lease nothing for a child without a worker demand", async ({ expect }) => {
		expect.assertions(3);

		const { backend, record } = fakeBackend();
		const child: ChildCommand = { ...eslintChild(), workers: undefined };
		const lease = await createRunBudget(backend, "app").lease(child);

		expect(lease.command).toBe(child);
		expect(lease.grant).toBeUndefined();
		expect(record.requests).toStrictEqual([]);
	});

	it("should lease each child under its pass and project", async ({ expect }) => {
		expect.assertions(1);

		const { backend, record } = fakeBackend();
		await createRunBudget(backend, "packages/app").lease(eslintChild());

		expect(record.requests).toStrictEqual([
			{
				cost: { pass: "eslint-fast", project: "packages/app" },
				maxWorkers: 4,
				memoryPerWorker: 512 * MIB,
				minWorkers: 1,
			},
		]);
	});

	// oxlint's memory does not grow with its threads: most of it is the
	// type-aware backend. A cost learned per thread would scale a whole run's
	// peak by the thread count on the next lease.
	it("should lease a child with no cost pass without a cost or a report", async ({ expect }) => {
		expect.assertions(3);

		const { backend, record } = fakeBackend();
		const lease = await createRunBudget(backend, "app").lease(
			eslintChild(demand({ pass: undefined, unit: "threads" })),
		);
		lease.watch(4242);
		lease.release();

		expect(record.requests[0]).not.toHaveProperty("cost");
		expect(record.watched).toStrictEqual([]);
		expect(record.releases).toStrictEqual([undefined]);
	});

	it("should start the child with the workers the budget granted", async ({ expect }) => {
		expect.assertions(2);

		const { backend } = fakeBackend({ grant: () => 2 });
		const lease = await createRunBudget(backend, "app").lease(eslintChild());

		expect(concurrencyOf(lease.command)).toBe(2);
		expect(lease.grant).toBe("budget: 2 of 4 workers");
	});

	it("should release with the tree's peak memory", async ({ expect }) => {
		expect.assertions(2);

		const { backend, record } = fakeBackend();
		const lease = await createRunBudget(backend, "app").lease(eslintChild());
		lease.watch(4242);
		lease.release();

		expect(record.watched).toStrictEqual([4242]);
		// ESLint and oxlint run their workers as threads of one process, so the
		// biggest process is the whole child, not one worker: only the total
		// is reported.
		expect(record.releases).toStrictEqual([{ peakMemory: 900 * MIB }]);
	});

	it("should release with no report when the peak is unknown", async ({ expect }) => {
		expect.assertions(1);

		const { backend, record } = fakeBackend({
			peaks: { peakMemory: undefined, peakPerWorker: undefined },
		});
		const lease = await createRunBudget(backend, "app").lease(eslintChild());
		lease.watch(1);
		lease.release();

		expect(record.releases).toStrictEqual([undefined]);
	});

	it("should release with no report when the child never started", async ({ expect }) => {
		expect.assertions(2);

		const { backend, record } = fakeBackend();
		const lease = await createRunBudget(backend, "app").lease(eslintChild());
		lease.watch(undefined);
		lease.release();

		expect(record.watched).toStrictEqual([]);
		expect(record.releases).toStrictEqual([undefined]);
	});

	it("should release a lease with a job with how the child ended", async ({ expect }) => {
		expect.assertions(1);

		const { backend, record } = fakeBackend({ spawn: unusedSpawn });
		const passed = await createRunBudget(backend, "app").lease(eslintChild());
		passed.watch(4242);
		passed.release("passed");
		const failed = await createRunBudget(backend, "app").lease(eslintChild());
		failed.release("failed");

		expect(record.releases).toStrictEqual([
			{ end: "passed", peakMemory: 900 * MIB },
			{ end: "failed" },
		]);
	});

	// A lease without a job is version 0.2.1, which reads any report as a peak.
	it("should release a lease without a job with no end", async ({ expect }) => {
		expect.assertions(1);

		const { backend, record } = fakeBackend();
		const watched = await createRunBudget(backend, "app").lease(eslintChild());
		watched.watch(4242);
		watched.release("passed");
		const unwatched = await createRunBudget(backend, "app").lease(eslintChild());
		unwatched.release("failed");

		expect(record.releases).toStrictEqual([{ peakMemory: 900 * MIB }, undefined]);
	});

	it("should hand the child the spawn of its lease's job", async ({ expect }) => {
		expect.assertions(2);

		const withJob = await createRunBudget(
			fakeBackend({ spawn: unusedSpawn }).backend,
			"app",
		).lease(eslintChild());
		const withoutJob = await createRunBudget(fakeBackend().backend, "app").lease(eslintChild());

		expect(withJob.spawn).toBe(unusedSpawn);
		expect(withoutJob.spawn).toBeUndefined();
	});

	it("should release a lease only once", async ({ expect }) => {
		expect.assertions(1);

		const { backend, record } = fakeBackend();
		const lease = await createRunBudget(backend, "app").lease(eslintChild());
		lease.release();
		lease.release();

		expect(record.releases).toHaveLength(1);
	});

	it("should run the planned child when the budget fails to lease", async ({ expect }) => {
		expect.assertions(3);

		const { backend } = fakeBackend({ reject: new Error("ledger locked") });
		const lines: Array<string> = [];
		const child = eslintChild();
		const lease = await createRunBudget(backend, "app", (line) => {
			lines.push(line);
		}).lease(child);

		expect(lease.command).toBe(child);
		expect(lease.grant).toBeUndefined();
		expect(lines).toStrictEqual([
			"machine budget failed to lease (ledger locked); running unbudgeted",
		]);
	});

	it("should report no failure for a lease that ends after the budget closed", async ({
		expect,
	}) => {
		expect.assertions(2);

		const lines: Array<string> = [];
		const failed = Promise.withResolvers<JobLease>();
		const { backend } = fakeBackend();
		backend.budget.leaseAsync = async () => failed.promise;

		const budget = createRunBudget(backend, ".", (line) => {
			lines.push(line);
		});

		const pending = budget.lease(eslintChild());
		budget.close();
		failed.reject(new Error("database is not open"));
		const lease = await pending;

		expect(lease.grant).toBeUndefined();
		expect(lines).toStrictEqual([]);
	});

	it("should close the budget", ({ expect }) => {
		expect.assertions(1);

		const { backend, record } = fakeBackend();
		createRunBudget(backend, "app").close();

		expect(record.closed).toBe(1);
	});
});

describe(openRunBudget, () => {
	it("should run unbudgeted when the package cannot load", async ({ expect }) => {
		expect.assertions(2);

		const lines: Array<string> = [];
		const budget = await openRunBudget(
			process.cwd(),
			(line) => {
				lines.push(line);
			},
			async () => {
				throw new Error("Cannot find module");
			},
		);

		expect(budget).toBe(UNBUDGETED);
		expect(lines).toStrictEqual([
			"machine budget unavailable (Cannot find module); running unbudgeted",
		]);
	});

	it("should run unbudgeted when the budget cannot open", async ({ expect }) => {
		expect.assertions(1);

		const budget = await openRunBudget(
			process.cwd(),
			() => {},
			async () => {
				return {
					openMachineBudget: () => {
						throw new Error("no sqlite");
					},
					watchTree: () => {
						return {
							stop: () => ({ peakMemory: undefined, peakPerWorker: undefined }),
						};
					},
				};
			},
		);

		expect(budget).toBe(UNBUDGETED);
	});

	it("should open the budget at the workspace root and name the project", async ({ expect }) => {
		expect.assertions(3);

		const roots: Array<string> = [];
		const clients: Array<unknown> = [];
		const { backend, record } = fakeBackend();
		const cwd = path.resolve("test");
		const budget = await openRunBudget(
			cwd,
			() => {},
			async () => {
				return {
					openMachineBudget: ({ client, workspaceRoot }) => {
						roots.push(workspaceRoot);
						clients.push(client);
						return {
							...backend.budget,
							isShared: true,
							runCapWorkers: () => 0,
							tryLease: () => {},
						};
					},
					watchTree: backend.watchTree,
				};
			},
		);
		await budget.lease(eslintChild());

		expect(roots).toStrictEqual([process.cwd()]);
		expect(clients).toStrictEqual([BUDGET_CLIENT]);
		expect(record.requests[0]!.cost!.project).toBe("test");
	});
});

describe(joinOnFirstLease, () => {
	function counted(): { budget: RunBudget; joins: () => number; record: FakeRecord } {
		const { backend, record } = fakeBackend();
		let joins = 0;
		const budget = joinOnFirstLease(async () => {
			joins += 1;
			return createRunBudget(backend, ".");
		});
		return { budget, joins: () => joins, record };
	}

	it("should never join for a run that leases nothing", ({ expect }) => {
		expect.assertions(2);

		const { budget, joins, record } = counted();
		budget.close();

		expect(joins()).toBe(0);
		expect(record.closed).toBe(0);
	});

	it("should never join for a child without a worker demand", async ({ expect }) => {
		expect.assertions(2);

		const { budget, joins } = counted();
		const child = { ...eslintChild(), workers: undefined };
		const lease = await budget.lease(child);

		expect(lease.grant).toBeUndefined();
		expect(joins()).toBe(0);
	});

	it("should join once, at the first lease, and close what it joined", async ({ expect }) => {
		expect.assertions(3);

		const { budget, joins, record } = counted();
		await Promise.all([budget.lease(eslintChild()), budget.lease(eslintChild())]);
		budget.close();
		await Promise.resolve();

		expect(joins()).toBe(1);
		expect(record.requests).toHaveLength(2);
		expect(record.closed).toBe(1);
	});

	it("should lease nothing after the run closed", async ({ expect }) => {
		expect.assertions(2);

		const { budget, joins } = counted();
		budget.close();
		const lease = await budget.lease(eslintChild());

		expect(lease.grant).toBeUndefined();
		expect(joins()).toBe(0);
	});
});

describe("worker demands on composed children", () => {
	it("should ask for the planned ESLint workers under the pass's cost", ({ expect }) => {
		expect.assertions(1);

		const command = composeEslintCommand(
			options(),
			baseContext({ concurrency: 3, eslintLabel: "fast", typeAwareEnv: "off" }),
		);

		expect(command.workers).toStrictEqual({
			maxWorkers: 3,
			memoryPerWorkerMb: FAST_WORKER_MEMORY_MB,
			pass: "eslint-fast",
			unit: "workers",
		});
	});

	it("should ask for one worker when the plan runs ESLint on the main thread", ({ expect }) => {
		expect.assertions(1);

		const command = composeEslintCommand(options({ concurrency: "off" }), baseContext());

		expect(command.workers!.maxWorkers).toBe(1);
	});

	it("should count a program-building worker at its heap", ({ expect }) => {
		expect.assertions(2);

		const heap: PassHeap = { nodeOptions: undefined, note: "", watch: true };
		const command = composeEslintCommand(
			options(),
			baseContext({
				concurrency: 2,
				dirtyCount: 400,
				eslintLabel: "typed",
				heap,
				typeAwareEnv: "only",
			}),
		);

		expect(command.workers!.memoryPerWorkerMb).toBe(PROGRAM_WORKER_MEMORY_MB);
		expect(command.workers!.pass).toBe("eslint-typed:medium");
	});

	it.for([
		[1, "off", "small"],
		[50, "off", "small"],
		[51, "off", "medium"],
		[1500, 5, "medium"],
		[1505, 5, "large"],
	] as const)(
		"should learn %i files on %s workers under the %s program cost",
		([dirtyCount, concurrency, size], { expect }) => {
			expect.assertions(1);

			const heap: PassHeap = { nodeOptions: undefined, note: "", watch: true };
			const command = composeEslintCommand(
				options(),
				baseContext({
					concurrency,
					dirtyCount,
					eslintLabel: "typed",
					heap,
					typeAwareEnv: "only",
				}),
			);

			expect(command.workers!.pass).toBe(`eslint-typed:${size}`);
		},
	);

	it("should count each file past a medium worker's share", ({ expect }) => {
		expect.assertions(1);

		const heap: PassHeap = { nodeOptions: undefined, note: "", watch: true };
		const command = composeEslintCommand(
			options(),
			baseContext({ concurrency: 5, dirtyCount: 3200, eslintLabel: "eslint", heap }),
		);

		// 640 files per worker: 340 past the medium share.
		expect(command.workers).toStrictEqual({
			maxWorkers: 5,
			memoryPerWorkerMb: PROGRAM_WORKER_MEMORY_MB + Math.ceil(340 * PROGRAM_FILE_MEMORY_MB),
			pass: "eslint-full:large",
			unit: "workers",
		});
	});

	it("should learn a pass that builds no program under one cost", ({ expect }) => {
		expect.assertions(2);

		const command = composeEslintCommand(
			options(),
			baseContext({ concurrency: 2, dirtyCount: 3200, eslintLabel: "fast" }),
		);

		expect(command.workers!.memoryPerWorkerMb).toBe(FAST_WORKER_MEMORY_MB);
		expect(command.workers!.pass).toBe("eslint-fast");
	});

	it("should ask for oxlint's threads", ({ expect }) => {
		expect.assertions(1);

		const command = composeOxlintCommand(options(), {
			oxlintTypeAware: false,
			paths: ["."],
			threads: 4,
		});

		expect(command.workers).toStrictEqual({
			maxWorkers: 4,
			memoryPerWorkerMb: OXLINT_THREAD_MEMORY_MB,
			pass: undefined,
			unit: "threads",
		});
	});

	it("should pass oxlint its planned threads, which a grant rewrites", ({ expect }) => {
		expect.assertions(2);

		const command = composeOxlintCommand(options(), {
			oxlintTypeAware: false,
			paths: ["."],
			threads: 4,
		});

		// A child that runs without a lease keeps the planned count.
		expect(command.args.slice(0, 2)).toStrictEqual(["--threads", "4"]);
		expect(argsOf(applyGrant(command, 2))).toStrictEqual([
			"--threads",
			"2",
			"--no-error-on-unmatched-pattern",
			".",
		]);
	});

	it("should lease nothing for oxlint without a thread count", ({ expect }) => {
		expect.assertions(1);

		const command = composeOxlintCommand(options(), { oxlintTypeAware: false, paths: ["."] });

		expect(command.workers).toBeUndefined();
	});
});

describe(resolveOxlintThreads, () => {
	it("should give oxlint a quarter of the threads locally", ({ expect }) => {
		expect.assertions(2);

		expect(resolveOxlintThreads(options(), 16, false)).toBe(4);
		expect(resolveOxlintThreads(options(), 2, false)).toBe(1);
	});

	it("should give oxlint every thread in CI", ({ expect }) => {
		expect.assertions(1);

		expect(resolveOxlintThreads(options(), 16, true)).toBe(16);
	});

	it("should leave oxlint's threads to a user who sets them", ({ expect }) => {
		expect.assertions(2);

		expect(
			resolveOxlintThreads(options({ oxlintArgs: ["--threads", "2"] }), 16, false),
		).toBeUndefined();
		expect(
			resolveOxlintThreads(options({ oxlintArgs: ["--threads=2"] }), 16, false),
		).toBeUndefined();
	});
});

describe("leasing in execute", () => {
	function eslintFixture(onTestFinished: TestContext["onTestFinished"]): string {
		const directory = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-budget-")),
		);
		onTestFinished(() => {
			fs.rmSync(directory, { force: true, recursive: true });
		});

		writeFakeEslint(directory);
		return directory;
	}

	/**
	 * Record each spawn line, and keep the rest of stderr out of the report.
	 *
	 * @param onTestFinished - Restores stderr after the test.
	 * @param events - Where each spawn is recorded.
	 */
	function captureSpawns(
		onTestFinished: TestContext["onTestFinished"],
		events: Array<string>,
	): void {
		const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
			const match = /\[(\w+)\]\S* spawned/.exec(String(chunk));
			if (match !== null) {
				events.push(`spawn ${match[1]!}`);
			}

			return true;
		});
		onTestFinished(() => {
			spy.mockRestore();
		});
	}

	function child(label: ChildCommand["label"]): ChildCommand {
		return { ...eslintChild(), label };
	}

	function heldLease(command: ChildCommand, onRelease: ChildLease["release"]): ChildLease {
		return { command, grant: undefined, release: onRelease, watch: () => {} };
	}

	it("should spawn each child before it leases the next", async ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const directory = eslintFixture(onTestFinished);
		const events: Array<string> = [];
		captureSpawns(onTestFinished, events);
		const budget: RunBudget = {
			close: () => {},
			lease: async (command) => {
				events.push(`lease ${command.label}`);
				return heldLease(command, () => {});
			},
		};

		const code = await execute([child("fast"), child("typed")], directory, false, { budget });

		expect(code).toBe(0);
		expect(events).toStrictEqual(["lease fast", "spawn fast", "lease typed", "spawn typed"]);
	}, 15_000);

	it.for([true, false])(
		"should start the child through its lease's job (sequential: %s)",
		{ timeout: 15_000 },
		async (sequential, { expect, onTestFinished }) => {
			expect.assertions(3);

			const directory = eslintFixture(onTestFinished);
			captureSpawns(onTestFinished, []);
			const started: Array<LeasedCommand> = [];
			const ends: Array<string | undefined> = [];
			const budget: RunBudget = {
				close: () => {},
				lease: async (command) => {
					return {
						...heldLease(command, (end) => {
							ends.push(end);
						}),
						spawn: (leased) => {
							started.push(leased);
							return spawn(leased.command, leased.args, { ...leased.options });
						},
					};
				},
			};

			const code = await execute([child("typed")], directory, sequential, { budget });

			expect(code).toBe(0);
			expect(started).toMatchObject([
				{ command: process.execPath, options: { cwd: directory } },
			]);
			// A lease keeps only its first release.
			expect(ends[0]).toBe("passed");
		},
	);

	it.for([true, false])(
		"should give up a pending lease on cancel and return a late grant (sequential: %s)",
		{ timeout: 15_000 },
		async (sequential, { expect, onTestFinished }) => {
			expect.assertions(2);

			const directory = eslintFixture(onTestFinished);
			const events: Array<string> = [];
			captureSpawns(onTestFinished, events);
			onTestFinished(resetCancellation);
			const asked = Promise.withResolvers<ChildCommand>();
			const granted = Promise.withResolvers<ChildLease>();
			const released = Promise.withResolvers<void>();
			const budget: RunBudget = {
				close: () => {},
				lease: async (command) => {
					asked.resolve(command);
					return granted.promise;
				},
			};

			const run = execute([child("typed")], directory, sequential, { budget });
			// The run listens for a cancel before it asks for the lease.
			const command = await asked.promise;
			process.emit("SIGINT", "SIGINT");
			const code = await run;
			granted.resolve(
				heldLease(command, () => {
					released.resolve();
				}),
			);
			await released.promise;

			expect(code).toBe(128 + os.constants.signals.SIGINT);
			expect(events).toStrictEqual([]);
		},
	);
});
