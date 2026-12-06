// cspell:words lintable
import type { CachedVerdict } from "../cache/entries.ts";
import { normalizePath } from "../cache/entries.ts";
import type { RunContext } from "../context.ts";
import type { RepositoryFiles } from "../files/collect.ts";
import type { PassPlan } from "./sizing.ts";
import { openPassCache, passTargets } from "./sizing.ts";

/**
 * The cached verdicts of the passes that auto-skipped, for the files whose
 * unused-directive reports the combine step settles (see `combineResults`).
 *
 * A skipped pass lints nothing this run, but its cache holds the verdict that
 * stands, so it still votes on the files it would lint. Only the reported files
 * are looked up: a file with no unused-directive report needs no vote, and a
 * run that reported none never reads a cache.
 *
 * @param passes - The planned passes, run and auto-skipped alike.
 * @param run - The run context.
 * @param files - The lint-target lists before the ignore filter. The filter
 *   reads the root config alone, so it can drop a file ESLint lints under a
 *   nested config, and the pass would then not vote on it.
 * @param reported - Absolute paths of the files with an unused-directive
 *   report.
 * @returns One verdict per skipped pass, keyed by the reported paths, empty
 *   when there is nothing to settle.
 */
export function collectSkippedVerdicts(
	passes: ReadonlyArray<PassPlan>,
	run: RunContext,
	files: RepositoryFiles,
	reported: ReadonlyArray<string>,
): Array<CachedVerdict> {
	if (reported.length === 0) {
		return [];
	}

	return passes.flatMap((pass) => {
		if (pass.shouldRun) {
			return [];
		}

		const lints = new Set(passTargets(pass.descriptor, files).map((file) => normalizePath(file)));
		const candidates = reported.filter((file) => lints.has(normalizePath(file)));
		// No cache at all is no verdict on any of them.
		return [
			openPassCache(pass, run)?.cachedMessages(candidates) ??
				new Map(candidates.map((file) => [file, undefined])),
		];
	});
}
