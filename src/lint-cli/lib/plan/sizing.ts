// cspell:words lintable typeaware
import type { ESLint } from "eslint";
import fs from "node:fs";
import path from "node:path";

import { cacheFileFor } from "../cache/constants.ts";
import type { CachedVerdict, DirtyCache } from "../cache/entries.ts";
import { isCacheStale, normalizePath, openCache } from "../cache/entries.ts";
import { applyTypeAwareInvalidation } from "../cache/invalidation.ts";
import type { LintCliOptions } from "../cli/types.ts";
import type { RunContext } from "../context.ts";
import type { RepositoryFiles } from "../files/collect.ts";
import { hasBuilderState } from "../typescript/affected.ts";
import type { WorkerLimits } from "./concurrency.ts";
import { computeWorkerCount } from "./concurrency.ts";
import type { HeapBudget, PassHeap } from "./heap.ts";
import { capWorkersForHeap, planPassHeap } from "./heap.ts";
import type { PassDescriptor } from "./passes.ts";
import { buildsProgram, FAST_PASS, maxWorkersFor, TYPED_PASS } from "./passes.ts";

/** The stderr notice emitted when the type-aware pass is skipped. */
export const TYPED_SKIP_NOTICE =
	"isentinel-lint: skipping the type-aware ESLint pass; no type-relevant files " +
	"changed since the last run.\n";

/** One planned ESLint pass: its descriptor, sizing and run/skip decision. */
export interface PassPlan {
	/**
	 * The pass's resolved cache file name for this run: its base name plus the
	 * config-variant key.
	 */
	cacheFile: string;
	/** The concurrency resolved for the pass. */
	concurrency: "off" | number;
	/** The pass descriptor (cache base name, label, type-aware env, sizing). */
	descriptor: PassDescriptor;
	/**
	 * The number of files the pass was sized for: its dirty count, or the
	 * conservative count when a target is outside the working directory, never
	 * below the dirty count.
	 */
	dirtyCount: number;
	/**
	 * The heap the pass's child runs with. `undefined` for a pass that builds
	 * no TypeScript program, which never gets one.
	 */
	heap: PassHeap | undefined;
	/**
	 * The cached results a skipped pass replays in place of running ESLint:
	 * every target file whose stored result carries a message. `undefined` for
	 * a pass that runs.
	 */
	replay: Array<ESLint.LintResult> | undefined;
	/** Whether the pass runs; false when auto-skipped. */
	shouldRun: boolean;
	/** The stderr notice to emit when skipped, else undefined. */
	skipReason: string | undefined;
	/**
	 * What a skipped pass's cache holds on every file it would lint, before the
	 * ignore filter: its vote on the run's unused-directive reports (see
	 * `CachedVerdict`). `undefined` for a pass that runs.
	 */
	verdict: CachedVerdict | undefined;
}

/**
 * What sizing needs beyond the run context: the file lists to count, the
 * resolved worker limits, and the up-front bust results the count depends on.
 */
export interface SizingInputs {
	/**
	 * The cache files this run deleted up front (absolute paths), from the hash
	 * busts and the stale sweep alike. A pass whose cache is in here counts
	 * every file as dirty and skips the builder — everything re-lints anyway.
	 */
	clearedCaches: ReadonlySet<string>;
	/** The lint-target lists, already filtered of ESLint-ignored files. */
	files: RepositoryFiles;
	/** The heap budget the program-building passes are sized against. */
	heap: HeapBudget;
	/** The resolved worker limits. */
	limits: WorkerLimits;
	/**
	 * Whether the run selected more than one pass, which is what lets the fast
	 * pass auto-skip (see `mayAutoSkip`). Carried here rather than derived from
	 * the descriptor list because staging sizes the passes in two calls: the
	 * typed pass is sized alone, after its siblings have spawned, and would
	 * otherwise read as the only pass of the run.
	 */
	multiPass: boolean;
	/** The newest cache-bust mtime (see `maxMtimeMs`). */
	newestBustMtime: number | undefined;
	/** The parsed CLI options. */
	options: LintCliOptions;
	/**
	 * The lint-target lists before the ignore filter. The filter reads the
	 * root config alone, so it drops a file ESLint lints under a nested
	 * config; a skipped pass still votes on such a file (see `verdict`).
	 */
	unfilteredFiles: RepositoryFiles;
}

/** Everything one pass is sized against. */
interface SizePassContext extends SizingInputs {
	/** The run context. */
	run: RunContext;
}

/** A pass's dirty count, plus the cache handle it was read from. */
interface DirtyCount {
	/** The loaded cache, when one was read and is still on disk. */
	cache: DirtyCache | undefined;
	/** The number of dirty files. */
	count: number;
}

/**
 * The files a pass lints: the TS/JS family for the type-aware pass, every
 * lintable file otherwise.
 *
 * @param descriptor - The pass whose targets to return.
 * @param files - The lint-target lists.
 * @returns Absolute paths of its targets.
 */
export function passTargets(descriptor: PassDescriptor, files: RepositoryFiles): Array<string> {
	return descriptor.typeAwareOnly ? files.typeAware : files.lintable;
}

/**
 * Size every selected pass: count the files each will re-lint, resolve its
 * concurrency, and decide whether it runs at all.
 *
 * The dirty count is the whole point. It routes on whether the run may mutate:
 * a real run clears stale caches and folds TypeScript builder invalidation into
 * the count, while `--print` only reports what is already dirty by
 * mtime/checksum and touches nothing. Callers see neither path — they get the
 * planned passes.
 *
 * Callable more than once per run: a staged run sizes the builder-free passes
 * up front and the builder-backed ones after their siblings have spawned. The
 * inputs are the same value both times, so nothing is recomputed — only the
 * builder work moves.
 *
 * @param descriptors - The passes to size, in run order.
 * @param run - The run context.
 * @param inputs - The file lists, limits and bust results to size against.
 * @returns The planned passes, in the same order.
 */
export function sizePasses(
	descriptors: Array<PassDescriptor>,
	run: RunContext,
	inputs: SizingInputs,
): Array<PassPlan> {
	return descriptors.map((descriptor) => sizePass(descriptor, { ...inputs, run }));
}

/**
 * Open a planned pass's own cache, to read the verdict it stands by.
 *
 * @param pass - The planned pass, run or auto-skipped.
 * @param run - The run context.
 * @returns The loaded cache, or `undefined` when the pass has none.
 */
export function openPassCache(pass: PassPlan, run: RunContext): DirtyCache | undefined {
	return openCache(path.resolve(run.cwd, pass.cacheFile), run.ci);
}

/**
 * Whether a pass may auto-skip and replay its cache. The type-aware pass may,
 * in the default mode and under `--type-aware only` alike. The fast pass may
 * only in the default mode: with `--type-aware off` it is the run's only pass.
 * The full-config pass never does.
 *
 * @param descriptor - The pass.
 * @param multiPass - Whether the run selected more than one pass.
 * @returns True when the pass may skip.
 */
function mayAutoSkip(descriptor: PassDescriptor, multiPass: boolean): boolean {
	return descriptor === TYPED_PASS || (multiPass && descriptor === FAST_PASS);
}

/**
 * Dirty count for a real run: clear the cache wholesale when stale, then fold
 * TS builder invalidation in, reusing a single loaded cache for the dirty query
 * and the surgical entry removal.
 *
 * @param descriptor - The pass being sized.
 * @param cacheLocation - The resolved cache file path.
 * @param targetFiles - The candidate files for this pass.
 * @param context - The shared sizing inputs.
 * @returns The number of dirty files.
 */
function mutatingDirtyCount(
	descriptor: PassDescriptor,
	cacheLocation: string,
	targetFiles: Array<string>,
	{ clearedCaches, run }: SizePassContext,
): DirtyCount {
	// Both facts this pass needs about its builder, read off the one field that
	// records them: whether it builds a TypeScript program at all, and the mode
	// that program runs under.
	const program = buildsProgram(descriptor);
	const mode = descriptor.invalidation === "only" ? "only" : undefined;

	// A bust or the up-front sweep already deleted this pass's cache (see
	// `plan`), so every file is dirty and the affected set the builder computes
	// would have nothing to remove from. Skipping it is only safe once prior
	// builder state exists: with none, the next run reports `firstRun` and throws
	// its affected set away, so an importer of a file edited in between would
	// keep a stale entry (see `hasBuilderState`).
	if (clearedCaches.has(cacheLocation) && (!program || hasBuilderState(run, mode))) {
		return { cache: undefined, count: targetFiles.length };
	}

	const cache = openCache(cacheLocation, run.ci);
	const dirty = new Set(
		(cache?.getUpdatedFiles(targetFiles) ?? targetFiles).map((file) => normalizePath(file)),
	);

	if (program) {
		const outcome = applyTypeAwareInvalidation(run, {
			alreadyDirty: dirty,
			cache,
			cacheLocation,
			mode,
			targetFiles,
		});
		if (outcome.busted) {
			return { cache: undefined, count: targetFiles.length };
		}

		for (const file of outcome.invalidated) {
			dirty.add(file);
		}
	}

	return { cache, count: dirty.size };
}

/**
 * Dirty count for `--print`: reflect cache staleness but never delete it, and
 * never run the builder. Only the mtime/checksum-dirty files count.
 *
 * @param cacheLocation - The resolved cache file path.
 * @param targetFiles - The candidate files for this pass.
 * @param context - The shared sizing inputs.
 * @returns The number of dirty files.
 */
function readOnlyDirtyCount(
	cacheLocation: string,
	targetFiles: Array<string>,
	{ newestBustMtime, run }: SizePassContext,
): DirtyCount {
	if (isCacheStale(cacheLocation, newestBustMtime)) {
		return { cache: undefined, count: targetFiles.length };
	}

	const cache = openCache(cacheLocation, run.ci);
	return { cache, count: (cache?.getUpdatedFiles(targetFiles) ?? targetFiles).length };
}

/**
 * Count the files a pass will re-lint. Routes on `mutate`: the mutating path
 * clears stale caches and folds builder invalidation into the count (reusing
 * one loaded cache for the dirty query and the surgical removal); the read-only
 * path only reports the mtime/checksum-dirty files.
 *
 * @param descriptor - The pass being sized.
 * @param cacheFile - The pass's keyed cache file name.
 * @param context - The shared sizing inputs.
 * @returns The number of dirty files.
 */
function passDirtyCount(
	descriptor: PassDescriptor,
	cacheFile: string,
	context: SizePassContext,
): DirtyCount {
	const targetFiles = passTargets(descriptor, context.files);
	if (!context.options.cache) {
		return { cache: undefined, count: targetFiles.length };
	}

	const cacheLocation = path.resolve(context.run.cwd, cacheFile);
	return context.run.mutate
		? mutatingDirtyCount(descriptor, cacheLocation, targetFiles, context)
		: readOnlyDirtyCount(cacheLocation, targetFiles, context);
}

/**
 * Whether a skipped pass's cached results can stand in for an ESLint run.
 *
 * The run's report applies `--format`, `--quiet`, `--max-warnings` and
 * `--output-file` to cached results as to fresh ones. `--rule`,
 * `--no-inline-config` and `--flag` change the results themselves, and ESLint
 * applies bulk suppressions after its cache, so any of these makes the runner
 * run ESLint.
 *
 * @param context - The shared sizing inputs.
 * @returns Whether the cached results are what ESLint would report.
 */
function canReplay(context: SizePassContext): boolean {
	const { flags, inlineConfig, rules } = context.options.eslintArgs;
	if (!inlineConfig || flags.length > 0 || Object.keys(rules).length > 0) {
		return false;
	}

	return !fs.existsSync(path.join(context.run.cwd, "eslint-suppressions.json"));
}

/**
 * The stderr notice for a skipped pass.
 *
 * @param descriptor - The skipped pass.
 * @returns The notice line.
 */
function skipNotice(descriptor: PassDescriptor): string {
	return descriptor === TYPED_PASS
		? TYPED_SKIP_NOTICE
		: `isentinel-lint: skipping the ${descriptor.label} ESLint pass; no file changed since the last run.
`;
}

/**
 * The cached results a skipped pass prints: those of its targets that carry a
 * message.
 *
 * @param verdict - The pass's cached results.
 * @param targets - The pass's targets, filtered of ESLint-ignored files.
 * @returns The results to print, in target order.
 */
function replayedResults(verdict: CachedVerdict, targets: Array<string>): Array<ESLint.LintResult> {
	return targets.flatMap((file) => {
		const result = verdict.get(normalizePath(file));
		return result !== undefined && result.messages.length > 0 ? [result] : [];
	});
}

/**
 * Size one pass: count its dirty files, resolve concurrency and decide whether
 * it runs. A pass that {@link mayAutoSkip} is skipped when none of its files
 * is dirty, and its cached results are replayed instead.
 *
 * @param descriptor - The pass being sized.
 * @param context - The shared sizing inputs.
 * @returns The planned pass.
 */
function sizePass(descriptor: PassDescriptor, context: SizePassContext): PassPlan {
	const cacheFile = cacheFileFor(descriptor.cacheFileBase, context.run.key);
	const { cache, count: dirtyCount } = passDirtyCount(descriptor, cacheFile, context);
	const conservative = context.files.outsideCwdTargets.length > 0;
	const filesPerWorker = descriptor.filesPerWorker(context.limits, context.run.environment);
	// A pass that builds a TypeScript program holds it in every worker, so the
	// memory budget bounds how many of them may run at once.
	const program = buildsProgram(descriptor);
	const passMaxWorkers = maxWorkersFor(descriptor, context.limits);
	const maxWorkers = program
		? capWorkersForHeap(passMaxWorkers, context.limits.explicitMaxWorkers, context.heap)
		: passMaxWorkers;

	// Outside-cwd targets are absent from the cwd-relative listing, so the dirty
	// count under-counts them — size for the worker cap instead (maxWorkers *
	// filesPerWorker ceils back to exactly maxWorkers).
	const sizingDirtyCount = conservative ? maxWorkers * filesPerWorker : dirtyCount;
	// Cost sizing never counts fewer files than are known to be dirty.
	const costDirtyCount = Math.max(dirtyCount, sizingDirtyCount);

	const concurrency =
		context.options.concurrency ??
		computeWorkerCount({ dirtyCount: sizingDirtyCount, filesPerWorker, maxWorkers });

	const heap = program
		? planPassHeap(descriptor.label, context.heap, {
				concurrency,
				dirtyCount: sizingDirtyCount,
			})
		: undefined;

	// A pass may only skip when the dirty count is trustworthy and covers every
	// target: an outside-cwd target or a glob the listing could not expand makes
	// it unknowable, so never skip in either case.
	//
	// A config change reaching the resolved config through a module the
	// `eslint.config.*` imports busts this variant's caches up front (see
	// `applyConfigDriftBust` in `plan`), so the dirty count reflects it and the
	// pass is not wrongly skipped. Residual escape hatch for the cases that
	// misses (dynamic `import()`, non-file config inputs): touch the config, or
	// run with `--no-cache`.
	const canSkip =
		context.run.mutate &&
		mayAutoSkip(descriptor, context.multiPass) &&
		!conservative &&
		context.files.unresolvedTargets.length === 0 &&
		canReplay(context);
	if (canSkip && dirtyCount === 0 && cache !== undefined) {
		const verdict = cache.cachedResults(passTargets(descriptor, context.unfilteredFiles));
		return {
			cacheFile,
			concurrency,
			descriptor,
			dirtyCount: costDirtyCount,
			heap,
			replay: replayedResults(verdict, passTargets(descriptor, context.files)),
			shouldRun: false,
			skipReason: skipNotice(descriptor),
			verdict,
		};
	}

	return {
		cacheFile,
		concurrency,
		descriptor,
		dirtyCount: costDirtyCount,
		heap,
		replay: undefined,
		shouldRun: true,
		skipReason: undefined,
		verdict: undefined,
	};
}
