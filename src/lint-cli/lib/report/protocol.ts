/**
 * The messages the runner and its ESLint worker (`eslint-worker.ts`) exchange
 * over the worker's IPC channel. The runner sends one request; the worker
 * replies once and exits.
 */
import type { ESLint } from "eslint";

import { isRecord, isStringArray } from "../../../guards.ts";
import type { CachedVerdict } from "../cache/entries.ts";
import type { FixType } from "../cli/eslint-args.ts";

/**
 * The options the worker builds its `ESLint` instance from. Plain JSON only:
 * the request crosses a process boundary, and ESLint can hand plain options to
 * its own worker threads.
 */
export interface EslintWorkerOptions {
	/** `false` for `--no-inline-config`. */
	allowInlineConfig: boolean;
	/** Whether ESLint uses its on-disk cache. */
	cache: boolean;
	/** The cache file, relative to the cwd. */
	cacheLocation?: string;
	/** How the cache detects a changed file. */
	cacheStrategy?: "content" | "metadata";
	/** ESLint's worker threads, or `off` for the main thread. */
	concurrency: "off" | number;
	/** Whether ESLint fixes and writes the files it lints. */
	fix: boolean;
	/** The fix types a fixing child applies. */
	fixTypes?: Array<FixType>;
	/** ESLint feature flags. */
	flags: Array<string>;
	/**
	 * Merged over the config: rule settings from `--rule`, and the unused
	 * directive reports a split pass turns on (see
	 * `ComposeContext.reportUnusedDirectives`).
	 */
	overrideConfig?: {
		linterOptions?: { reportUnusedDisableDirectives: "warn" };
		rules?: Record<string, unknown>;
	};
	/** Always off: a lint target the config ignores is not a warning. */
	warnIgnored: false;
}

/** What the runner asks one ESLint worker to lint. */
export interface EslintRequest {
	/** The ESLint options. */
	options: EslintWorkerOptions;
	/**
	 * `--quiet`, as ESLint's CLI handles it: a fixing child applies only the
	 * fixes of errors, and without `--max-warnings` (`errorRulesOnly`) only the
	 * rules set to `error` run.
	 */
	quiet?: { errorRulesOnly: boolean };
	/** The files, directories and globs to lint. */
	targets: Array<string>;
}

/** The request as it crosses the IPC channel. */
export interface EslintWorkerRequest extends EslintRequest {
	/** The working directory ESLint lints from. */
	cwd: string;
}

/** The rule metadata a formatter reads, by rule id. */
export type RulesMeta = ESLint.LintResultData["rulesMeta"];

/** A worker's reply when ESLint linted. */
export interface EslintResultsReply {
	kind: "results";
	/**
	 * The lint results as ESLint returns them, with `source` and `output` where
	 * ESLint sets them, so a formatter gets what ESLint's CLI gives it.
	 */
	results: Array<ESLint.LintResult>;
	/** `getRulesMetaForResults` for those results. */
	rulesMeta: RulesMeta;
}

/** A worker's reply when ESLint threw. */
export interface EslintFatalReply {
	kind: "fatal";
	/** The error, as ESLint's own CLI would print it. */
	message: string;
	/** The version of the ESLint that threw. */
	version: string;
}

/** What a worker replies. */
export type EslintWorkerReply = EslintFatalReply | EslintResultsReply;

/**
 * The results a skipped pass replays from its cache in place of a child's
 * reply, tagged with that pass's cached verdict, which is its vote on the
 * run's unused-directive reports (see `combineResults`).
 */
export interface EslintReplayedResults extends EslintResultsReply {
	/** What the skipped pass's cache holds on every file it would lint. */
	verdict: CachedVerdict;
}

/**
 * What one ESLint child came back with: its reply, or `died` when it exited
 * without one (killed, out of memory).
 */
export type EslintOutcome = EslintReplayedResults | EslintWorkerReply | { kind: "died" };

/**
 * Whether an IPC message is a worker request.
 *
 * @param value - The received message.
 * @returns Whether it has the request's shape.
 */
export function isWorkerRequest(value: unknown): value is EslintWorkerRequest {
	return (
		isRecord(value) &&
		typeof value["cwd"] === "string" &&
		isStringArray(value["targets"]) &&
		isRecord(value["options"])
	);
}

/**
 * Whether an IPC message is a worker reply.
 *
 * @param value - The received message.
 * @returns Whether it has a reply's shape.
 */
export function isWorkerReply(value: unknown): value is EslintWorkerReply {
	if (!isRecord(value)) {
		return false;
	}

	if (value["kind"] === "fatal") {
		return typeof value["message"] === "string" && typeof value["version"] === "string";
	}

	return (
		value["kind"] === "results" &&
		Array.isArray(value["results"]) &&
		isRecord(value["rulesMeta"])
	);
}
