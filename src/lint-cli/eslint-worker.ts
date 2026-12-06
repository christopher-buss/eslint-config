/**
 * ESLint worker for the lint runner. Spawned as `node <this file>` with an IPC
 * channel; the runner sends one {@link EslintWorkerRequest} over it, and this
 * process lints through the consumer's ESLint Node API, replies once with the
 * results (or the fatal error) and exits.
 *
 * The request never touches the command line, so the command line that launches
 * this process has the same length however many files the run lints.
 */
import type { ESLint } from "eslint";
import module from "node:module";
import path from "node:path";
import process from "node:process";

import { isRecord } from "../guards.ts";
import type { EslintInstall } from "./lib/exec/eslint-install.ts";
import { importEslint, resolveEslintInstall } from "./lib/exec/eslint-install.ts";
import type { EslintWorkerReply, EslintWorkerRequest, RulesMeta } from "./lib/report/protocol.ts";
import { isWorkerRequest } from "./lib/report/protocol.ts";

/** The subset of an `ESLint` instance this worker uses. */
interface EslintLike {
	getRulesMetaForResults: (results: Array<ESLint.LintResult>) => RulesMeta;
	lintFiles: (patterns: Array<string>) => Promise<Array<ESLint.LintResult>>;
}

/** The subset of the `ESLint` class this worker uses. */
interface EslintClass {
	new (options: Record<string, unknown>): EslintLike;
	fromOptionsModule: (optionsUrl: URL) => Promise<EslintLike>;
	outputFixes: (results: Array<ESLint.LintResult>) => Promise<void>;
}

/** The exit code after a fatal reply, as ESLint's own bin uses. */
const FATAL_EXIT = 2;

/**
 * Whether an imported module exposes the `ESLint` class this worker uses.
 *
 * @param value - The imported module's namespace.
 * @returns Whether the namespace carries an `ESLint` class.
 */
function isEslintModule(value: unknown): value is { ESLint: EslintClass } {
	return (
		isRecord(value) &&
		typeof value["ESLint"] === "function" &&
		typeof Reflect.get(value["ESLint"], "outputFixes") === "function"
	);
}

/**
 * The version of an ESLint installation, for the fatal-error banner.
 *
 * @param install - The installation.
 * @returns Its version, or `unknown`.
 */
function versionOf(install: EslintInstall | undefined): string {
	if (install === undefined) {
		return "unknown";
	}

	try {
		const manifest: unknown = install.requireFrom(path.join(install.root, "package.json"));
		return isRecord(manifest) && typeof manifest["version"] === "string"
			? manifest["version"]
			: "unknown";
	} catch {
		return "unknown";
	}
}

/**
 * Whether a required message module is the template function ESLint ships.
 *
 * @param value - The module's exports.
 * @returns Whether it can render a message.
 */
function isTemplate(value: unknown): value is (data: unknown) => string {
	return typeof value === "function";
}

/**
 * The message ESLint's own bin prints for an error: its message template when
 * it has one, else its stack.
 *
 * @param err - The thrown value.
 * @param install - The ESLint installation whose templates to use.
 * @returns The rendered template, the stack, or the value as a string.
 */
function errorMessage(err: unknown, install: EslintInstall | undefined): string {
	if (!isRecord(err)) {
		return String(err);
	}

	const template = err["messageTemplate"];
	if (install !== undefined && typeof template === "string") {
		try {
			const render: unknown = install.requireFrom(
				path.join(install.root, "messages", `${template}.js`),
			);
			if (isTemplate(render)) {
				return render(err["messageData"] ?? {});
			}
		} catch {
			// Fall back to the stack, as ESLint does.
		}
	}

	return typeof err["stack"] === "string" ? err["stack"] : JSON.stringify(err);
}

/**
 * The ESLint options as a `data:` URL module that adds the `--quiet` function
 * options ESLint's CLI sets: a fix predicate that applies only the fixes of
 * errors, and a rule filter that runs only the error rules. A function cannot
 * be cloned into ESLint's worker threads, but a module URL can: each thread
 * imports it again.
 *
 * @param options - The plain ESLint options.
 * @param errorRulesOnly - Whether to add the rule filter.
 * @returns The module's URL, or `undefined` when no function option applies.
 */
function quietOptionsModule(
	options: Record<string, unknown>,
	errorRulesOnly: boolean,
): undefined | URL {
	const functions: Array<string> = [];
	if (options["fix"] === true) {
		functions.push("fix: ({ severity }) => severity === 2");
	}

	if (errorRulesOnly) {
		functions.push("ruleFilter: ({ severity }) => severity === 2");
	}

	if (functions.length === 0) {
		return undefined;
	}

	const source = `export default { ...${JSON.stringify(options)}, ${functions.join(", ")} };`;
	return new URL(`data:text/javascript,${encodeURIComponent(source)}`);
}

/**
 * Lint what the runner asked for.
 *
 * @param request - The runner's request.
 * @param install - The consumer's ESLint installation.
 * @returns The results reply.
 * @rejects {Error} Whatever ESLint throws.
 */
async function lint(
	request: EslintWorkerRequest,
	install: EslintInstall,
): Promise<EslintWorkerReply> {
	const eslintModule = await importEslint(install);
	if (!isEslintModule(eslintModule)) {
		throw new Error("eslint did not export an ESLint class");
	}

	const { ESLint: Eslint } = eslintModule;
	const options = { ...request.options, cwd: request.cwd };
	// Only `--quiet` needs function options, so only it pays for the module.
	const optionsModule =
		request.quiet === undefined
			? undefined
			: quietOptionsModule(options, request.quiet.errorRulesOnly);
	const eslint =
		optionsModule === undefined
			? new Eslint(options)
			: await Eslint.fromOptionsModule(optionsModule);
	const results = await eslint.lintFiles(request.targets);
	if (request.options.fix) {
		await Eslint.outputFixes(results);
	}

	const rulesMeta = eslint.getRulesMetaForResults(results);
	return {
		kind: "results",
		results: results.map(({ output: _output, source: _source, ...rest }) => rest),
		rulesMeta,
	};
}

/**
 * Answer one request.
 *
 * @param message - The runner's message.
 * @returns The reply.
 */
async function answer(message: unknown): Promise<EslintWorkerReply> {
	let install: EslintInstall | undefined;
	try {
		if (!isWorkerRequest(message)) {
			throw new TypeError("isentinel-lint: the ESLint worker got an invalid request");
		}

		install = resolveEslintInstall(message.cwd);
		return await lint(message, install);
	} catch (err) {
		return { kind: "fatal", message: errorMessage(err, install), version: versionOf(install) };
	}
}

function main(): void {
	// ESLint's own bin enables this; the worker stands in for that bin.
	module.enableCompileCache();

	process.once("message", (message) => {
		void answer(message).then((reply) => {
			process.exitCode = reply.kind === "fatal" ? FATAL_EXIT : 0;
			process.send?.(reply, () => {
				process.disconnect();
			});
		});
	});
}

main();
