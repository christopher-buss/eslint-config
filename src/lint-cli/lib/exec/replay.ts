import process from "node:process";

import type { PassPlan } from "../plan/sizing.ts";
import type { EslintReplayedResults } from "../report/protocol.ts";

/**
 * The cached results of every auto-skipped pass, as ESLint outcomes the run's
 * report prints beside those of the children that ran.
 *
 * ESLint replays a cached result on a cache hit, so a skipped pass that added
 * nothing to the report would hide every error it found on an earlier run. The
 * report applies `--format`, `--quiet`, `--max-warnings` and `--output-file`
 * to these results as to any other. The arguments that change the results
 * themselves stop the skip (see `canReplay`).
 *
 * Each outcome carries its pass's cached verdict, so the pass votes on the
 * run's unused-directive reports as a pass that ran would (see
 * `combineResults`).
 *
 * The cache does not hold rule metadata, so these outcomes carry none.
 *
 * @param passes - Every planned pass, run and skipped alike.
 * @returns One outcome for each skipped pass.
 */
export function replayedOutcomes(passes: ReadonlyArray<PassPlan>): Array<EslintReplayedResults> {
	const outcomes: Array<EslintReplayedResults> = [];
	for (const pass of passes) {
		const { replay: results, verdict } = pass;
		if (results === undefined || verdict === undefined || pass.shouldRun) {
			continue;
		}

		if (results.length > 0) {
			process.stderr.write(
				`isentinel-lint: ${pass.descriptor.label} pass: replayed the cached results of ` +
					`${String(results.length)} file(s); ESLint did not run.\n`,
			);
		}

		outcomes.push({ kind: "results", results, rulesMeta: {}, verdict });
	}

	return outcomes;
}
