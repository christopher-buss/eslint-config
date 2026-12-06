// cspell:words lintable
import path from "node:path";

import { normalizePath, openCache } from "../cache/entries.ts";
import type { RunContext } from "../context.ts";
import type { RepositoryFiles } from "../files/collect.ts";
import type { CachedVerdict } from "../report/summary.ts";
import type { PassPlan } from "./sizing.ts";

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
 * @param files - The lint-target lists the passes were sized against.
 * @param reported - Absolute paths of the files with an unused-directive
 *   report.
 * @returns One verdict per skipped pass, empty when there is nothing to settle.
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

	const wanted = new Set(reported.map((file) => normalizePath(file)));
	return passes.flatMap((pass) => {
		if (pass.shouldRun) {
			return [];
		}

		const lints = pass.descriptor.typeAwareOnly ? files.typeAware : files.lintable;
		const candidates = lints.filter((file) => wanted.has(normalizePath(file)));
		const cache = openCache(path.resolve(run.cwd, pass.cacheFile), run.ci);
		// No cache at all is no verdict on any of them.
		return [
			cache?.cachedMessages(candidates) ??
				new Map(candidates.map((file) => [normalizePath(file), undefined])),
		];
	});
}
