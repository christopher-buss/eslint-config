import fs from "node:fs";
import path from "node:path";

import { parseArguments } from "../src/lint-cli/lib/cli/options.ts";
import type { RunContext } from "../src/lint-cli/lib/context.ts";
import { resolveRunContext } from "../src/lint-cli/lib/context.ts";
import type { EslintSink } from "../src/lint-cli/lib/exec/execute.ts";
import type { CommandPlan } from "../src/lint-cli/lib/plan/compose.ts";
import { compose, composePasses } from "../src/lint-cli/lib/plan/compose.ts";
import type { MemoryFacts } from "../src/lint-cli/lib/plan/heap.ts";
import type { StagedPlan } from "../src/lint-cli/lib/plan/plan.ts";
import { plan } from "../src/lint-cli/lib/plan/plan.ts";
import type { PassPlan } from "../src/lint-cli/lib/plan/sizing.ts";
import type { EslintOutcome } from "../src/lint-cli/lib/report/protocol.ts";

/** How a fixture run differs from the defaults. */
export interface ComposeInDirectoryOptions {
	/** The process environment the run sees. Defaults to empty. */
	environment?: NodeJS.ProcessEnv;
	/** The machine's memory facts. Defaults to {@link TEST_MEMORY}. */
	memory?: MemoryFacts;
	/**
	 * Whether the run may mutate — spawn the builder, delete caches, write
	 * state. Defaults to false, which is what `--print` does.
	 */
	mutate?: boolean;
}

/**
 * A fixed machine for the fixtures, so no plan depends on the host's memory: a
 * 4 GB default heap and a budget of 64 GB, which holds eight `auto` workers at
 * 8 GB each — more than the type-aware cap, so it never narrows a fixture.
 */
export const TEST_MEMORY: MemoryFacts = { availableMb: 131_072, defaultHeapMb: 4096 };

/**
 * Every pass a staged plan runs, in run order, resolving the deferred stage
 * (TypeScript builder and all) as the executor would. Staging is a spawn-timing
 * detail; a test asserting on what a run *does* wants the whole list.
 *
 * @param staged - The staged plan.
 * @returns The planned passes, eager stage first.
 */
export function allPasses(staged: StagedPlan): Array<PassPlan> {
	return [...staged.eager.passes, ...(staged.resolveDeferred?.() ?? [])];
}

/**
 * A sink that appends each ESLint outcome to a list.
 *
 * @param outcomes - The list to fill.
 * @returns The sink to hand `execute`.
 */
export function collect(outcomes: Array<EslintOutcome>): EslintSink {
	return (outcome) => {
		outcomes.push(outcome);
	};
}

/**
 * Describe a run against a fixture directory. Defaults match `--print`: an
 * empty environment and no mutation.
 *
 * @param directory - The fixture project root.
 * @param options - Environment and mutation overrides.
 * @returns The run context to hand to the module under test.
 */
export function runContext(
	directory: string,
	{ environment = {}, mutate = false }: ComposeInDirectoryOptions = {},
): RunContext {
	return resolveRunContext(directory, environment, mutate);
}

/**
 * Plan and compose a run against a fixture directory, the way the CLI does.
 *
 * The single place the lint-cli tests cross the plan/compose seam, so a change
 * to how a run is described lands here rather than at every call site. The git
 * worktree environment is cleared throughout, or `git ls-files` would resolve
 * against the repository the tests themselves live in instead of the fixture.
 *
 * @param argv - The CLI arguments (without the node/bin prefix).
 * @param directory - The fixture project root.
 * @param options - Environment and mutation overrides.
 * @returns The composed command plan.
 */
export function composeInDirectory(
	argv: Array<string>,
	directory: string,
	{ environment = {}, memory = TEST_MEMORY, mutate = false }: ComposeInDirectoryOptions = {},
): CommandPlan {
	const options = parseArguments(argv, environment);
	const staged = plan(options, runContext(directory, { environment, mutate }), { memory });
	const eager = compose(staged.eager, options);
	if (staged.resolveDeferred === undefined) {
		return eager;
	}

	// A staged run composes its type-aware pass separately, after the eager
	// children would have spawned. Tests assert on the whole run, so flatten
	// the two stages back into one plan the way the terminal sees them.
	const deferred = composePasses(staged.resolveDeferred(), staged.eager, options);
	return {
		commands: [...eager.commands, ...deferred.commands],
		notice: joinNotices(eager.notice, deferred.notice),
	};
}

/**
 * Write a cache file, creating its directory first. The runner keeps its ESLint
 * caches in its state directory, which a fresh fixture does not have yet.
 *
 * @param filePath - The cache file to write.
 * @param content - What the file holds; an empty cache by default.
 */
export function writeCacheFile(filePath: string, content = "{}"): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, content);
}

/**
 * Write a fake `eslint` package into a fixture's `node_modules`: the module
 * from {@link fakeEslintModule} for the runner's ESLint worker, and a bin for
 * anything that still runs ESLint's CLI.
 *
 * @param directory - The fixture project root.
 * @param lintBody - The body of `lintFiles`.
 * @param binBody - The source of the CLI bin.
 */
export function writeFakeEslint(directory: string, lintBody = "", binBody = ""): void {
	const packageDirectory = path.join(directory, "node_modules", "eslint");
	fs.mkdirSync(packageDirectory, { recursive: true });
	fs.writeFileSync(
		path.join(packageDirectory, "package.json"),
		JSON.stringify({
			name: "eslint",
			bin: { eslint: "bin.js" },
			main: "index.mjs",
			version: "0.0.0",
		}),
	);
	fs.writeFileSync(path.join(packageDirectory, "bin.js"), binBody);
	fs.writeFileSync(path.join(packageDirectory, "index.mjs"), fakeEslintModule(lintBody));
}

function joinNotices(...notices: Array<string | undefined>): string | undefined {
	const present = notices.filter((notice) => notice !== undefined);
	return present.length > 0 ? present.join("") : undefined;
}

/**
 * The source of a fake `eslint` module: an `ESLint` class whose
 * `lintFiles(patterns)` runs `lintBody` with `options` (the options the worker
 * built it with), `fs` and `process` in scope, and returns no results unless
 * the body returns its own. Its formatter prints one `<file>:<line> <rule>`
 * line per message.
 *
 * @param lintBody - The body of `lintFiles`.
 * @returns The module source.
 */
function fakeEslintModule(lintBody: string): string {
	return [
		'import fs from "node:fs";',
		'import process from "node:process";',
		"export class ESLint {",
		"constructor(options) { this.options = options; }",
		"async lintFiles(patterns) {",
		"const { options } = this;",
		lintBody,
		"return [];",
		"}",
		"getRulesMetaForResults() { return {}; }",
		"async loadFormatter() {",
		"return { format: (results) => results.flatMap((result) => result.messages.map(",
		'(message) => result.filePath + ":" + message.line + " " + message.ruleId,',
		")).join(String.fromCharCode(10)) };",
		"}",
		"static async outputFixes() {}",
		"}",
		"",
	].join(String.fromCharCode(10));
}
