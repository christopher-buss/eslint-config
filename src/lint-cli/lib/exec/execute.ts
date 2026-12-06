import ansis from "ansis";
import type { FlowController } from "concurrently";
import {
	createConcurrently,
	KillOnSignal,
	LogError,
	LogExit,
	Logger,
	LogOutput,
} from "concurrently";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { Writable } from "node:stream";

import type { ChildCommand, EslintCommand, ToolLabel } from "../cli/types.ts";
import { configChildEnvironment } from "../context.ts";
import { HEAP_ENV } from "../plan/heap.ts";
import type { EslintOutcome, EslintWorkerReply, EslintWorkerRequest } from "../report/protocol.ts";
import { isWorkerReply } from "../report/protocol.ts";
import type { ChildEnd, ChildLease, RunBudget } from "./budget.ts";
import { UNBUDGETED } from "./budget.ts";
import { resolveBootstrap, resolveEslintWorker, resolveLocalBin } from "./resolve.ts";

/**
 * Receives what an ESLint child came back with, once it has exited. The
 * runner, not the child, reports ESLint's results and decides its exit code.
 */
export type EslintSink = (outcome: EslintOutcome) => void;

/** What a run hands every group of children it executes. */
export interface ExecuteSettings {
	/** The run's machine budget; nothing is leased when omitted. */
	budget?: RunBudget;
	/** Receives each ESLint child's outcome; discarded when omitted. */
	sink?: EslintSink;
}

/**
 * A sink that appends each ESLint outcome to a list.
 *
 * @param outcomes - The list to fill.
 * @returns The sink.
 */
export function collectOutcomes(outcomes: Array<EslintOutcome>): EslintSink {
	return (outcome) => {
		outcomes.push(outcome);
	};
}

/**
 * What V8 writes when a heap fills: `ERR_WORKER_OUT_OF_MEMORY` from a worker,
 * `JavaScript heap out of memory` from the main thread.
 */
const OUT_OF_MEMORY = /ERR_WORKER_OUT_OF_MEMORY|heap out of memory/;

/** Characters kept between stderr chunks, so a split marker still matches. */
const OUT_OF_MEMORY_TAIL = 64;

/** The signals that cancel a run, matching `concurrently`'s `KillOnSignal`. */
const CANCEL_SIGNALS = ["SIGHUP", "SIGINT", "SIGTERM"] as const;

/**
 * The first cancelling signal received while this run's children were running.
 * Shared across `execute` calls on purpose: a run is a sequence of them (three
 * for a `--fix` run), and once the user has cancelled one of them none of
 * the rest may start. {@link resetCancellation} Scopes it to one run.
 */
let cancelledBy: NodeJS.Signals | undefined;

/** Called once, when the run is cancelled: each gives up a pending lease. */
const onCancel = new Set<() => void>();

/** A group of children, each spawned as soon as its lease is granted. */
interface LaunchedGroup {
	/** Settles with the group's exit code once every child has exited. */
	done: Promise<number>;
	/** Settles once every child has spawned, or the run was cancelled. */
	spawned: Promise<void>;
}

/**
 * Forget any cancellation recorded by an earlier run in this process. Called
 * as a run starts, so a second `runLint` in the same process is not refused
 * for a signal the first one received.
 */
export function resetCancellation(): void {
	cancelledBy = undefined;
	onCancel.clear();
}

/** Prefix colour per child label for `concurrently`; kept visually distinct. */
export const PREFIX_COLOR: Record<ToolLabel, "blue" | "cyan" | "magenta" | "yellow"> = {
	eslint: "blue",
	fast: "blue",
	oxc: "magenta",
	oxfmt: "yellow",
	typed: "cyan",
};

/** An output stream whose writes are withheld until it is released. */
interface HeldOutput {
	/** Flush what was withheld and let every later write through. */
	release: () => void;
	/** The stream to hand `concurrently`. */
	stream: Writable;
}

/** Where a child runs, what holds it, and where an ESLint outcome goes. */
interface ChildLaunch {
	/** The working directory. */
	cwd: string;
	/** The child's lease, held until it ends. */
	lease: ChildLease;
	/** Receives an ESLint child's outcome. */
	sink: EslintSink;
}

/**
 * The hint printed after a program-building child ran out of heap, below the
 * engine's own stack trace.
 *
 * @param label - The child's label.
 * @returns One stderr line.
 */
export function outOfMemoryHint(label: ToolLabel): string {
	return (
		`isentinel-lint: the ${label} ESLint pass ran out of memory. Set ${HEAP_ENV}=<mb> ` +
		"to give each worker more heap; the runner starts fewer workers to keep them in budget.\n"
	);
}

/**
 * Run the composed children and aggregate their exit codes.
 *
 * Sequential when the caller asks for it: a lone child gains nothing from the
 * concurrently harness, and the writers of a `--fix` run (the oxlint child,
 * and later the one ESLint child that fixes) are each spawned on their own so
 * nothing is reading a file while one of them rewrites it. Otherwise the
 * children run side by side (see {@link launchGroup}). Either way all of them
 * run to completion: an ordinary lint failure in one no longer kills its
 * siblings, so the user keeps every result. The returned code is non-zero when
 * any child exited non-zero.
 *
 * Each child leases its workers from `budget` just before it spawns, and gives
 * them back when it exits.
 *
 * An ESLint child's exit code never counts here: what it came back with goes
 * to `sink`, and the runner decides ESLint's exit code from that.
 *
 * @param commands - The child commands to run.
 * @param cwd - The working directory.
 * @param sequential - Whether to run the children one at a time.
 * @param settings - The run's machine budget and ESLint sink.
 * @returns The aggregated exit code.
 */
export async function execute(
	commands: Array<ChildCommand>,
	cwd: string,
	sequential: boolean,
	{ budget = UNBUDGETED, sink = discardOutcome }: ExecuteSettings = {},
): Promise<number> {
	const code = await (sequential
		? runSequential(commands, cwd, budget, sink)
		: launchGroup(commands, cwd, { budget, sink }).done);
	return cancelledCode() ?? code;
}

/**
 * Run a staged set of children: spawn `commands` now, then resolve the rest and
 * spawn those too, all of them concurrent. `resolveDeferred` is the expensive
 * planning step (the TypeScript builder) that the eager children exist to run
 * alongside — it blocks this process, but they are already OS processes and
 * keep linting throughout.
 *
 * The deferred children go into their own `concurrently` group, because a group
 * spawns every command the moment it is created. Their output is withheld until
 * the eager group has flushed: `group: true` orders output by declaration and
 * the deferred children are declared last, so this reproduces the ordering an
 * unstaged run would have had rather than letting two lint reports interleave.
 *
 * As with {@link execute}, every child runs to completion and the returned code
 * is non-zero when any of them exited non-zero.
 *
 * @param commands - The children to spawn immediately.
 * @param cwd - The working directory.
 * @param resolveDeferred - Plans the remaining children; called once, after the
 *   eager ones have spawned. May return an empty list.
 * @param settings - The run's machine budget and ESLint sink.
 * @returns The aggregated exit code.
 */
export async function executeStaged(
	commands: Array<ChildCommand>,
	cwd: string,
	resolveDeferred: () => Array<ChildCommand>,
	{ budget = UNBUDGETED, sink = discardOutcome }: ExecuteSettings = {},
): Promise<number> {
	// The eager children must be spawned before the builder behind
	// `resolveDeferred` blocks the event loop.
	const eager = launchGroup(commands, cwd, { budget, sink });
	await eager.spawned;
	const deferred = resolveDeferred();

	// The builder behind `resolveDeferred` blocks the event loop, so a Ctrl+C
	// pressed during it is only dispatched now. Let it land before deciding
	// whether to start anything more.
	await new Promise((resolve) => {
		setImmediate(resolve);
	});
	if (cancelledBy !== undefined || deferred.length === 0) {
		// Awaited before the check: `KillOnSignal` reports a SIGINT-killed group
		// as a success, so only the recorded signal can make the run fail.
		const eagerCode = await eager.done;
		return cancelledCode() ?? eagerCode;
	}

	const held = createHeldOutput();
	const later = launchGroup(deferred, cwd, { budget, sink }, held.stream);

	const eagerCode = await eager.done;
	held.release();
	const deferredCode = await later.done;

	return cancelledCode() ?? (eagerCode === 0 ? deferredCode : eagerCode);
}

/**
 * Record a cancelling signal for as long as children are running, and hand it
 * to `onSignal`. Listening at all replaces Node's default of exiting on the
 * signal, which is what lets the children be stopped and reaped first rather
 * than orphaned.
 *
 * @param onSignal - Forwards the signal to the running children; omitted when
 *   something else (`concurrently`'s `KillOnSignal`) already does.
 * @returns Removes the listeners.
 */
function trackCancellation(onSignal?: (signal: NodeJS.Signals) => void): () => void {
	function listener(signal: NodeJS.Signals): void {
		cancelledBy ??= signal;
		for (const giveUp of onCancel) {
			giveUp();
		}

		onCancel.clear();
		onSignal?.(signal);
	}

	for (const signal of CANCEL_SIGNALS) {
		process.on(signal, listener);
	}

	return () => {
		for (const signal of CANCEL_SIGNALS) {
			process.off(signal, listener);
		}
	};
}

/**
 * Lease a child's workers, unless the run is cancelled first.
 *
 * The budget waits until the machine has room and cannot be stopped, so a
 * cancel gives up the wait instead: the child never starts, and a lease
 * granted later is given back at once. Listening for the cancel while waiting
 * also keeps Node from exiting on the signal before the run reports it.
 *
 * @param command - The child to lease for.
 * @param budget - The run's machine budget.
 * @returns The lease, or `undefined` when the run was cancelled.
 */
async function leaseUnlessCancelled(
	command: ChildCommand,
	budget: RunBudget,
): Promise<ChildLease | undefined> {
	if (cancelledBy !== undefined) {
		return undefined;
	}

	const stopTracking = trackCancellation();
	try {
		return await new Promise<ChildLease | undefined>((resolve, reject) => {
			let isAbandoned = false;
			function abandon(): void {
				isAbandoned = true;
				resolve(undefined);
			}

			onCancel.add(abandon);
			budget
				.lease(command)
				.then((lease) => {
					onCancel.delete(abandon);
					if (isAbandoned || cancelledBy !== undefined) {
						lease.release();
						resolve(undefined);
						return;
					}

					resolve(lease);
				})
				.catch((err: unknown) => {
					onCancel.delete(abandon);
					reject(err instanceof Error ? err : new Error(String(err)));
				});
		});
	} finally {
		stopTracking();
	}
}

/**
 * Announce a child on stderr once it has been spawned. `concurrently` groups
 * child output, so a slow child holds back everything declared after it and the
 * terminal looks idle until the first one exits; these lines are the only
 * signal that the run is alive. They go to stderr so they never contaminate a
 * piped report.
 *
 * @param command - The child that was spawned.
 * @param grant - What the machine budget granted it, when it holds a lease.
 */
function announce(command: ChildCommand, grant: string | undefined): void {
	const prefix = ansis[PREFIX_COLOR[command.label]](`[${command.label}]`);
	const granted = grant === undefined ? "" : ` (${grant})`;
	process.stderr.write(`${prefix} spawned ${command.bin}${granted}\n`);
}

function childEnd(code: null | number, signal: NodeJS.Signals | null): ChildEnd {
	if (cancelledBy !== undefined || signal !== null) {
		return "killed";
	}

	return code === 0 ? "passed" : "failed";
}

/**
 * Tie a lease to the child it was taken for: measure the child from its spawn,
 * and give the lease back, with how the child ended, when it exits or fails to
 * start.
 *
 * @param child - The spawned child.
 * @param lease - Its lease.
 * @param endOf - Tells how the child ended from its exit.
 */
function holdLease(
	child: ChildProcess,
	lease: ChildLease,
	endOf: (code: null | number, signal: NodeJS.Signals | null) => ChildEnd = childEnd,
): void {
	lease.watch(child.pid);
	child.once("error", () => {
		lease.release("failed");
	});
	child.once("close", (code, signal) => {
		lease.release(endOf(code, signal));
	});
}

/**
 * How an ESLint worker ended, from its reply rather than its exit code: the
 * worker exits 0 whenever ESLint linted, so a reply with errors is a failed
 * lint, as ESLint's own CLI exits 1 on it.
 *
 * @param reply - What the worker replied, if anything.
 * @param code - Its exit code.
 * @param signal - The signal that ended it.
 * @returns How it ended.
 */
function eslintEnd(
	reply: EslintWorkerReply | undefined,
	code: null | number,
	signal: NodeJS.Signals | null,
): ChildEnd {
	const end = childEnd(code, signal);
	if (end === "killed" || reply?.kind !== "results") {
		return end === "passed" ? "failed" : end;
	}

	return reply.results.some((result) => result.errorCount > 0) ? "failed" : "passed";
}

/**
 * Spawn a child inside its lease's job when the lease gives one, or here.
 *
 * @param lease - The lease that may start the child in its job.
 * @param args - The arguments to `node`.
 * @param options - Spawn options, with the stdio the child needs.
 * @returns The spawned child.
 */
function spawnLeased(lease: ChildLease, args: Array<string>, options: SpawnOptions): ChildProcess {
	const { cwd, env, stdio, windowsHide } = options;
	return (
		lease.spawn?.({
			args,
			command: process.execPath,
			options: { cwd, env, stdio, windowsHide },
		}) ?? spawn(process.execPath, args, options)
	);
}

/**
 * Spawn the ESLint worker and send it its request over IPC.
 *
 * The OS command line is always `node <worker>`, with no shell, so its length
 * does not depend on the file list. The worker replies once over the same
 * channel; the reply, or `died` when the worker exited without one, goes to
 * `sink` once it has exited. Its stdout and stderr are handled as the caller
 * asked: config warnings and an out-of-memory report stay visible.
 *
 * @param command - The ESLint child.
 * @param options - Spawn options (cwd, env, stdout/stderr handling).
 * @param launch - The directory ESLint lints from, the lease and the sink.
 * @returns The spawned worker.
 */
function launchEslintWorker(
	command: EslintCommand,
	options: SpawnOptions,
	{ cwd, lease, sink }: ChildLaunch,
): ChildProcess {
	const stdio = Array.isArray(options.stdio) ? options.stdio : [];
	const child = spawnLeased(lease, [resolveEslintWorker()], {
		...options,
		shell: false,
		stdio: ["ignore", stdio[1] ?? "inherit", stdio[2] ?? "inherit", "ipc"],
	});

	let reply: EslintWorkerReply | undefined;
	let isSettled = false;
	function settle(): void {
		if (isSettled) {
			return;
		}

		isSettled = true;
		sink(reply ?? { kind: "died" });
	}

	child.on("message", (message: unknown) => {
		if (isWorkerReply(message)) {
			reply = message;
		}
	});
	child.once("error", settle);
	child.once("close", settle);
	holdLease(child, lease, (code, signal) => eslintEnd(reply, code, signal));

	const request: EslintWorkerRequest = { ...command.request, cwd: path.resolve(cwd) };
	child.send(request, () => {
		// A worker that died before reading its request (killed, or failing at
		// startup) closes the channel. Its close reports that, so the send
		// error is not a second failure.
	});
	return child;
}

/**
 * Spawn an engine child through the bootstrap and stream it its arguments.
 *
 * The OS command line is always `node <bootstrap> <bin>`, with no shell, so its
 * length does not depend on the file list and no path is ever interpreted by a
 * shell. The complete argument list follows as JSON on the child's stdin,
 * which is why stdin is always a pipe here whatever the caller asked for.
 *
 * A lease with a job starts the child inside it, under the job's processor
 * mask; without one, the child is spawned here.
 *
 * @param bin - The engine's resolved bin.
 * @param args - The engine's arguments.
 * @param options - Spawn options (cwd, env, stdout/stderr handling).
 * @param lease - The child's lease, held until it ends.
 * @returns The spawned child.
 */
function launchEngine(
	bin: string,
	args: Array<string>,
	options: SpawnOptions,
	lease: ChildLease,
): ChildProcess {
	const stdio = Array.isArray(options.stdio) ? options.stdio : [];
	const child = spawnLeased(lease, [resolveBootstrap(), bin], {
		...options,
		shell: false,
		stdio: ["pipe", stdio[1] ?? "inherit", stdio[2] ?? "inherit"],
	});
	holdLease(child, lease);

	// A child that dies before reading its arguments (killed, or failing at
	// startup) breaks this pipe. Its exit status already reports that, so the
	// write error is not a second failure and must not crash the runner.
	child.stdin?.on("error", () => {
		// Deliberately ignored; see above.
	});
	child.stdin?.end(JSON.stringify(args));
	return child;
}

/**
 * Spawn a child: an ESLint child as the ESLint worker, any other through the
 * bootstrap.
 *
 * @param command - The child to spawn.
 * @param options - Spawn options (cwd, env, stdout/stderr handling).
 * @param launch - The working directory, the lease and the ESLint sink.
 * @returns The spawned child.
 */
function launchChild(
	command: ChildCommand,
	options: SpawnOptions,
	launch: ChildLaunch,
): ChildProcess {
	return command.bin === "eslint"
		? launchEslintWorker(command, options, launch)
		: launchEngine(
				resolveLocalBin(command.bin, launch.cwd),
				command.args,
				options,
				launch.lease,
			);
}

/**
 * Kill a group's children and stop it spawning more when its output stream
 * fails — typically `EPIPE` once the reader of a piped report (`| head`) has
 * gone. Mirrors `concurrently`'s own `OutputErrorHandler`, which its package
 * exports do not expose.
 *
 * @param outputStream - The stream the run's output ends in: stdout, also for
 *   a group whose output is held.
 * @param abortController - Aborts the group.
 * @returns The flow controller.
 */
function killOnOutputError(
	outputStream: Writable,
	abortController: AbortController,
): FlowController {
	return {
		handle: (commands) => {
			function onError(): void {
				for (const command of commands) {
					command.kill();
				}

				abortController.abort();
			}

			outputStream.on("error", onError);
			return {
				commands,
				onFinish: () => {
					outputStream.off("error", onError);
				},
			};
		},
	};
}

/**
 * Watch a child's stderr for V8's out-of-memory report. Reads alongside
 * whatever else consumes the stream, and never alters it.
 *
 * @param child - The spawned child.
 * @param onExhausted - Called once, when the report is seen.
 */
function watchOutOfMemory(child: ChildProcess, onExhausted: () => void): void {
	let tail = "";
	let seen = false;
	child.stderr?.on("data", (chunk: unknown) => {
		if (seen) {
			return;
		}

		const text = tail + String(chunk);
		if (OUT_OF_MEMORY.test(text)) {
			seen = true;
			onExhausted();
			return;
		}

		tail = text.slice(-OUT_OF_MEMORY_TAIL);
	});
}

/**
 * The exit code a child contributes to its group. An ESLint child never sets
 * it: the runner decides ESLint's exit code from the report.
 *
 * @param command - The child that exited.
 * @param code - The code the child exited with.
 * @returns `code`, or 0 for an ESLint child.
 */
function childExitCode(command: ChildCommand, code: number): number {
	return command.bin === "eslint" ? 0 : code;
}

/**
 * Start one leased child as a `concurrently` group and announce it. An
 * ordinary lint failure in one child never kills its siblings: each runs to
 * the end so the user keeps every result. The resolved code is non-zero when
 * the child exited non-zero; the promise never rejects.
 *
 * Built on `concurrently`'s core rather than its default export, because the
 * wrapper always launches a command *string* through a shell (`cmd.exe` on
 * Windows), and that string would have to carry every lint target. Here the
 * group's spawner launches the child directly, as the ESLint worker or through
 * the bootstrap (see {@link launchChild}); the command string is only the
 * label `concurrently` logs. The controllers are the ones the wrapper wires
 * that do anything under the options this runner always used — output and
 * error logging, exit lines, signal forwarding and the broken-output-pipe
 * guard — and nothing else.
 *
 * The lease is given back by the time the group settles, also when the child
 * never spawned.
 *
 * @param lease - The leased child to run.
 * @param cwd - The working directory.
 * @param sink - Receives an ESLint child's outcome.
 * @param outputStream - Where the group writes its child output; defaults to
 *   stdout. A child that must wait its turn gets a held stream (see
 *   {@link createHeldOutput}).
 * @returns The child's exit code, as 0 or 1; always 0 for an ESLint child,
 *   whose outcome goes to `sink`.
 */
async function runGroup(
	lease: ChildLease,
	cwd: string,
	sink: EslintSink,
	outputStream: Writable = process.stdout,
): Promise<number> {
	if (cancelledBy !== undefined) {
		lease.release();
		return 0;
	}

	const { command } = lease;
	const logger = new Logger({});
	const exhausted = new Set<ToolLabel>();
	const abortController = new AbortController();
	const stopTracking = trackCancellation();
	const { result } = createConcurrently(
		[
			{
				name: command.label,
				// `concurrently` prints this on the exit line, so it is the
				// engine and never its arguments, however many files the child
				// lints.
				command: command.bin,
				env: { ...configChildEnvironment(process.env), ...command.env },
				prefixColor: PREFIX_COLOR[command.label],
			},
		],
		{
			abortSignal: abortController.signal,
			controllers: [
				new LogError({ logger }),
				new LogOutput({ logger }),
				new LogExit({ logger }),
				// oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment -- `process` is an `EventEmitter` at runtime; `@types/node` types it as an interface that extends the class.
				new KillOnSignal({ abortController, process }),
				killOnOutputError(process.stdout, abortController),
			],
			cwd,
			group: true,
			logger,
			outputStream,
			spawn: (_name, options) => {
				const child = launchChild(command, options, { cwd, lease, sink });
				if (command.watchHeap) {
					watchOutOfMemory(child, () => {
						exhausted.add(command.label);
					});
				}

				return child;
			},
		},
	);

	// `concurrently` starts the child synchronously before returning (no
	// `maxProcesses` cap), so this line reports a real spawn rather than intent.
	// Everything above runs before this function's first `await`, which is what
	// lets a staged caller keep working while the child it just started lints.
	announce(command, lease.grant);

	try {
		await result;
		return 0;
	} catch {
		// The promise rejects when the child exited non-zero.
		return childExitCode(command, 1);
	} finally {
		stopTracking();
		lease.release();
		for (const label of exhausted) {
			process.stderr.write(outOfMemoryHint(label));
		}
	}
}

/**
 * A stream that swallows writes into memory until {@link HeldOutput.release} is
 * called, then replays them to `target` and passes everything after them
 * straight through.
 *
 * `concurrently` writes child output to whichever stream it is given, on its
 * own schedule; this is the only handle on *when* that output surfaces, which a
 * group started late needs so it cannot cut into a group started
 * early.
 *
 * @param target - Where the output goes once released; defaults to stdout.
 * @returns The stream and its release trigger.
 */
function createHeldOutput(target: Writable = process.stdout): HeldOutput {
	const withheld: Array<string> = [];
	let released = false;

	const stream = new Writable({
		decodeStrings: false,
		write(chunk: unknown, _encoding, callback) {
			const text = String(chunk);
			if (released) {
				target.write(text);
			} else {
				withheld.push(text);
			}

			callback();
		},
	});

	return {
		release: () => {
			released = true;
			for (const text of withheld) {
				target.write(text);
			}

			withheld.length = 0;
		},
		stream,
	};
}

/**
 * Resolve the bin of every engine child, which throws a `CliError` for a
 * missing engine. ESLint children run as the ESLint worker and need none.
 *
 * @param commands - The children about to run.
 * @param cwd - The working directory.
 */
function resolveEngineBins(commands: Array<ChildCommand>, cwd: string): void {
	for (const command of commands) {
		if (command.bin !== "eslint") {
			resolveLocalBin(command.bin, cwd);
		}
	}
}

/**
 * Start a group of children, one at a time in run order: lease a child's
 * workers, spawn it, then lease the next. A child never holds a lease while it
 * waits for another one, so a full machine slows the group down but cannot
 * stall it on workers that it holds itself.
 *
 * Each child runs as its own `concurrently` group, because a group spawns all
 * of its children at once. A child's output is withheld until every child
 * before it has exited and flushed, so the output keeps the run order, as one
 * group with `group: true` gave it.
 *
 * @param commands - The children to run.
 * @param cwd - The working directory.
 * @param run - The run's machine budget, and where ESLint outcomes go.
 * @param run.budget - The run's machine budget.
 * @param run.sink - Receives each ESLint child's outcome.
 * @param outputStream - Where the children write their output.
 * @returns The group, to wait for its spawns and its exit.
 */
function launchGroup(
	commands: Array<ChildCommand>,
	cwd: string,
	{ budget, sink }: { budget: RunBudget; sink: EslintSink },
	outputStream: Writable = process.stdout,
): LaunchedGroup {
	// Resolve every engine bin before anything spawns, so a missing engine is
	// a CliError up front rather than a failure after the first child started.
	resolveEngineBins(commands, cwd);
	const runs: Array<Promise<number>> = [];
	let flushed: Promise<unknown> = Promise.resolve();

	const spawned = (async () => {
		for (const command of commands) {
			const lease = await leaseUnlessCancelled(command, budget);
			if (lease === undefined) {
				break;
			}

			if (runs.length === 0) {
				const run = runGroup(lease, cwd, sink, outputStream);
				runs.push(run);
				flushed = run;
				continue;
			}

			const held = createHeldOutput(outputStream);
			const run = runGroup(lease, cwd, sink, held.stream);
			runs.push(run);
			flushed = flushed.then(async () => {
				held.release();
				return run;
			});
		}
	})();

	const done = spawned.then(async () => {
		await flushed;
		const codes = await Promise.all(runs);
		return codes.some((code) => code !== 0) ? 1 : 0;
	});

	return { done, spawned };
}

function signalExitCode(signal: NodeJS.Signals): number {
	return 128 + os.constants.signals[signal];
}

/**
 * The exit code for a cancelled run (`128 + signal number`, as a shell reports
 * it), or `undefined` when nothing cancelled it.
 *
 * @returns The exit code, when cancelled.
 */
function cancelledCode(): number | undefined {
	return cancelledBy === undefined ? undefined : signalExitCode(cancelledBy);
}

function discardOutcome(): void {
	// Nothing collects the outcomes of this run's ESLint children.
}

async function spawnChild(
	planned: ChildCommand,
	cwd: string,
	budget: RunBudget,
	sink: EslintSink,
): Promise<number> {
	resolveEngineBins([planned], cwd);
	const lease = await leaseUnlessCancelled(planned, budget);
	if (lease === undefined) {
		// Cancelled while waiting: `execute` reports the signal's code.
		return 0;
	}

	const { command } = lease;
	// A watched child's stderr is piped so it can be read, and forwarded as is.
	const watched = command.watchHeap;
	let exhausted = false;
	return new Promise((resolve) => {
		const child = launchChild(
			command,
			{
				cwd,
				env: { ...process.env, ...configChildEnvironment(process.env), ...command.env },
				stdio: ["inherit", "inherit", watched ? "pipe" : "inherit"],
			},
			{ cwd, lease, sink },
		);
		if (watched) {
			child.stderr?.on("data", (chunk: Uint8Array) => {
				process.stderr.write(chunk);
			});
			watchOutOfMemory(child, () => {
				exhausted = true;
			});
		}

		announce(command, lease.grant);
		const stopTracking = trackCancellation((signal) => {
			child.kill(signal);
		});
		child.on("error", () => {
			stopTracking();
			resolve(childExitCode(command, 1));
		});
		child.on("close", (code, signal) => {
			stopTracking();
			if (exhausted) {
				process.stderr.write(outOfMemoryHint(command.label));
			}

			resolve(childExitCode(command, code ?? (signal === null ? 1 : signalExitCode(signal))));
		});
	});
}

async function runSequential(
	commands: Array<ChildCommand>,
	cwd: string,
	budget: RunBudget,
	sink: EslintSink,
): Promise<number> {
	let exitCode = 0;
	for (const command of commands) {
		if (cancelledBy !== undefined) {
			break;
		}

		const code = await spawnChild(command, cwd, budget, sink);
		if (code !== 0) {
			exitCode = code;
		}
	}

	return exitCode;
}
