import type { PassHeap } from "../plan/heap.ts";
import type { EslintRequest } from "../report/protocol.ts";
import type { EslintArgs } from "./eslint-args.ts";

/**
 * Which type-aware ESLint cache/builder a pass targets. `"off"` is the
 * syntactic-only fast pass, `"only"` the type-aware pass; the full config
 * (env unset) is represented by `undefined`.
 */
export type TypeAwareMode = "off" | "only";

/**
 * User-selectable `--type-aware` value. `"full"` forces today's single
 * full-config pass (the escape hatch); omitting the flag selects the default
 * concurrent two-pass mode.
 */
export type TypeAwareOption = "full" | "off" | "only";

/**
 * Logical identifier for each linter child the runner drives. `"fast"` and
 * `"typed"` are the two ESLint passes of the default concurrent mode.
 */
export type ToolLabel = "eslint" | "fast" | "oxc" | "oxfmt" | "typed";

/** Logical binary name resolved from the consumer's `node_modules`. */
export type ToolBin = "eslint" | "oxfmt" | "oxlint";

/**
 * Fully parsed and validated `isentinel-lint` invocation. All ambiguity has
 * been resolved by `parseArguments` before this shape is produced.
 */
export interface LintCliOptions {
	/** Emit agent-friendly output for both linters. */
	agents: boolean;
	/** Whether ESLint should use its on-disk cache. */
	cache: boolean;
	/** Explicit `--concurrency` override; bypasses the heuristic when set. */
	concurrency: "off" | number | undefined;
	/** Run only ESLint. */
	eslint: boolean;
	/** The ESLint arguments from `--eslint-args` or `--eslint -- <args>`. */
	eslintArgs: EslintArgs;
	/**
	 * The `--files0-from` source: a file path, or `-` for stdin. While set and
	 * unread, {@link LintCliOptions.paths} is empty rather than `["."]`; the
	 * runner fills it from the list (see `readFileList`).
	 */
	filesFrom: string | undefined;
	/**
	 * Apply fixes. The ESLint passes still run as checks; one further ESLint
	 * child then fixes the files they reported messages on.
	 */
	fix: boolean;
	/**
	 * Run the oxfmt pass when the project has an `oxfmt.config.*` file (the
	 * standalone formatter setup). `--no-oxfmt` turns it off.
	 */
	oxfmt: boolean;
	/** Whether to pass `--type-aware` to oxlint. */
	oxlint: boolean;
	/** Extra arguments forwarded verbatim to oxlint. */
	oxlintArgs: Array<string>;
	/** When false, omit `--type-aware` from the oxlint invocation. */
	oxlintTypeAware: boolean;
	/**
	 * Target paths to lint. Defaults to `["."]` unless `--files0-from` supplies
	 * them, where an empty list stays empty.
	 */
	paths: Array<string>;
	/** Print the composed command lines instead of running them. */
	print: boolean;
	/**
	 * Explicit `--type-aware` selection. `undefined` means the default
	 * concurrent two-pass mode (fast + typed).
	 */
	typeAware: TypeAwareOption | undefined;
}

/**
 * The workers one child asks the machine budget for, and what the engine calls
 * them.
 */
export interface WorkerDemand {
	/** The most workers the child can use: the planned count. */
	maxWorkers: number;
	/**
	 * What one worker is expected to use, in MB, until the budget learns it.
	 */
	memoryPerWorkerMb: number;
	/**
	 * The pass the budget learns the cost under, such as `eslint-typed`.
	 * `undefined` learns nothing: the lease always counts
	 * {@link WorkerDemand.memoryPerWorkerMb}, and its release reports no peak.
	 */
	pass: string | undefined;
	/**
	 * What the engine runs them as: ESLint's `concurrency` workers, or
	 * oxlint's `--threads`.
	 */
	unit: "threads" | "workers";
}

/**
 * An oxlint or oxfmt child: the engine's CLI, launched through the bootstrap.
 */
export interface EngineCommand extends ChildBase {
	/** Logical arguments (paths and flags), excluding the binary itself. */
	args: Array<string>;
	/** Logical binary name, resolved to a real path at spawn time. */
	bin: "oxfmt" | "oxlint";
}

/**
 * An ESLint child: the ESLint worker, which lints through the Node API and
 * replies with its results.
 */
export interface EslintCommand extends ChildBase {
	/**
	 * The agent formatter `--print` names, or `undefined` when the report is
	 * not agent-shaped.
	 */
	agentsFormatterPath: string | undefined;
	bin: "eslint";
	/** The typed ESLint arguments, which `--print` renders back as flags. */
	eslintArgs: EslintArgs;
	/** What the worker lints, and how. */
	request: EslintRequest;
}

/** A single linter child process, described independently of the shell. */
export type ChildCommand = EngineCommand | EslintCommand;

/**
 * Resolved inputs for composing the ESLint child. The `cacheLocation`,
 * `eslintLabel` and `typeAwareEnv` triple comes from the pass descriptor, so it
 * is set once per pass rather than restated across the mode branches.
 */
export interface ComposeContext {
	/** Absolute path to the agent ESLint formatter (resolved lazily). */
	agentsFormatterPath: string;
	/** ESLint cache file for this pass. */
	cacheLocation: string;
	/** Whether the process is running in CI (`process.env.CI`). */
	ci: boolean;
	/** Concurrency value passed to ESLint's `--concurrency`. */
	concurrency: "off" | number;
	/**
	 * The number of files the child is sized for. Sets the size its machine
	 * budget cost is learned under when it builds a TypeScript program.
	 */
	dirtyCount: number;
	/** Label for the composed ESLint child (`eslint`, `fast` or `typed`). */
	eslintLabel: ToolLabel;
	/**
	 * Whether this child applies fixes. Only the one narrow child a `--fix` run
	 * spawns after its checks sets this; the check children of that same run
	 * never write, which is what lets them stay concurrent.
	 */
	fix: boolean;
	/**
	 * The heap the child runs with: its `NODE_OPTIONS` and whether the runner
	 * watches it for an out-of-memory report. `undefined` for a child that
	 * builds no TypeScript program.
	 */
	heap: PassHeap | undefined;
	/** Target paths to lint. */
	paths: Array<string>;
	/**
	 * Silence the preset's config warnings in this child, because another
	 * child of the same run prints them.
	 */
	quietWarnings?: boolean;
	/**
	 * Turn on the unused-directive reports the split config turns off. Set for
	 * each split pass: the combine step settles their reports across both
	 * passes (see `combineResults`), and the runner drops them from a split
	 * pass run alone, so its config and cache match the two-pass run's.
	 */
	reportUnusedDirectives?: boolean;
	/**
	 * Value for the ESLint child's `ESLINT_TYPE_AWARE`. `undefined` leaves it
	 * unset (the full config).
	 */
	typeAwareEnv: TypeAwareMode | undefined;
}

/** Resolved inputs for composing the oxlint child. */
export interface OxlintComposeContext {
	/** Whether oxlint should receive `--type-aware`. */
	oxlintTypeAware: boolean;
	/** Target paths to lint. */
	paths: Array<string>;
	/**
	 * The threads oxlint asks the machine budget for. `undefined` leases
	 * nothing and leaves oxlint's thread count alone.
	 */
	threads?: number | undefined;
}

/** What every child the runner drives has, whatever it runs. */
interface ChildBase {
	/**
	 * Environment overrides layered on top of `process.env` at spawn time. A
	 * value of `undefined` explicitly REMOVES the variable from the child (Node
	 * drops undefined env entries), so an inherited `ESLINT_TYPE_AWARE` cannot
	 * leak into the full-config pass.
	 */
	env: Record<string, string | undefined>;
	/** Prefix/name used for concurrently output and logging. */
	label: ToolLabel;
	/**
	 * Whether the runner reads the child's stderr for an out-of-memory report
	 * and adds a hint that names the heap setting (see `PassHeap.watch`).
	 */
	watchHeap: boolean;
	/**
	 * What the child asks the machine budget for. The runner leases it just
	 * before the spawn and starts the child with the workers it was granted.
	 * `undefined` for a child that is not leased.
	 */
	workers?: undefined | WorkerDemand;
}

/**
 * User-facing error. When thrown from the runner the message is printed
 * without a stack trace and the process exits non-zero.
 */
export class CliError extends Error {
	public override name = "CliError";
}
