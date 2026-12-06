import type { ESLint, Linter } from "eslint";

import type { EslintArgs } from "../cli/eslint-args.ts";
import type { EslintFatalReply, EslintOutcome, RulesMeta } from "./protocol.ts";

/** The ESLint part of a run, ready to report. */
export interface EslintSummary {
	/**
	 * The ESLint exit code: 2 when a child failed fatally or died, else 1 for
	 * an error or too many warnings, else 0.
	 */
	code: 0 | 1 | 2;
	/** The number of errors across the results. */
	errorCount: number;
	/** What each fatal child would have printed, without repeats. */
	failures: Array<string>;
	/** Set when the run has more warnings than `--max-warnings` allows. */
	maxWarningsExceeded: ESLint.MaxWarningsExceeded | undefined;
	/** One result per file, combined across the children. */
	results: Array<ESLint.LintResult>;
	/** The rule metadata of every child. */
	rulesMeta: RulesMeta;
}

/**
 * Combine the results of several ESLint children into one result per file:
 * messages and suppressed messages concatenated, then sorted by line and
 * column, and every count summed. This is the one place results from
 * different passes meet. The files are sorted by path, so the report does not
 * depend on which child finished first.
 *
 * @param lists - Each child's results.
 * @returns One result per file path, sorted by path.
 */
export function combineResults(
	lists: ReadonlyArray<ReadonlyArray<ESLint.LintResult>>,
): Array<ESLint.LintResult> {
	const byFile = new Map<string, ESLint.LintResult>();
	for (const result of lists.flat()) {
		const seen = byFile.get(result.filePath);
		byFile.set(result.filePath, seen === undefined ? { ...result } : merge(seen, result));
	}

	return Array.from(byFile.values(), (result) => {
		return {
			...result,
			messages: result.messages.toSorted(byPosition),
			suppressedMessages: result.suppressedMessages.toSorted(byPosition),
		};
	}).toSorted(byFilePath);
}

/**
 * Reduce what the run's ESLint children came back with to the report and the
 * exit code, the way ESLint's own CLI decides them.
 *
 * @param outcomes - Each ESLint child's outcome.
 * @param args - The `--quiet` and `--max-warnings` settings.
 * @returns The summary.
 */
export function summarize(
	outcomes: ReadonlyArray<EslintOutcome>,
	args: Pick<EslintArgs, "maxWarnings" | "quiet">,
): EslintSummary {
	const lists: Array<Array<ESLint.LintResult>> = [];
	const failures = new Set<string>();
	const rulesMeta: RulesMeta = {};
	let hasFailed = false;
	for (const outcome of outcomes) {
		if (outcome.kind === "results") {
			lists.push(outcome.results);
			Object.assign(rulesMeta, outcome.rulesMeta);
			continue;
		}

		hasFailed = true;
		if (outcome.kind === "fatal") {
			failures.add(fatalText(outcome));
		}
	}

	const combined = combineResults(lists);
	// As ESLint's CLI: `--quiet` hides warnings from the report, but
	// `--max-warnings` still counts them.
	const results = args.quiet ? errorResults(combined) : combined;
	const errorCount = results.reduce((sum, result) => sum + result.errorCount, 0);
	const warningCount = combined.reduce((sum, result) => sum + result.warningCount, 0);
	const maxWarningsExceeded =
		args.maxWarnings >= 0 && warningCount > args.maxWarnings
			? { foundWarnings: warningCount, maxWarnings: args.maxWarnings }
			: undefined;

	let code: EslintSummary["code"] = 0;
	if (hasFailed) {
		code = 2;
	} else if (maxWarningsExceeded !== undefined || errorCount > 0) {
		code = 1;
	}

	return { code, errorCount, failures: [...failures], maxWarningsExceeded, results, rulesMeta };
}

function byFilePath(first: ESLint.LintResult, second: ESLint.LintResult): number {
	if (first.filePath === second.filePath) {
		return 0;
	}

	return first.filePath < second.filePath ? -1 : 1;
}

function byPosition(first: Linter.LintMessage, second: Linter.LintMessage): number {
	return first.line - second.line || first.column - second.column;
}

function merge(first: ESLint.LintResult, second: ESLint.LintResult): ESLint.LintResult {
	const deprecated = new Map(
		[...first.usedDeprecatedRules, ...second.usedDeprecatedRules].map((rule) => [
			rule.ruleId,
			rule,
		]),
	);
	const source = first.source ?? second.source;
	return {
		...first,
		// ESLint sets `source` only on a result with problems.
		...(source === undefined ? {} : { source }),
		errorCount: first.errorCount + second.errorCount,
		fatalErrorCount: first.fatalErrorCount + second.fatalErrorCount,
		fixableErrorCount: first.fixableErrorCount + second.fixableErrorCount,
		fixableWarningCount: first.fixableWarningCount + second.fixableWarningCount,
		messages: [...first.messages, ...second.messages],
		suppressedMessages: [...first.suppressedMessages, ...second.suppressedMessages],
		usedDeprecatedRules: [...deprecated.values()],
		warningCount: first.warningCount + second.warningCount,
	};
}

/**
 * The text ESLint's own bin prints for a fatal error.
 *
 * @param reply - What the worker sent back when ESLint threw.
 * @returns The banner, ESLint's version and the error, as ESLint prints them.
 */
function fatalText(reply: EslintFatalReply): string {
	return `\nOops! Something went wrong! :(\n\nESLint: ${reply.version}\n\n${reply.message}\n`;
}

/**
 * The results without warnings, and without the files left with no errors, as
 * ESLint's `getErrorResults` gives them under `--quiet`.
 *
 * @param results - The results of every child, combined.
 * @returns The results that hold an error, with only their errors.
 */
function errorResults(results: Array<ESLint.LintResult>): Array<ESLint.LintResult> {
	return results.flatMap((result) => {
		const messages = result.messages.filter((message) => message.severity === 2);
		if (messages.length === 0) {
			return [];
		}

		return [
			{
				...result,
				errorCount: messages.length,
				fixableWarningCount: 0,
				messages,
				suppressedMessages: result.suppressedMessages.filter(
					(message) => message.severity === 2,
				),
				warningCount: 0,
			},
		];
	});
}
