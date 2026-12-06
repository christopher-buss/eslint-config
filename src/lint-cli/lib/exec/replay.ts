import ansis from "ansis";
import type { ESLint } from "eslint";
import process from "node:process";

import eslintFormatterAgents from "../../../formatter-agents.ts";
import type { PassPlan } from "../plan/sizing.ts";
import { PREFIX_COLOR } from "./execute.ts";

const TRAILING_NEWLINE = /\n$/;

/** What a replay needs beyond the passes. */
export interface ReplayInputs {
	/** Whether the run prints in the agent format (`--agents`). */
	agents: boolean;
	/** The working directory, which the formatter reports paths against. */
	cwd: string;
}

/** Formats lint results the way the pass's ESLint child would. */
type Format = (results: Array<ESLint.LintResult>) => Promise<string> | string;

/**
 * Print the cached results of every auto-skipped pass, as the pass's ESLint
 * child would have printed them on a fully cached run, and return the exit
 * code that child would have returned.
 *
 * ESLint replays a cached result on a cache hit, so a skipped pass that printed
 * nothing would hide every error it found on an earlier run. The skip only
 * happens with no extra ESLint argument and no suppressions file (see
 * `canReplay`), so the default formatter and the error count are all that
 * decide what ESLint would print and return.
 *
 * Nothing is loaded when no skipped pass holds a message, so a clean tree pays
 * only for the cache read sizing already did.
 *
 * @param passes - Every planned pass, run and skipped alike.
 * @param inputs - The output format and working directory.
 * @returns 1 when a replayed result holds an error, else 0.
 */
export async function replaySkippedPasses(
	passes: Array<PassPlan>,
	inputs: ReplayInputs,
): Promise<number> {
	let code = 0;
	for (const pass of passes) {
		const results = pass.replay;
		if (results === undefined || pass.shouldRun || results.length === 0) {
			continue;
		}

		const format = await loadFormat(inputs);
		const output = await format(results);
		const prefix = ansis[PREFIX_COLOR[pass.descriptor.label]](`[${pass.descriptor.label}]`);
		if (output.length > 0) {
			const lines = output.replace(TRAILING_NEWLINE, "").split("\n");
			const prefixed = lines.map((line) => `${prefix} ${line}`);
			process.stdout.write(`${prefixed.join("\n")}\n`);
		}

		if (results.some((result) => result.errorCount > 0)) {
			code = 1;
		}

		process.stderr.write(
			`${prefix} replayed cached results of ${results.length} file(s); eslint not run\n`,
		);
	}

	return code;
}

/**
 * Load the formatter the pass's ESLint child would have used: the agent
 * formatter under `--agents`, else ESLint's default.
 *
 * @param inputs - The output format and working directory.
 * @returns The format function.
 */
async function loadFormat({ agents, cwd }: ReplayInputs): Promise<Format> {
	if (agents) {
		return (results) => eslintFormatterAgents(results, { cwd, rulesMeta: {} });
	}

	const { ESLint: Engine } = await import("eslint");
	const engine = new Engine({ cwd });
	const formatter = await engine.loadFormatter("stylish");
	return async (results) => formatter.format(results);
}
