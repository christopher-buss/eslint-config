// cspell:words lintable typeaware
import { availableParallelism } from "node:os";
import path from "node:path";

import { applyHashBust, CONFIG_DRIFT, PACKAGE_RESOLUTION } from "../cache/bust.ts";
import { computeConfigHash } from "../cache/config-hash.ts";
import type { CachedVerdict } from "../cache/entries.ts";
import { maxMtimeMs, normalizePath, sweepStaleCaches } from "../cache/entries.ts";
import { computePackageJsonHash } from "../cache/package-hash.ts";
import type { EslintCommand, LintCliOptions } from "../cli/types.ts";
import type { RunContext } from "../context.ts";
import { resolveAgentsFormatter } from "../exec/resolve.ts";
import {
	collectRepositoryFiles,
	isFormatCandidate,
	oxlintTargets,
	withoutIgnored,
} from "../files/collect.ts";
import { resolveIgnoredFiles, resolveIgnoredFilesExact } from "../files/ignored.ts";
import { resolveOxlintRun } from "../hybrid/gate.ts";
import { toPosix } from "../paths.ts";
import { resolveOxlintThreads, resolveWorkerLimits } from "./concurrency.ts";
import { planFixChild } from "./fix.ts";
import type { MemoryFacts } from "./heap.ts";
import { probeMemory, resolveHeapBudget } from "./heap.ts";
import type { PassDescriptor } from "./passes.ts";
import { selectPasses } from "./passes.ts";
import type { PassPlan, SizingInputs } from "./sizing.ts";
import { sizePasses } from "./sizing.ts";
import { collectSkippedVerdicts } from "./verdicts.ts";

/** The files the oxfmt child receives. */
export interface FormatPlan {
	/**
	 * A stderr warning when the ESLint ignores could not be resolved, so oxfmt
	 * gets the run's own targets unfiltered; otherwise `undefined`.
	 */
	notice: string | undefined;
	/**
	 * The oxfmt targets: the files within the run's targets that ESLint would
	 * lint and oxfmt can format, cwd-relative. Targets outside the cwd are
	 * never included, as ESLint does not lint them. Empty when
	 * nothing is left, and then no oxfmt child runs — an empty list would make
	 * oxfmt format the whole tree.
	 */
	paths: Array<string>;
}

/**
 * A composed run as plain data: the I/O and mutation behind it happen in
 * {@link plan}, then `compose` turns it into child commands with no further
 * I/O. A staged run leaves one step outstanding — see {@link StagedPlan} — but
 * this value is complete for the passes it carries.
 */
export interface RunPlan {
	/**
	 * Absolute path to the agent ESLint formatter (empty unless `--agents`).
	 */
	agentsFormatterPath: string;
	/** Whether the run is in CI. */
	ci: boolean;
	/** The oxfmt targets, or `undefined` when the run does not format. */
	format: FormatPlan | undefined;
	/**
	 * Whether the run has more than one ESLint pass. Each then reports unused
	 * directives, and the combine step settles them across the passes.
	 */
	multiPass: boolean;
	/** Whether the oxlint child runs. */
	oxlint: boolean;
	/** The paths the oxlint child receives (see `oxlintTargets`). */
	oxlintPaths: Array<string>;
	/**
	 * A stderr warning about the oxlint decision (non-hybrid config drop or an
	 * undeterminable hybrid status), or `undefined`.
	 */
	oxlintReason: string | undefined;
	/**
	 * The threads the oxlint child asks the machine budget for, or `undefined`
	 * when `--oxlint-args` sets them itself.
	 */
	oxlintThreads: number | undefined;
	/** Whether oxlint receives `--type-aware`. */
	oxlintTypeAware: boolean;
	/** The ESLint passes, in run order (empty for oxlint-only runs). */
	passes: Array<PassPlan>;
	/**
	 * Whether a lint target resolved outside the cwd, so the passes were sized
	 * conservatively and the typed-pass auto-skip was disabled. Emits a notice.
	 */
	targetsOutsideCwd: boolean;
}

/**
 * A run planned in two stages, so the children that need nothing from the
 * TypeScript builder stop waiting behind it.
 *
 * Sizing a type-aware pass means running the incremental builder over the whole
 * program — seconds on a real project, and unconditional even when it reports
 * nothing affected. Everything else the planner does is cheap. Splitting the
 * plan lets the oxlint child and the syntactic pass spawn first and lint while
 * the builder runs, with the type-aware child joining once its own sizing is
 * known.
 */
export interface StagedPlan {
	/** The part of the run that is ready to spawn now. */
	eager: RunPlan;
	/**
	 * Size the passes held back from {@link StagedPlan.eager}: runs the
	 * TypeScript builder and folds its invalidation into the type-aware cache.
	 * `undefined` when nothing was held back, which is also the whole plan for
	 * `--print`.
	 *
	 * Call once, and only after the eager children have spawned — it mutates
	 * the type-aware cache the child it plans is about to read.
	 */
	resolveDeferred: (() => Array<PassPlan>) | undefined;
	/**
	 * Compose the one ESLint child that applies fixes, from what the passes
	 * reported. `undefined` unless the run is a mutating `--fix`.
	 *
	 * Call once, and only after every check child has exited: it reads their
	 * caches for the verdict and mutates the full-config cache the child it
	 * composes is about to read.
	 *
	 * Returns `undefined` when nothing was reported, which is the common case
	 * and the whole point — no fix child spawns at all.
	 */
	resolveFixChild: ((passes: Array<PassPlan>) => EslintCommand | undefined) | undefined;
	/**
	 * Read the cached verdicts of the passes that auto-skipped, for the given
	 * files with an unused-directive report (see `collectSkippedVerdicts`).
	 * `undefined` when the run plans no ESLint pass, or one pass alone: nothing
	 * to settle.
	 *
	 * Call only after every check child has exited: it reads their caches.
	 */
	resolveSkippedVerdicts:
		| ((passes: Array<PassPlan>, reported: Array<string>) => Array<CachedVerdict>)
		| undefined;
}

/** What the caller of {@link plan} adds beyond the CLI options. */
export interface PlanSettings {
	/** Whether the run has an oxfmt child to plan targets for. */
	format?: boolean;
	/** The machine's memory facts (injected in tests). */
	memory?: MemoryFacts;
}

/** The warning when the oxfmt targets cannot be narrowed to ESLint's files. */
const FORMAT_UNFILTERED_NOTICE =
	"isentinel-lint: could not resolve the ESLint ignores, so oxfmt checks the run's " +
	"targets unfiltered and can format files that ESLint ignores.\n";

/**
 * The warning when a target is a glob, which the file listing cannot expand.
 */
const FORMAT_GLOB_NOTICE =
	"isentinel-lint: a target matches no file (a glob?), so oxfmt checks the run's " +
	"targets unfiltered and can format files that ESLint ignores.\n";

/** What the staging decision needs to know beyond the descriptors. */
interface StagingInputs {
	/** Whether the run selected more than one pass. */
	multiPass: boolean;
	/** Whether an oxlint child survived the hybrid gate. */
	oxlint: boolean;
	/** Whether a lint target resolved outside the cwd. */
	targetsOutsideCwd: boolean;
}

/** How the selected passes split across the two spawn stages. */
interface StagedDescriptors {
	/** Passes whose dirty count needs the builder; sized after the spawn. */
	deferred: Array<PassDescriptor>;
	/** Passes sized now, so their children spawn before the builder runs. */
	eager: Array<PassDescriptor>;
}

/**
 * Plan the run: collect the repo file list once, apply the package.json and
 * mtime busts, size each pass and decide which run. Every cache bust and every
 * deletion happens here, before anything spawns, so no child ever lints against
 * a cache that is about to vanish. When `mutate` is false (`--print`) the whole
 * mutation step is skipped — no builder, no cache deletion, no state writes and
 * no auto-skip — while still sizing from the on-disk caches.
 *
 * The one step that may outlive this call is the TypeScript builder behind a
 * type-aware pass's dirty count; see {@link StagedPlan}. The returned eager
 * half is plain data.
 *
 * @param options - The parsed CLI options.
 * @param run - The run context (cwd, variant key, environment, mutate).
 * @param settings - Whether the run formats, and the memory facts.
 * @returns The staged run plan.
 */
export function plan(
	options: LintCliOptions,
	run: RunContext,
	{ format = false, memory = probeMemory() }: PlanSettings = {},
): StagedPlan {
	const { ci, cwd, environment, mutate } = run;
	const runEslint = !options.oxlint;
	const oxlintTypeAware = resolveOxlintTypeAware(options);
	const agentsFormatterPath = options.agents ? resolveAgentsFormatter() : "";

	// Targets oxlint cannot lint (a `package.json`-only commit, say) are dropped,
	// and oxlint is skipped outright when nothing survives, so no child spawns
	// for a run with nothing to do. Surviving targets that oxlint's own config
	// ignores are not predictable here; `--no-error-on-unmatched-pattern` (see
	// `composeOxlintCommand`) is what keeps those from failing the run. The
	// default target `.` always survives.
	const oxlintPaths = oxlintTargets(cwd, options.paths);
	const runOxlint = !options.eslint && oxlintPaths.length > 0;
	const oxlintThreads = resolveOxlintThreads(options, availableParallelism(), ci);

	if (!runEslint) {
		return {
			eager: {
				agentsFormatterPath,
				ci,
				// A single-engine run never formats (see `findOxfmtModule`).
				format: undefined,
				multiPass: false,
				oxlint: runOxlint,
				oxlintPaths,
				oxlintReason: undefined,
				oxlintThreads,
				oxlintTypeAware,
				passes: [],
				targetsOutsideCwd: false,
			},
			resolveDeferred: undefined,
			resolveFixChild: undefined,
			resolveSkippedVerdicts: undefined,
		};
	}

	const descriptors = selectPasses(options, ci);
	const files = collectRepositoryFiles(cwd, options.paths);
	const newestBustMtime = maxMtimeMs(files.bustFiles);
	const limits = resolveWorkerLimits(environment, availableParallelism(), ci);
	const heap = resolveHeapBudget(environment, memory);

	// Hybrid gate: when both engines would run, oxlint only runs if the resolved
	// ESLint config is hybrid (`oxlint: true`); otherwise the two engines would
	// double-lint every mapped rule. Decided here (before any child spawns) so
	// `--fix` never runs oxlint's fixes against a non-hybrid config.
	const oxlintDecision = resolveOxlintRun(run, { files, runEslint, runOxlint });

	// Evaluate every bust up front, before sizing any pass, then clear once. This
	// ordering is load-bearing: a per-pass staleness check that cleared caches
	// mid-loop could delete a cache an earlier pass was already sized against,
	// under-provisioning that pass's workers. Only meaningful with caching on;
	// `--no-cache` never touches cache state, and `--print` (mutate=false) never
	// mutates.
	//
	// Every deletion feeds `clearedCaches`, whichever step made it, so that
	// sizing can tell a pass that re-lints everything from one that does not (see
	// `mutatingDirtyCount`). The package.json bust spares the fast cache, so it
	// contributes only the two type-aware ones. The mtime sweep below is the
	// wholesale one, and it covers every variant on disk, not just the ones this
	// run selected.
	const canMutateCaches = mutate && options.cache;
	const hasTypeAwarePass = descriptors.some((descriptor) => descriptor.invalidation !== "none");

	// One hash per run, shared by the drift bust below and the ignore-set memo:
	// both answer "has the resolved config changed since last time", and the
	// closure walk is not worth doing twice. The bust is only meaningful with
	// caching on — `--no-cache` counts every file dirty regardless — but a
	// formatting run needs the hash under `--no-cache` too, for the ignore memo
	// alone: without it, every such run would spawn the ignore helper. The
	// busts below still only run with caching on.
	const configHash =
		format || options.cache ? computeConfigHash(cwd, files.configFiles) : undefined;

	const cleared: Array<string> = [];
	if (canMutateCaches) {
		// Config drift through a module `eslint.config.*` imports shifts ESLint's
		// per-entry `hashOfConfig` (a full re-lint) but touches no bust file, so
		// the mtime dirty count would size `--concurrency off` for a serial full
		// re-lint. Content-hash the config's local import closure and delete all
		// three of this variant's caches when it changed. Applies to every pass
		// (a config change can alter a syntactic lint), so it runs before the
		// type-aware-only package.json bust.
		cleared.push(...applyHashBust(run, CONFIG_DRIFT, configHash).cleared);
		if (hasTypeAwarePass) {
			cleared.push(
				...applyHashBust(run, PACKAGE_RESOLUTION, computePackageJsonHash(cwd)).cleared,
			);
		}

		// The sweep runs last, so it lists only the caches the busts left on
		// disk.
		cleared.push(...sweepStaleCaches(cwd, newestBustMtime));
	}

	const clearedCaches = new Set(cleared);

	// Drop the files ESLint declines to lint before anything sizes from them:
	// they never enter a cache, so they would otherwise read as dirty forever
	// and hold the typed pass's dirty count above zero (see
	// `resolveIgnoredFiles`). A formatting run classifies every targeted file
	// exactly, once, and the sizing reads its lintable subset from that answer.
	let ignored: ReadonlySet<string>;
	let formatPlan: FormatPlan | undefined;
	// A glob target cannot be expanded from the listing, so its files cannot
	// be classified; oxfmt then gets the targets as they stand.
	const exact =
		format && files.unresolvedTargets.length === 0
			? resolveIgnoredFilesExact(run, configHash, files.targeted)
			: undefined;
	if (exact !== undefined) {
		ignored = exact;
		formatPlan = {
			notice: undefined,
			paths: retainedRelative(cwd, files.targeted.filter(isFormatCandidate), exact),
		};
	} else {
		ignored = resolveIgnoredFiles(run, configHash, files.lintable);
		if (format) {
			// ESLint lints nothing outside its base path (the cwd), so a target
			// out there is dropped here too, or oxfmt would format a file that
			// ESLint mode leaves alone.
			const outside = new Set(files.outsideCwdTargets);
			formatPlan = {
				notice:
					files.unresolvedTargets.length > 0
						? FORMAT_GLOB_NOTICE
						: FORMAT_UNFILTERED_NOTICE,
				paths: options.paths.filter((target) => !outside.has(target)),
			};
		}
	}

	const sizingFiles = withoutIgnored(files, ignored);

	const inputs: SizingInputs = {
		clearedCaches,
		files: sizingFiles,
		heap,
		limits,
		multiPass: descriptors.length > 1,
		newestBustMtime,
		options,
	};

	const targetsOutsideCwd = files.outsideCwdTargets.length > 0;
	const staged = stageDescriptors(descriptors, run, {
		multiPass: inputs.multiPass,
		// A `--fix` run spawns its oxlint child alone, ahead of the checks, so
		// oxlint is never the sibling that keeps a lone check child company.
		oxlint: oxlintDecision.run && !options.fix,
		targetsOutsideCwd,
	});

	return {
		eager: {
			agentsFormatterPath,
			ci,
			format: formatPlan,
			multiPass: inputs.multiPass,
			oxlint: oxlintDecision.run,
			oxlintPaths,
			oxlintReason: oxlintDecision.reason,
			oxlintThreads,
			oxlintTypeAware,
			passes: sizePasses(staged.eager, run, inputs),
			targetsOutsideCwd,
		},
		resolveDeferred:
			staged.deferred.length > 0 ? () => sizePasses(staged.deferred, run, inputs) : undefined,
		resolveFixChild:
			mutate && options.fix
				? (passes) => {
						return planFixChild(passes, run, {
							agentsFormatterPath,
							files: sizingFiles,
							heap,
							limits,
							options,
						});
					}
				: undefined,
		resolveSkippedVerdicts: inputs.multiPass
			? (passes, reported) => collectSkippedVerdicts(passes, run, sizingFiles, reported)
			: undefined,
	};
}

/**
 * The files ESLint would lint, as cwd-relative posix paths, so the oxfmt
 * command line stays short.
 *
 * @param cwd - The working directory.
 * @param files - The absolute candidate paths.
 * @param ignored - The ignored set, as {@link normalizePath} keys.
 * @returns The kept files, cwd-relative.
 */
function retainedRelative(
	cwd: string,
	files: Array<string>,
	ignored: ReadonlySet<string>,
): Array<string> {
	return files
		.filter((file) => !ignored.has(normalizePath(file)))
		.map((file) => toPosix(path.relative(cwd, file)));
}

function resolveOxlintTypeAware(options: LintCliOptions): boolean {
	return !options.eslint && options.oxlintTypeAware && options.typeAware !== "off";
}

/**
 * Split the selected passes into the ones that can be sized now and the ones
 * worth holding back until their siblings are already linting. Only a pass that
 * runs the TypeScript builder is ever held back — that is the whole cost being
 * moved off the critical path.
 *
 * Everything else stays eager, and three cases opt out of staging entirely:
 *
 * - `--print` (`mutate` false) runs no builder anyway and must stay one pure
 *   snapshot printed in a single go;
 * - a run with no eager child at all, where holding the builder-backed pass
 *   back would only delay the whole run;
 * - a run whose one eager child could end up alone, because the type-aware pass
 *   it was staged alongside auto-skipped. A lone child gets inherited stdio
 *   (colour, no prefix), and staging would have already committed it to the
 *   prefixed, piped harness for no gain.
 *
 * @param descriptors - The selected passes, in run order.
 * @param run - The run context.
 * @param staging - The oxlint decision and the auto-skip inputs.
 * @returns The two stages, each in run order.
 */
function stageDescriptors(
	descriptors: Array<PassDescriptor>,
	run: RunContext,
	staging: StagingInputs,
): StagedDescriptors {
	const eager = descriptors.filter((descriptor) => descriptor.invalidation === "none");
	const deferred = descriptors.filter((descriptor) => descriptor.invalidation !== "none");
	const unstaged: StagedDescriptors = { deferred: [], eager: descriptors };

	if (!run.mutate || deferred.length === 0) {
		return unstaged;
	}

	const eagerChildren = (staging.oxlint ? 1 : 0) + eager.length;
	const mayAutoSkip = staging.multiPass && !staging.targetsOutsideCwd;
	if (eagerChildren === 0 || (eagerChildren === 1 && mayAutoSkip)) {
		return unstaged;
	}

	return { deferred, eager };
}
