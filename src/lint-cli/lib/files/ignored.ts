// cspell:words lintable typeaware
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { isRecord, isStringArray } from "../../../guards.ts";
import { normalizePath } from "../cache/entries.ts";
import type { RunContext } from "../context.ts";
import { configChildEnvironment } from "../context.ts";
import { resolveIgnoredHelper } from "../exec/resolve.ts";
import { readState, statePath, writeState } from "../state.ts";
import type { IgnoredPayload, PredicateEntry } from "./ignored-predicate.ts";
import { classifyIgnored } from "./ignored-predicate.ts";

/** A target list split by whether ESLint would lint it. */
interface Classification {
	/** The targets ESLint declines to lint. */
	ignored: Array<string>;
	/** The rest. */
	linted: Array<string>;
}

/** The persisted form of a resolved ignore set. */
interface IgnoredState {
	/**
	 * Every target the payload has already been asked about, as {@link
	 * normalizePath} keys. Purely derived — the payload can recompute it — but
	 * matching a path against a real flat config costs ~300µs, so a project of
	 * any size would pay whole seconds of it on every run.
	 */
	classified: Classification;
	/** The config hash the payload was computed against. */
	hash: string;
	/** What the helper returned: the config's patterns, or bare answers. */
	payload: IgnoredPayload;
}

/**
 * Whether a value is a serializable predicate-entry array. The child writes it,
 * so its element shape is trusted to its array-ness — a wrong element throws
 * where the payload is used, and that degrades to no filtering all the same.
 *
 * @param value - The value to test.
 * @returns Whether the value is an array of {@link PredicateEntry}.
 */
function isPredicateEntryArray(value: unknown): value is Array<PredicateEntry> {
	return Array.isArray(value);
}

/** Reused for every miss, so callers never allocate on the no-op path. */
const EMPTY: ReadonlySet<string> = new Set<string>();

/** What {@link classifyTargets} found. */
interface TargetClassification {
	/**
	 * Whether any target was classified now rather than read from the stored
	 * classification, so the merged one holds entries the stored one lacks.
	 */
	added: boolean;
	/** The ignored subset of the targets, as {@link normalizePath} keys. */
	ignored: Set<string>;
	/** The stored classification with this run's new answers merged in. */
	merged: Classification;
}

/**
 * Resolve the persisted ignore-set file for a config variant, keyed by the same
 * variant as the config hash it stores.
 *
 * @param run - The run context.
 * @returns The absolute path to the stored ignore-set file.
 */
export function ignoredStatePath(run: RunContext): string {
	return statePath(run.cwd, "ignored", run.key);
}

/**
 * The lint targets ESLint declines to lint, as {@link normalizePath} keys, so
 * the runner can drop them from its dirty count.
 *
 * The file lists come from `git ls-files` filtered by extension and know
 * nothing of the config's own `ignores`. ESLint writes no cache entry for a
 * file it never lints, so every consumer-ignored file is reported dirty on
 * every run, forever — which floors the type-aware pass's dirty count above
 * zero and makes its auto-skip unreachable.
 *
 * Asking ESLint itself is the only correct answer, but loading a consumer's
 * flat config costs several seconds. It is therefore memoised against the same
 * config hash that drives the cache-drift bust: the answer can only change when
 * the resolved config changes. That recompute is a blocking cost on the run
 * that pays it, but it is a run whose caches the drift bust just deleted, so
 * every file re-lints anyway — and the ignore set still sizes that re-lint's
 * workers, which is why it is computed then rather than deferred.
 *
 * What is memoised is the config's *patterns*, not its answers about one
 * target list. Storing answers made the memo a partial function over a file
 * list that kept moving: every file added after the last config change was
 * absent from the set, counted not-ignored, and floored the typed pass's dirty
 * count above zero forever. Patterns depend on the config alone, which is what
 * the key already says, so new files classify with no helper spawn at all.
 *
 * The answers are still stored, but now as a cache *derived* from the patterns
 * rather than as the source of truth: a target the cache does not cover is
 * matched against the patterns rather than assumed not-ignored, which is the
 * whole difference. It exists because that match costs ~300µs per path, so a
 * few thousand targets would otherwise add a second to every run — the cost the
 * memo exists to avoid, charged a little at a time.
 *
 * A config whose `files`/`ignores` hold function matchers cannot be
 * serialized; the helper falls back to answering per target, and that payload
 * keeps the old residual — targets absent from it read as not-ignored, which
 * over-counts dirty files rather than skipping work.
 *
 * @param run - The run context.
 * @param configHash - The config hash for this run, or `undefined` when
 *   unavailable (the memo is then unusable and no filtering happens).
 * @param targets - Every lintable target, absolute (see `RepositoryFiles.lintable`).
 * @returns The ignored subset of `targets`, or an empty set when unavailable.
 */
export function resolveIgnoredFiles(
	run: RunContext,
	configHash: string | undefined,
	targets: Array<string>,
): ReadonlySet<string> {
	if (configHash === undefined || targets.length === 0) {
		return EMPTY;
	}

	return classifyWithMemo(run, configHash, targets, false) ?? EMPTY;
}

/**
 * The lint targets ESLint declines to lint, answered exactly or not at all.
 *
 * {@link resolveIgnoredFiles} may guess "nothing ignored", because a wrong
 * guess there only over-sizes workers. The oxfmt targets cannot take a guess:
 * a target wrongly kept is a file oxfmt formats and ESLint mode does not. So
 * this asks the helper whenever no stored answer covers every target: with no
 * config hash (`--no-cache`), with `mutate` off (`--print`, which then does not
 * store the answer), and when the stored payload is per-target answers that
 * do not cover this list.
 *
 * @param run - The run context.
 * @param configHash - The config hash for this run, or `undefined` when
 *   unavailable (nothing is then read from or written to the memo).
 * @param targets - The absolute target paths to classify.
 * @returns The ignored subset of `targets` as {@link normalizePath} keys, or
 *   `undefined` when ESLint's answer could not be found.
 */
export function resolveIgnoredFilesExact(
	run: RunContext,
	configHash: string | undefined,
	targets: Array<string>,
): ReadonlySet<string> | undefined {
	if (targets.length === 0) {
		return EMPTY;
	}

	return classifyWithMemo(run, configHash, targets, true);
}

/**
 * Whether a stored classification already answers every target.
 *
 * @param cached - The stored classification.
 * @param targets - The absolute target paths.
 * @returns True when each target is in the stored ignored or linted list.
 */
function coversTargets(cached: Classification | undefined, targets: Array<string>): boolean {
	if (cached === undefined) {
		return false;
	}

	const known = new Set([...cached.ignored, ...cached.linted]);
	return targets.every((target) => known.has(normalizePath(target)));
}

/**
 * Split the targets by whether ESLint would lint them, asking the payload only
 * about the ones the stored classification does not already cover — which after
 * the first run means only the files added since it.
 *
 * The new answers are merged into the stored classification rather than
 * replacing it, so a run over fewer targets (a lintable-only run, or a hook's
 * few files) does not shrink it for the next whole-tree run.
 *
 * @param cwd - The consumer project root.
 * @param payload - The patterns (or answers) to classify against.
 * @param targets - The absolute target paths this run cares about.
 * @param cached - The stored classification, when one applies to this payload.
 * @returns The split, or `undefined` when the payload could not be evaluated.
 */
function classifyTargets(
	cwd: string,
	payload: IgnoredPayload,
	targets: Array<string>,
	cached: Classification | undefined,
): TargetClassification | undefined {
	const known = new Map<string, boolean>();
	const cachedIgnored = cached?.ignored ?? [];
	const cachedLinted = cached?.linted ?? [];
	for (const file of cachedIgnored) {
		known.set(file, true);
	}

	for (const file of cachedLinted) {
		known.set(file, false);
	}

	const byKey = new Map(targets.map((target) => [normalizePath(target), target]));
	const unknown = [...byKey].filter(([key]) => !known.has(key));
	if (unknown.length > 0) {
		const ignored = classifyIgnored(
			cwd,
			payload,
			unknown.map(([, target]) => target),
		);
		if (ignored === undefined) {
			return undefined;
		}

		const ignoredKeys = new Set(ignored.map((file) => normalizePath(file)));
		for (const [key] of unknown) {
			known.set(key, ignoredKeys.has(key));
		}
	}

	const ignored = new Set<string>();
	for (const key of byKey.keys()) {
		if (known.get(key) === true) {
			ignored.add(key);
		}
	}

	const merged: Classification = { ignored: [], linted: [] };
	for (const [key, isIgnored] of known) {
		(isIgnored ? merged.ignored : merged.linted).push(key);
	}

	return { added: unknown.length > 0, ignored, merged };
}

/**
 * Drop the entries for files that no longer exist, so a merged classification
 * does not grow without bound. Only run before a write, which happens only when
 * the classification gained entries.
 *
 * @param classification - The classification to prune.
 * @returns The entries whose file still exists.
 */
function pruneMissing(classification: Classification): Classification {
	return {
		ignored: classification.ignored.filter((file) => fs.existsSync(file)),
		linted: classification.linted.filter((file) => fs.existsSync(file)),
	};
}

/**
 * Spawn the helper and read back its payload. Every failure mode (no
 * resolvable ESLint, a config that throws, a malformed result) degrades to
 * `undefined`, which the caller treats as "no filtering" — the behaviour
 * before this existed.
 *
 * The result comes back through a scratch file rather than stdout: loading a
 * consumer's config evaluates their plugins, and anything one of those prints
 * would land in the middle of the JSON.
 *
 * @param cwd - The consumer project root.
 * @param targets - The target files the fallback path classifies.
 * @returns The helper's payload, or `undefined` when the query failed.
 */
function queryIgnoredFiles(cwd: string, targets: Array<string>): IgnoredPayload | undefined {
	// One query per process at a time, so the pid is collision-free even when
	// the consumer lints several packages in parallel.
	const outFile = path.join(os.tmpdir(), `isentinel-lint-ignored-${process.pid}.json`);

	try {
		execFileSync(process.execPath, [resolveIgnoredHelper(), cwd, outFile], {
			cwd,
			env: { ...process.env, ...configChildEnvironment(process.env) },
			input: JSON.stringify(targets),
			maxBuffer: 64 * 1024 * 1024,
			stdio: ["pipe", "ignore", "ignore"],
		});
		// The writer is our own child; its payload is validated down to its
		// discriminant and the fields each mode carries, so a malformed result
		// degrades to no filtering rather than being trusted on its tag alone.
		const parsed: unknown = JSON.parse(fs.readFileSync(outFile, "utf8"));
		if (!isRecord(parsed)) {
			return undefined;
		}

		const { basePath, entries, ignored, mode } = parsed;
		if (mode === "answers" && isStringArray(ignored)) {
			return { ignored, mode };
		}

		if (
			mode === "predicate" &&
			typeof basePath === "string" &&
			isPredicateEntryArray(entries)
		) {
			return { basePath, entries, mode };
		}

		return undefined;
	} catch {
		return undefined;
	} finally {
		fs.rmSync(outFile, { force: true });
	}
}

/**
 * Classify the targets through the memo, asking the helper when the memo
 * cannot answer.
 *
 * @param run - The run context.
 * @param configHash - The memo key, or `undefined` to bypass the memo.
 * @param targets - The absolute target paths to classify.
 * @param exact - Whether every target must get a real answer. When false, a
 *   run that may not mutate never spawns the helper, and targets an
 *   `"answers"` payload does not know read as not-ignored.
 * @returns The ignored subset, or `undefined` when it could not be found.
 */
function classifyWithMemo(
	run: RunContext,
	configHash: string | undefined,
	targets: Array<string>,
	exact: boolean,
): ReadonlySet<string> | undefined {
	const { cwd, mutate } = run;
	const stateFile = ignoredStatePath(run);
	const stored = configHash === undefined ? undefined : readState<IgnoredState>(stateFile);
	const fresh = stored !== undefined && stored.hash === configHash ? stored : undefined;

	let payload = fresh?.payload;
	let cached = fresh?.classified;
	if (exact && payload?.mode === "answers" && !coversTargets(cached, targets)) {
		// Answers only know the list they were computed for.
		payload = undefined;
		cached = undefined;
	}

	const queried = payload === undefined;
	if (payload === undefined) {
		if (!mutate && !exact) {
			return undefined;
		}

		payload = queryIgnoredFiles(cwd, targets);
		if (payload === undefined) {
			return undefined;
		}
	}

	const classified = classifyTargets(cwd, payload, targets, cached);
	if (classified === undefined) {
		return undefined;
	}

	// An `"answers"` payload read from the memo cannot answer a target it was
	// not computed for; it reads as not-ignored. That guess must not be stored,
	// or a later exact run would take it for an answer.
	const answered = queried || payload.mode === "predicate";
	if (configHash !== undefined && mutate && answered && (queried || classified.added)) {
		writeState(stateFile, {
			classified: pruneMissing(classified.merged),
			hash: configHash,
			payload,
		} satisfies IgnoredState);
	}

	return classified.ignored;
}
