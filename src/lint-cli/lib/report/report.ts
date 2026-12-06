import type { ESLint } from "eslint";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import eslintFormatterAgents from "../../../formatter-agents.ts";
import { isRecord } from "../../../guards.ts";
import type { CachedVerdict } from "../cache/entries.ts";
import type { EslintArgs } from "../cli/eslint-args.ts";
import { importEslint, resolveEslintInstall } from "../exec/eslint-install.ts";
import type { EslintOutcome, RulesMeta } from "./protocol.ts";
import { summarize } from "./summary.ts";

/** What the report needs beyond the outcomes. */
export interface ReportSettings {
	/** Whether the report is agent-shaped (`--agents`). */
	agents: boolean;
	/**
	 * The cached verdicts of the passes that auto-skipped, which vote on the
	 * unused-directive reports (see `combineResults`).
	 */
	cached?: ReadonlyArray<CachedVerdict>;
	/** The working directory: paths in the report are relative to it. */
	cwd: string;
	/** The typed ESLint arguments: formatter, output file and limits. */
	eslintArgs: EslintArgs;
}

/** The exit code when ESLint could not report, as ESLint's own CLI uses. */
const REPORT_FAILURE = 2;

/** Formats results the way the chosen ESLint formatter does. */
type Format = (
	results: Array<ESLint.LintResult>,
	data: ESLint.LintResultData,
) => Promise<string> | string;

/** The subset of an `ESLint` instance the formatter loading uses. */
interface FormatterHost {
	getRulesMetaForResults: (results: Array<ESLint.LintResult>) => RulesMeta;
	loadFormatter: (name: string) => Promise<{ format: Format }>;
}

/**
 * Print the ESLint report of a run, once, from what all its ESLint children
 * came back with, and decide ESLint's exit code the way ESLint's own CLI does.
 *
 * A child that failed fatally has its error printed to stderr, and a child that
 * died has already printed why; then no report is formatted and the code is 2.
 * Otherwise the results go through the formatter to stdout, or to the
 * `--output-file` path.
 *
 * @param outcomes - Each ESLint child's outcome.
 * @param settings - The formatter, output and limits.
 * @returns The ESLint exit code: 0, 1 or 2.
 */
export async function writeEslintReport(
	outcomes: ReadonlyArray<EslintOutcome>,
	settings: ReportSettings,
): Promise<number> {
	const { cwd, eslintArgs } = settings;
	const summary = summarize(outcomes, eslintArgs, settings.cached);
	for (const failure of summary.failures) {
		process.stderr.write(failure);
	}

	if (summary.code === REPORT_FAILURE) {
		return REPORT_FAILURE;
	}

	let output: string;
	try {
		const format = await loadFormat(settings, summary.rulesMeta);
		output = await format(summary.results, {
			cwd,
			...(summary.maxWarningsExceeded === undefined
				? {}
				: { maxWarningsExceeded: summary.maxWarningsExceeded }),
			rulesMeta: summary.rulesMeta,
		});
	} catch (err) {
		process.stderr.write(
			`isentinel-lint: could not format the ESLint report: ${String(err)}\n`,
		);
		return REPORT_FAILURE;
	}

	if (!(await writeOutput(output, cwd, eslintArgs.outputFile))) {
		return REPORT_FAILURE;
	}

	if (summary.errorCount === 0 && summary.maxWarningsExceeded !== undefined) {
		process.stderr.write(
			`ESLint found too many warnings (maximum: ${String(eslintArgs.maxWarnings)}).\n`,
		);
	}

	return summary.code;
}

/**
 * Whether an imported module exposes the `ESLint` class the formatter loading
 * uses.
 *
 * @param value - The imported module's namespace.
 * @returns Whether the namespace carries an `ESLint` class.
 */
function isFormatterModule(
	value: unknown,
): value is { ESLint: new (options: { cwd: string }) => FormatterHost } {
	return isRecord(value) && typeof value["ESLint"] === "function";
}

/**
 * The formatter the report uses: the agent formatter for `--agents`, unless
 * `--format` names another; otherwise the named one (`stylish` by default),
 * loaded through the consumer's ESLint so it resolves exactly as `--format`
 * does there.
 *
 * ESLint's loaded formatter reads the rule metadata from the instance that
 * loaded it, which linted nothing here, so that instance is made to answer
 * with the metadata the workers sent back.
 *
 * @param settings - The report settings.
 * @param rulesMeta - The rule metadata of every child.
 * @returns The format function.
 * @rejects {Error} When ESLint cannot be loaded or the formatter not found.
 */
async function loadFormat(
	{ agents, cwd, eslintArgs }: ReportSettings,
	rulesMeta: RulesMeta,
): Promise<Format> {
	if (agents && eslintArgs.format === undefined) {
		return eslintFormatterAgents;
	}

	const eslintModule = await importEslint(resolveEslintInstall(cwd));
	if (!isFormatterModule(eslintModule)) {
		throw new Error("eslint did not export an ESLint class");
	}

	const eslint = new eslintModule.ESLint({ cwd });
	eslint.getRulesMetaForResults = () => rulesMeta;
	const formatter = await eslint.loadFormatter(eslintArgs.format ?? "stylish");
	return async (results, data) => formatter.format(results, data);
}

/**
 * Write the formatted report where ESLint's CLI would: the output file, with
 * its directory created, or stdout when there is anything to print.
 *
 * @param output - The formatted report.
 * @param cwd - The working directory the output file resolves against.
 * @param outputFile - The `--output-file` path, if any.
 * @returns Whether the report was written.
 */
async function writeOutput(
	output: string,
	cwd: string,
	outputFile: string | undefined,
): Promise<boolean> {
	if (outputFile === undefined) {
		if (output.length > 0) {
			process.stdout.write(`${output}\n`);
		}

		return true;
	}

	const filePath = path.resolve(cwd, outputFile);
	try {
		const existing = await fs.stat(filePath).catch(() => null);
		if (existing?.isDirectory() === true) {
			process.stderr.write(
				`Cannot write to output file path, it is a directory: ${outputFile}\n`,
			);
			return false;
		}

		await fs.mkdir(path.dirname(filePath), { recursive: true });
		await fs.writeFile(filePath, output);
		return true;
	} catch (err) {
		process.stderr.write(`There was a problem writing the output file:\n${String(err)}\n`);
		return false;
	}
}
