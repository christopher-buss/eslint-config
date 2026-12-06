import process from "node:process";

import { isPackageInstalled } from "../../resolve-package.ts";
import { isUnusedDirective } from "../../unused-directives.ts";
import { findOxfmtConfig, hasTypeAwareBackend } from "../../utils.ts";
import { readFileList } from "./cli/file-list.ts";
import { parseArguments } from "./cli/options.ts";
import type { ChildCommand, LintCliOptions } from "./cli/types.ts";
import { CliError } from "./cli/types.ts";
import { resolveRunContext } from "./context.ts";
import type { RunBudget } from "./exec/budget.ts";
import { joinOnFirstLease, openRunBudget } from "./exec/budget.ts";
import { collectOutcomes, execute, executeStaged, resetCancellation } from "./exec/execute.ts";
import { replayedOutcomes } from "./exec/replay.ts";
import { formatCommandLine } from "./exec/shell.ts";
import { composeOxfmtCommand } from "./plan/command.ts";
import { compose, composePasses } from "./plan/compose.ts";
import type { StagedPlan } from "./plan/plan.ts";
import { plan } from "./plan/plan.ts";
import type { PassPlan } from "./plan/sizing.ts";
import type { EslintOutcome } from "./report/protocol.ts";
import { writeEslintReport } from "./report/report.ts";
import { withoutUnusedDirectives } from "./report/summary.ts";

/** The process seams of {@link runLint}, injected in tests. */
export interface RunLintOptions {
	/** The working directory (defaults to `process.cwd()`). */
	cwd?: string;
	/** The process environment (defaults to `process.env`). */
	environment?: NodeJS.ProcessEnv;
	/** Where `--files0-from -` reads its list (defaults to `process.stdin`). */
	stdin?: AsyncIterable<unknown>;
}

/** Everything the stages of a run share once it is planned. */
interface RunStages {
	/** The machine budget every child leases its workers from. */
	budget: RunBudget;
	/** The composed lint children. */
	commands: Array<ChildCommand>;
	/** The working directory. */
	cwd: string;
	/** The oxfmt child, when the run formats. */
	formatCommand: ChildCommand | undefined;
	/** The parsed CLI options. */
	options: LintCliOptions;
	/** The staged plan the commands came from. */
	staged: StagedPlan;
}

/** A finished check stage: its exit code and the passes it planned. */
interface CheckOutcome {
	/**
	 * The aggregated exit code of the check children other than ESLint's, or
	 * the cancelling signal's.
	 */
	code: number;
	/** What each ESLint check child came back with. */
	eslint: Array<EslintOutcome>;
	/**
	 * Every pass the run planned, auto-skipped ones included. A skipped pass
	 * still owns a cache whose verdict stands, which is what narrows a fix run
	 * (see `collectFixTargets`).
	 */
	passes: Array<PassPlan>;
}

/**
 * Parse, validate, compose and run the hybrid oxlint + ESLint invocation.
 *
 * @param argv - The argument slice (without the node/bin prefix).
 * @param options - The process seams, injected in tests.
 * @returns The process exit code.
 * @rejects {CliError} When the arguments are invalid or a tool is missing.
 */
export async function runLint(
	argv: Array<string>,
	{ cwd = process.cwd(), environment = process.env, stdin = process.stdin }: RunLintOptions = {},
): Promise<number> {
	resetCancellation();

	// Resolved once, before anything is planned: from here on the list is
	// just the run's paths.
	const options = await readFileList(parseArguments(argv, environment), cwd, stdin);

	// An explicitly empty list selects nothing. It is not the absence of
	// paths, so it must not fall back to linting the whole tree.
	if (options.paths.length === 0) {
		return 0;
	}

	const run = resolveRunContext(cwd, environment, !options.print);
	const oxfmtConfig = findOxfmtModule(options, cwd);
	const staged = plan(options, run, { format: oxfmtConfig !== undefined });
	const { commands, notice } = compose(staged.eager, options);
	const { format } = staged.eager;
	// No file left to format means no child: oxfmt given no path formats the
	// whole tree.
	const formatCommand =
		oxfmtConfig === undefined || format === undefined || format.paths.length === 0
			? undefined
			: composeOxfmtCommand({
					configPath: oxfmtConfig,
					paths: format.paths,
					write: options.fix,
				});
	if (format?.notice !== undefined) {
		process.stderr.write(format.notice);
	}

	if (options.print) {
		const printed = formatCommand === undefined ? commands : [...commands, formatCommand];
		for (const command of printed) {
			process.stdout.write(`${formatCommandLine(command)}\n`);
		}

		// On stderr too, so a dropped or unverified child is explained where
		// you look for it.
		if (notice !== undefined) {
			process.stderr.write(notice);
		}

		// The workers and heap each program-building pass was given. On stderr,
		// so a captured command list stays exactly the commands.
		for (const pass of staged.eager.passes) {
			if (pass.shouldRun && pass.heap !== undefined) {
				process.stderr.write(pass.heap.note);
			}
		}

		return 0;
	}

	// Only require a type-aware backend (tsrs or oxlint-tsgolint) when an oxlint
	// child that actually carries `--type-aware` survived composition. The
	// hybrid gate may have dropped oxlint (non-hybrid config), in which case the
	// run degrades to ESLint-only rather than hard-erroring; `--print` returned
	// above and never errors. Explicit `--oxlint` bypasses the gate but still
	// composes the child, so the check still applies to it.
	const needsTypeAwareBackend = commands.some(
		(command) => command.bin === "oxlint" && command.args.includes("--type-aware"),
	);
	if (needsTypeAwareBackend && !hasTypeAwareBackend(cwd)) {
		throw new CliError(
			"No type-aware oxlint backend is installed, so oxlint cannot run type-aware rules. " +
				"Install tsrs or oxlint-tsgolint, or pass --no-oxlint-type-aware to skip type-aware linting.",
		);
	}

	if (formatCommand !== undefined && !isPackageInstalled("oxfmt", cwd)) {
		throw new CliError(
			"oxfmt is not installed, but this project has an `oxfmt.config.*` file. " +
				"Install oxfmt, or pass --no-oxfmt to skip formatting.",
		);
	}

	if (notice !== undefined) {
		process.stderr.write(notice);
	}

	// One budget for the whole run: every child leases from it just before it
	// spawns, so a run on a busy machine waits for room rather than piling on.
	// It joins at the first lease, so a run that starts no child never pays
	// for the join.
	const budget = joinOnFirstLease(async () => {
		return openRunBudget(cwd, (line) => {
			process.stderr.write(`isentinel-lint: ${line}\n`);
		});
	});
	try {
		return await runStages({ budget, commands, cwd, formatCommand, options, staged });
	} finally {
		budget.close();
	}
}

/**
 * Run a run's ESLint check children and report which passes they covered.
 *
 * A staged run is concurrent by construction (the planner only stages when at
 * least one other child is already linting). Its type-aware pass is planned —
 * TypeScript builder and all — only once the children above are running, and
 * its notice is emitted as soon as it is known rather than held to the end of
 * the run.
 *
 * @param commands - The composed check children.
 * @param stages - The planned run and its budget.
 * @returns The aggregated exit code, the ESLint outcomes and every pass that
 *   was planned.
 */
async function runChecks(
	commands: Array<ChildCommand>,
	{ budget, cwd, options, staged }: RunStages,
): Promise<CheckOutcome> {
	const passes = [...staged.eager.passes];
	const eslint: Array<EslintOutcome> = [];
	const sink = collectOutcomes(eslint);
	const { resolveDeferred } = staged;
	if (resolveDeferred === undefined) {
		const code = await execute(commands, cwd, commands.length <= 1, { budget, sink });
		return { code, eslint, passes };
	}

	const code = await executeStaged(
		commands,
		cwd,
		() => {
			const deferred = resolveDeferred();
			passes.push(...deferred);

			const later = composePasses(deferred, staged.eager, options);
			if (later.notice !== undefined) {
				process.stderr.write(later.notice);
			}

			return later.commands;
		},
		{ budget, sink },
	);

	return { code, eslint, passes };
}

/**
 * The first non-zero exit code, in order of precedence.
 *
 * @param codes - The exit codes.
 * @returns The first non-zero code, or 0.
 */
function firstFailure(...codes: Array<number>): number {
	return codes.find((code) => code !== 0) ?? 0;
}

/**
 * The files an ESLint child reported an unused directive in.
 *
 * @param outcomes - What the ESLint children came back with.
 * @returns Their absolute paths.
 */
function filesWithUnusedDirectives(outcomes: Array<EslintOutcome>): Array<string> {
	return outcomes.flatMap((outcome) => {
		if (outcome.kind !== "results") {
			return [];
		}

		return outcome.results
			.filter((result) => result.messages.some(isUnusedDirective))
			.map((result) => result.filePath);
	});
}

/**
 * Print the run's ESLint report, when any ESLint child ran.
 *
 * @param reported - What the reported ESLint children came back with, and the
 *   check passes they came from, auto-skipped ones included, whose cached
 *   verdicts settle the unused-directive reports. No passes for the fix child,
 *   which runs the full config alone.
 * @param stages - The planned run.
 * @returns ESLint's exit code, or 0 when no ESLint child ran.
 */
async function reportEslint(
	{ eslint, passes }: Pick<CheckOutcome, "eslint" | "passes">,
	{ cwd, options, staged }: RunStages,
): Promise<number> {
	if (eslint.length === 0) {
		return 0;
	}

	// A split pass run alone has no other pass to settle its reports with.
	const isLoneSplitPass =
		!staged.eager.multiPass &&
		passes.some((pass) => pass.descriptor.typeAwareEnv !== undefined);
	const outcomes = isLoneSplitPass ? withoutUnusedDirectives(eslint) : eslint;
	return writeEslintReport(outcomes, {
		agents: options.agents,
		cached: staged.resolveSkippedVerdicts?.(passes, filesWithUnusedDirectives(outcomes)) ?? [],
		cwd,
		eslintArgs: options.eslintArgs,
	});
}

/**
 * Run a planned run's children: the checks, then for `--fix` the fix child and
 * the formatter.
 *
 * The run prints one ESLint report, once its ESLint children are done: the
 * checks' combined report, or for a `--fix` run that spawned a fix child, that
 * child's report. The fix child re-lints every file the checks reported, under
 * a config that is a superset of theirs, so its report is what survives
 * fixing, and a run that fixed everything it found passes. A check child that
 * failed fatally or died stays in the report, so the run still prints its
 * error and exits 2. As before, a failed oxlint fix spawns no ESLint fix child.
 *
 * @param stages - The planned run and its budget.
 * @returns The process exit code.
 */
async function runStages(stages: RunStages): Promise<number> {
	const { budget, commands, cwd, formatCommand, staged } = stages;
	const { resolveFixChild } = staged;
	if (resolveFixChild === undefined) {
		// The format check reads files nothing else writes, so it runs
		// alongside the lint checks. A fix run writes instead, after the lint
		// fixes (below).
		const checkCommands = formatCommand === undefined ? commands : [...commands, formatCommand];
		const checkOnly = await runChecks(checkCommands, stages);
		const eslint = [...checkOnly.eslint, ...replayedOutcomes(checkOnly.passes)];
		return firstFailure(
			checkOnly.code,
			await reportEslint({ eslint, passes: checkOnly.passes }, stages),
		);
	}

	// oxlint writes the files the ESLint checks read, so it goes first and
	// alone; the checks then lint what it left behind, exactly as they would in
	// a check run.
	const byBin = Object.groupBy(commands, (command) => command.bin);
	const oxlintCode = await execute(byBin.oxlint ?? [], cwd, true, { budget });
	const checks = await runChecks(byBin.eslint ?? [], stages);

	const fixChild = resolveFixChild(checks.passes);
	// A skipped pass's cached results stand in for its child. A fix child
	// re-lints every file they report, so its report replaces them too.
	let reported: Pick<CheckOutcome, "eslint" | "passes"> = {
		eslint: [...checks.eslint, ...replayedOutcomes(checks.passes)],
		passes: checks.passes,
	};
	let fixCode = 0;
	if (fixChild !== undefined && oxlintCode === 0) {
		// A failed check child stays in the report: the fix child's report
		// replaces only the checks' results.
		reported = {
			eslint: reported.eslint.filter((outcome) => outcome.kind !== "results"),
			passes: [],
		};
		fixCode = await execute([fixChild], cwd, true, {
			budget,
			sink: collectOutcomes(reported.eslint),
		});
	}

	const lintCode = firstFailure(
		oxlintCode,
		checks.code,
		fixCode,
		await reportEslint(reported, stages),
	);

	// Formatting goes last, so it settles whatever the lint fixes wrote.
	if (formatCommand === undefined) {
		return lintCode;
	}

	const formatCode = await execute([formatCommand], cwd, true, { budget });
	return firstFailure(lintCode, formatCode);
}

/**
 * The oxfmt config module the run formats with. The oxfmt pass is on when the
 * project runs oxfmt as its own tool (an `oxfmt.config.ts` or
 * `oxfmt.config.mts`, found the way oxfmt finds it), unless `--no-oxfmt` or a
 * single-engine flag (`--eslint`, `--oxlint`) says otherwise.
 *
 * @param options - The parsed CLI options.
 * @param cwd - The working directory.
 * @returns The config module path, or `undefined` to skip the pass.
 * @throws {CliError} When one directory holds more than one oxfmt config.
 */
function findOxfmtModule(options: LintCliOptions, cwd: string): string | undefined {
	if (!options.oxfmt || options.eslint || options.oxlint) {
		return undefined;
	}

	let config: ReturnType<typeof findOxfmtConfig>;
	try {
		config = findOxfmtConfig(cwd);
	} catch (err) {
		throw new CliError(err instanceof Error ? err.message : String(err));
	}

	return config?.isModule === true ? config.path : undefined;
}
