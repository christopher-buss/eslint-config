// cspell:words CLAUDECODE NVIM
import type { ParserOptions } from "@typescript-eslint/parser";

import type { Linter } from "eslint";
import { findUp, findUpSync } from "find-up-simple";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { isMainThread } from "node:worker_threads";
import type { FormatConfig, JsdocConfig } from "oxfmt";
import type { SetRequired, UndefinedOnPartial } from "type-fest";

import type { TypeAwareSplitMode } from "./eslint/type-aware-split.ts";
import type { OptionsConfig } from "./eslint/types.ts";
import { expandBraces } from "./formatted-files.ts";
import { GLOB_ROOT, GLOB_ROOT_EXCLUDE, GLOB_SRC_EXT } from "./globs.ts";
import { isRecord, isStringArray } from "./guards.ts";
import type { EditorConfigOverride } from "./prettier-config.ts";
import { editorConfigOverrides } from "./prettier-config.ts";
import { QUIET_WARNINGS_ENV } from "./quiet-warnings.ts";
import { isPackageInstalled } from "./resolve-package.ts";
import type { Awaitable, TypedFlatConfigItem } from "./types.ts";

export type ExtractRuleOptions<T> = T extends Linter.RuleEntry<infer U> ? U : never;

type AgentMatcher = (environment: NodeJS.ProcessEnv) => boolean;

type AgentCheck = AgentMatcher | string;

type ModuleImport<T> = Promise<T | { default: T }>;

type Parser = NonNullable<TypedFlatConfigItem["languageOptions"]>["parser"];

export const require = createRequire(import.meta.url);

/**
 * Load a module synchronously, preserving its named and default exports.
 *
 * @template T - The type of the module's exports.
 * @param specifier - The module to load.
 * @returns The module's exports.
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- The caller supplies the type of the module's exports.
export function loadModuleSync<T = unknown>(specifier: string): T {
	const loaded: unknown = require(specifier);
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- require() does not expose the type of the module's exports.
	return loaded as T;
}

/**
 * Resolves the workspace root directory.
 *
 * The root is the directory containing `pnpm-workspace.yaml`. When no workspace
 * file exists anywhere up the tree the project is standalone, so the cwd is its
 * own root.
 *
 * @param cwd - The directory to resolve from, defaulting to the current
 *   working directory.
 * @returns The absolute path of the workspace root directory.
 */
export async function findWorkspaceRoot(cwd = process.cwd()): Promise<string> {
	const workspaceFile = await findUp("pnpm-workspace.yaml", { cwd });
	return workspaceFile === undefined ? cwd : path.dirname(workspaceFile);
}

/**
 * Synchronous {@link findWorkspaceRoot}, for the oxlint factory.
 *
 * The oxlint factory is synchronous, so it cannot await the async variant.
 *
 * @param cwd - The directory to resolve from, defaulting to the current
 *   working directory.
 * @returns The absolute path of the workspace root directory.
 */
export function findWorkspaceRootSync(cwd = process.cwd()): string {
	const workspaceFile = findUpSync("pnpm-workspace.yaml", { cwd });
	return workspaceFile === undefined ? cwd : path.dirname(workspaceFile);
}

/**
 * Whether the environment signals a CI run. Treats an unset, empty, `"false"`
 * or `"0"` `CI` value as not-CI, so a deliberately falsy `CI=false` is honoured
 * rather than read as truthy.
 *
 * @param environment - The environment variables to inspect.
 * @returns Whether CI is active.
 */
export function isCi(environment: NodeJS.ProcessEnv = process.env): boolean {
	const value = environment["CI"];
	return value !== undefined && value !== "" && value !== "false" && value !== "0";
}

export const parserPlain = {
	meta: {
		name: "parser-plain",
	},
	parseForESLint: (code: string) => {
		return {
			ast: {
				body: [],
				comments: [],
				loc: { end: code.length, start: 0 },
				range: [0, code.length],
				tokens: [],
				type: "Program",
			},
			scopeManager: null,
			services: { isPlain: true },
			visitorKeys: {
				Program: [],
			},
		};
	},
};

export type ResolvedOptions<T> = T extends boolean ? never : NonNullable<T>;

/**
 * Combine array and non-array configs into a single array.
 *
 * @param configs - The configs to combine.
 * @returns The combined array.
 */
export async function combine(
	...configs: Array<Awaitable<Array<TypedFlatConfigItem> | TypedFlatConfigItem>>
): Promise<Array<TypedFlatConfigItem>> {
	const resolved = await Promise.all(configs.map(async (config) => config));
	return resolved.flat();
}

/**
 * Default `allowDefaultProject` globs for roblox projects. Their tsconfig
 * roots at `src`, so root-level `.ts` files are always out of project.
 */
export const ROBLOX_OUT_OF_PROJECT_FILES = ["*.js", "*.ts", ".*.js", ".*.ts"];

/**
 * Default `allowDefaultProject` globs outside roblox. The `@isentinel/tsconfig`
 * `include` covers root-level `.ts` files, and typescript-eslint rejects a
 * file that is both in project and in `allowDefaultProject`. Dotfiles and
 * `.js` files stay out of project.
 */
export const OUT_OF_PROJECT_FILES = ["*.js", ".*.js", ".*.ts"];

export function createTsParser({
	componentExtensions = [],
	configName,
	files,
	ignores,
	outOfProjectFiles,
	parser,
	parserOptions = {},
	parserOptionsNonTypeAware = {},
	parserOptionsTypeAware = {},
	tsconfigPath,
	typeAware,
}: UndefinedOnPartial<{
	componentExtensions?: Array<string>;
	configName: string;
	files: Array<Array<string> | string>;
	ignores?: Array<string>;
	outOfProjectFiles?: Array<string>;
	parser: Parser;
	parserOptions?: ParserOptions;
	parserOptionsNonTypeAware?: ParserOptions;
	parserOptionsTypeAware?: ParserOptions;
	tsconfigPath?: string;
	typeAware: boolean;
}>): TypedFlatConfigItem {
	return {
		name: `isentinel/${configName}/${typeAware ? "type-aware-parser" : "parser"}`,
		files,
		ignores: ignores ?? [],
		languageOptions: {
			parser,
			parserOptions: {
				ecmaVersion: "latest",
				extraFileExtensions: componentExtensions.map((extension) => `.${extension}`),
				sourceType: "module",
				useJSXTextNode: true,
				...(typeAware
					? {
							projectService: {
								allowDefaultProject:
									outOfProjectFiles ?? ROBLOX_OUT_OF_PROJECT_FILES,
								defaultProject: tsconfigPath,
							},
							tsconfigRootDir: process.cwd(),
							...parserOptionsTypeAware,
						}
					: {
							program: null,
							project: false,
							projectService: false,
							...parserOptionsNonTypeAware,
						}),
				...parserOptions,
			},
		},
	};
}

/**
 * Packages that give Oxlint a type-aware backend, in the order Oxlint tries
 * them.
 */
export const TYPE_AWARE_BACKENDS = ["tsrs", "oxlint-tsgolint"] as const;

/**
 * Whether a type-aware Oxlint backend is installed: `tsrs` (its `tsrs-lint`
 * binary) or `oxlint-tsgolint`.
 *
 * @param cwd - The directory to resolve from. Defaults to the process cwd.
 * @returns Whether either backend is resolvable.
 */
export function hasTypeAwareBackend(cwd: string = process.cwd()): boolean {
	return TYPE_AWARE_BACKENDS.some((name) => isPackageInstalled(name, cwd));
}

export async function ensurePackages(packages: Array<string | undefined>): Promise<void> {
	if (isCi() || !process.stdout.isTTY) {
		return;
	}

	const nonExistingPackages = packages.filter(
		(index): index is string => index !== undefined && !isPackageInstalled(index),
	);
	if (nonExistingPackages.length === 0) {
		return;
	}

	const prompts = await import("@clack/prompts");
	const result = await prompts.confirm({
		message: `${nonExistingPackages.length === 1 ? "Package is" : "Packages are"} required for this config: ${nonExistingPackages.join(", ")}. Do you want to install them?`,
	});
	if (result === true) {
		await import("@antfu/install-pkg").then(async (index) => {
			return index.installPackage(nonExistingPackages, { dev: true });
		});
	}
}

/**
 * Resolve options with default values. Handles the pattern where `true` means
 * "use defaults", `false` disables the feature, and objects are used as-is.
 *
 * @template T - The type of the defaults object.
 * @param value - The option value (true | false | undefined | object).
 * @param defaults - Default values to use when value is true or undefined.
 * @returns The resolved options.
 */
export function resolveWithDefaults<T>(value: boolean | T | undefined, defaults: T): false | T {
	if (value === false) {
		return false;
	}

	if (value === true || value === undefined) {
		return defaults;
	}

	return value;
}

/**
 * Finds the Node major version the linted project targets.
 *
 * The shared `settings.n.version` / `settings.node.version` values win, so the
 * setting `eslint-plugin-n` already reads doubles as the override for every
 * version-gated rule in the preset. Failing that, this walks up from `cwd` for
 * the nearest `package.json` that declares a version — leaf manifests in a
 * workspace frequently omit the field and leave it to the root, so a manifest
 * without it is skipped rather than treated as an answer.
 *
 * A range that cannot be parsed resolves to `undefined`, which leaves
 * version-gated rules off rather than enabling them for a runtime that cannot
 * support them.
 *
 * @param settings - Shared ESLint/oxlint settings to read the override from.
 * @param cwd - Directory to start searching from.
 * @returns The targeted Node major, or `undefined` when nothing declares one.
 */
export function resolveNodeMajor(
	settings?: Readonly<Record<string, unknown>>,
	cwd: string = process.cwd(),
): number | undefined {
	const configured = readSettingsNodeVersion(settings);
	if (configured !== undefined) {
		return parseNodeMajor(configured);
	}

	let searchFrom = cwd;

	while (true) {
		const manifestPath = findUpSync("package.json", { cwd: searchFrom });
		if (manifestPath === undefined) {
			return undefined;
		}

		let manifest: Record<string, unknown> = {};
		try {
			const parsed: unknown = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
			if (isRecord(parsed)) {
				manifest = parsed;
			}
		} catch {
			// An unreadable or malformed manifest tells us nothing; keep walking.
		}

		const range = readNodeRange(manifest);
		if (range !== undefined) {
			return parseNodeMajor(range);
		}

		const parent = path.dirname(path.dirname(manifestPath));
		if (parent === searchFrom) {
			return undefined;
		}

		searchFrom = parent;
	}
}

export function resolveSubOptions<K extends keyof OptionsConfig>(
	options: OptionsConfig,
	key: K,
): ResolvedOptions<OptionsConfig[K]> {
	const optionValue = options[key];
	const resolved =
		optionValue === true || optionValue === false || optionValue === undefined
			? {}
			: optionValue;
	// `ResolvedOptions` is a conditional type the compiler cannot derive from the
	// runtime narrowing above; the value is the resolved object either way.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- generic conditional-type erasure
	return resolved as ResolvedOptions<OptionsConfig[K]>;
}

export function toSourceGlob(glob: string): string {
	const suffix = glob.endsWith("**") ? `/*.${GLOB_SRC_EXT}` : `.${GLOB_SRC_EXT}`;
	return `${glob}${suffix}`;
}

export function getOverrides(
	options: OptionsConfig,
	key: keyof OptionsConfig,
): {
	files?: NonNullable<TypedFlatConfigItem["files"]>;
	filesTypeAware?: NonNullable<TypedFlatConfigItem["files"]>;
	ignoresTypeAware?: NonNullable<TypedFlatConfigItem["ignores"]>;
	overrides: NonNullable<TypedFlatConfigItem["rules"]>;
	overridesTypeAware: NonNullable<TypedFlatConfigItem["rules"]>;
} {
	const sub = resolveSubOptions(options, key);
	if (!isRecord(sub)) {
		return { overrides: {}, overridesTypeAware: {} };
	}

	// `sub` is a resolved sub-option object; its optional fields carry the types
	// declared on the public `OptionsConfig`, which the widened `key` erases.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- typed sub-option fields erased by the generic key
	const shape = sub as {
		files?: NonNullable<TypedFlatConfigItem["files"]>;
		filesTypeAware?: NonNullable<TypedFlatConfigItem["files"]>;
		ignoresTypeAware?: NonNullable<TypedFlatConfigItem["ignores"]>;
		overrides?: NonNullable<TypedFlatConfigItem["rules"]>;
		overridesTypeAware?: NonNullable<TypedFlatConfigItem["rules"]>;
	};

	return {
		...(shape.files === undefined ? {} : { files: shape.files }),
		...(shape.filesTypeAware === undefined ? {} : { filesTypeAware: shape.filesTypeAware }),
		...(shape.ignoresTypeAware === undefined
			? {}
			: { ignoresTypeAware: shape.ignoresTypeAware }),
		overrides: { ...shape.overrides },
		overridesTypeAware: { ...shape.overridesTypeAware },
	};
}

export function getTsConfig(tsconfigPath?: string): string | undefined {
	if (tsconfigPath !== undefined) {
		return tsconfigPath;
	}

	// Check if tsconfig.json exists in the project root
	const rootTsConfig = path.join(process.cwd(), "tsconfig.json");

	if (fs.existsSync(rootTsConfig)) {
		return rootTsConfig;
	}

	return undefined;
}

export async function interopDefault<T>(dynamicImport: ModuleImport<T>): Promise<T> {
	const resolved = await dynamicImport;
	// Handle both ESM default exports and direct exports
	// Type narrowing for modules with default export
	if (typeof resolved === "object" && resolved !== null && "default" in resolved) {
		return resolved.default;
	}

	return resolved;
}

/**
 * Agent probes, mirroring `unjs/std-env`'s `src/agents.ts` (@50dc652) so the
 * two stay diffable. An entry is either an environment variable that is truthy
 * only inside that agent, or a matcher for the agents that hide in a shared
 * variable. Entries run in std-env's order, one agent per line group.
 *
 * `CLAUDE_CODE_ENTRYPOINT` has no std-env counterpart; it predates this port
 * and stays for the Claude Code versions that set only it.
 */
const AGENT_CHECKS: Array<AgentCheck> = [
	// claude
	"CLAUDECODE",
	"CLAUDE_CODE",
	"CLAUDE_CODE_ENTRYPOINT",
	// replit
	"REPL_ID",
	// gemini
	"GEMINI_CLI",
	// codex
	"CODEX_SANDBOX",
	"CODEX_THREAD_ID",
	// opencode
	"OPENCODE",
	// pi
	environmentMatcher("PATH", /\.pi[/\\]agent/),
	// auggie
	"AUGMENT_AGENT",
	// goose
	"GOOSE_PROVIDER",
	// junie
	"JUNIE_DATA",
	"JUNIE_SHIM_PATH",
	// devin
	environmentMatcher("EDITOR", /devin/),
	// cursor
	"CURSOR_AGENT",
	// kiro
	environmentMatcher("TERM_PROGRAM", /kiro/, { noTty: true }),
];

export interface RootGlobs {
	/** Globs of files that never count as root files. */
	excludes: Array<string>;
	/** Globs of root files. */
	files: Array<string>;
}

/**
 * Whether the process runs inside an AI coding agent session.
 *
 * `AI_AGENT` forces detection on, matching std-env's explicit override. Only
 * picks the `isentinel-lint` output format; it never changes the config.
 *
 * Not a pure function of `environment` — the kiro check also consults
 * `process.stdout.isTTY` (see {@link environmentMatcher}).
 *
 * @param environment - The environment variables to inspect.
 * @returns Whether an agent session was detected.
 */
export function isInAgentSession(environment: NodeJS.ProcessEnv = process.env): boolean {
	if (environment["AI_AGENT"] !== undefined && environment["AI_AGENT"] !== "") {
		return true;
	}

	return AGENT_CHECKS.some((check) => {
		return typeof check === "string" ? Boolean(environment[check]) : check(environment);
	});
}

/**
 * Whether autofixes that rewrite code an agent just wrote should be withheld.
 *
 * Opt-in, and deliberately not tied to {@link isInAgentSession}: merely being
 * an agent is no reason to lint differently — an agent that runs the linter
 * wants the same fixes a human would get. The case this exists for is the
 * wrapper that fixes without anyone reading the diff (an edit hook, a
 * fix-on-save daemon), which knows it is that and can say so.
 *
 * @param environment - The environment variables to inspect.
 * @returns Whether fix suppression was requested.
 */
export function isAgentAutofixDisabled(environment: NodeJS.ProcessEnv = process.env): boolean {
	const value = environment["ESLINT_AGENT_NO_AUTOFIX"];
	return value === "true" || value === "1";
}

/**
 * Whether the process runs inside an editor. `ESLINT_IN_EDITOR` overrides the
 * detection; CI and git hooks are never the editor.
 *
 * @param environment - The environment variables to inspect.
 * @returns Whether an editor was detected.
 */
export function isInEditorEnvironment(environment: NodeJS.ProcessEnv = process.env): boolean {
	// Allow explicit override via environment variable
	const explicitValue = environment["ESLINT_IN_EDITOR"];
	if (explicitValue !== undefined) {
		return explicitValue === "true" || explicitValue === "1";
	}

	if (isCi(environment) || isUnderGitHook(environment)) {
		return false;
	}

	return [
		environment["VSCODE_PID"],
		environment["VSCODE_CWD"],
		environment["JETBRAINS_IDE"],
		environment["VIM"],
		environment["NVIM"],
	].some(Boolean);
}

/**
 * Read the `ESLINT_TYPE_AWARE` environment variable so a wrapper CLI can drive
 * the factory's type-aware split without every consumer wiring the `typeAware`
 * option themselves.
 *
 * Recognized values: `off` selects the non-type-aware pass (drop every
 * type-aware rule and the TypeScript program); `only` selects the
 * type-aware-only pass. `false` is a legacy alias for `off` — the canonical
 * vocabulary is `off`/`only`. Any other value, or an unset variable, has no
 * effect.
 *
 * An explicitly passed `typeAware` option always takes precedence: the factory
 * only consults this variable when the option is left `undefined`.
 *
 * @returns The split mode requested by the environment, or `undefined` when the
 *   variable is unset or holds an unrecognized value.
 */
export function typeAwareSplitFromEnvironment(): TypeAwareSplitMode | undefined {
	const value = process.env["ESLINT_TYPE_AWARE"];
	if (value === "off" || value === "false") {
		return false;
	}

	if (value === "only") {
		return "only";
	}

	return undefined;
}

/**
 * Resolve the `root` option against `GLOB_ROOT`.
 *
 * A `!` pattern that equals an entry already in the list removes that entry.
 * Any other `!` pattern becomes an exclusion, added to `GLOB_ROOT_EXCLUDE`.
 *
 * @param customGlobs - The user's `root` patterns (optional).
 * @returns The root globs and the exclusions to apply beside them.
 */
export function resolveRootGlobs(customGlobs: Array<string> = []): RootGlobs {
	let files = [...GLOB_ROOT];
	const excludes = [...GLOB_ROOT_EXCLUDE];

	for (const pattern of customGlobs) {
		if (!pattern.startsWith("!")) {
			files.push(pattern);
			continue;
		}

		const glob = pattern.slice(1);
		if (files.includes(glob)) {
			files = files.filter((item) => item !== glob);
		} else {
			excludes.push(glob);
		}
	}

	return { excludes, files };
}

/**
 * Rename plugin prefixes in a rule object. Accepts a map of prefixes to rename.
 *
 * @example
 *
 * ```ts
 * import { renameRules } from "@antfu/eslint-config";
 *
 * export default [
 * 	{
 * 		rules: renameRules(
 * 			{
 * 				"@typescript-eslint/indent": "error",
 * 			},
 * 			{ "@typescript-eslint": "ts" },
 * 		),
 * 	},
 * ];
 * ```
 *
 * @param rules - The rules object to rename.
 * @param map - A map of prefixes to rename.
 * @returns The renamed rules object.
 */
export function renameRules(
	rules: Record<string, any>,
	map: Record<string, string>,
): Record<string, any> {
	return Object.fromEntries(
		Object.entries(rules).map(([key, value]) => {
			for (const [from, to] of Object.entries(map)) {
				if (key.startsWith(`${from}/`)) {
					return [to + key.slice(from.length), value];
				}
			}

			return [key, value];
		}),
	);
}

/**
 * Rename plugin names a flat configs array.
 *
 * @example
 *
 * ```ts
 * import { renamePluginInConfigs } from "@antfu/eslint-config";
 *
 * import someConfigs from "./some-configs";
 *
 * export default renamePluginInConfigs(someConfigs, {
 * 	"@typescript-eslint": "ts",
 * 	"import-x": "import",
 * });
 * ```
 *
 * @param configs - The configs array to rename.
 * @param map - A map of prefixes to rename.
 * @returns The renamed configs array.
 */
export function renamePluginInConfigs(
	configs: Array<TypedFlatConfigItem>,
	map: Record<string, string>,
): Array<TypedFlatConfigItem> {
	return configs.map((index) => {
		const clone = { ...index };
		if (clone.rules) {
			clone.rules = renameRules(clone.rules, map);
		}

		if (clone.plugins) {
			clone.plugins = Object.fromEntries(
				Object.entries(clone.plugins).map(([key, value]) => {
					if (key in map) {
						return [map[key], value];
					}

					return [key, value];
				}),
			);
		}

		return clone;
	});
}

/**
 * Whether the process runs under git (a hook such as pre-commit) or a hook
 * runner, rather than straight from a terminal or an editor.
 *
 * Only editor detection reads this. A commit from an editor's git panel runs
 * its hook with the editor's variables (`VSCODE_PID`, ...) still set, and a
 * hook that calls plain `eslint` must not get editor mode for it.
 *
 * Git exports `GIT_EXEC_PATH` to every process it spawns (hooks, aliases) and
 * `GIT_INDEX_FILE` to the commit hooks; neither is set in a plain terminal.
 * `GIT_PARAMS` (husky v4), `VSCODE_GIT_COMMAND` and a `lint-staged` npm script
 * cover runners that do not go through a git child.
 *
 * @param environment - The environment variables to inspect.
 * @returns Whether a git hook or hook runner was detected.
 */
function isUnderGitHook(environment: NodeJS.ProcessEnv): boolean {
	return [
		environment["GIT_EXEC_PATH"],
		environment["GIT_INDEX_FILE"],
		environment["GIT_PARAMS"],
		environment["VSCODE_GIT_COMMAND"],
		environment["npm_lifecycle_script"]?.startsWith("lint-staged"),
	].some(Boolean);
}

/**
 * Build a probe that regex-tests one environment variable, for the agents that
 * announce themselves inside a variable a human also sets.
 *
 * `noTty` marks a variable an interactive user shares with the agent (kiro's
 * `TERM_PROGRAM` is set in its terminal too): an attached stdout TTY means a
 * person is watching, so the probe declines.
 *
 * @param name - The environment variable to test.
 * @param pattern - The pattern the value must match.
 * @param options - Probe options.
 * @param options.noTty - Whether an attached stdout TTY disqualifies the match.
 * @returns The probe.
 */
function environmentMatcher(
	name: string,
	pattern: RegExp,
	{ noTty = false }: { noTty?: boolean } = {},
): AgentMatcher {
	return (environment) => {
		if (noTty && process.stdout.isTTY) {
			return false;
		}

		const value = environment[name];
		return value !== undefined && pattern.test(value);
	};
}

/** JSON oxfmt config files oxfmt discovers. */
const OXFMT_RC_FILES = [".oxfmtrc.json", ".oxfmtrc.jsonc"];

/**
 * Oxfmt config modules oxfmt discovers. It loads other module extensions only
 * through `--config`, never by search.
 */
export const OXFMT_CONFIG_MODULES = ["oxfmt.config.ts", "oxfmt.config.mts"] as const;

/** The config module the standalone setup writes. */
export const OXFMT_CONFIG_MODULE = OXFMT_CONFIG_MODULES[0];

/** Every file name oxfmt discovers. One directory may hold only one of them. */
const OXFMT_CONFIG_NAMES = [...OXFMT_RC_FILES, ...OXFMT_CONFIG_MODULES];

/** The extensions of the JS/TS files ESLint and oxlint format. */
const SCRIPT_EXTENSIONS = ["cjs", "cts", "js", "jsx", "mjs", "mts", "ts", "tsx"];

const JSON_EXTENSIONS = ["json", "json5", "jsonc"];
const LEADING_DOT_SLASH = /^\.\//;

/** Set once a process has warned about a JS/TS width override. */
const WARNED_SCRIPT_OVERRIDE = Symbol.for("@isentinel/eslint-config/oxfmt-override-warned");

/** Set once a process has warned about options standalone oxfmt ignores. */
const WARNED_STANDALONE = Symbol.for("@isentinel/eslint-config/standalone-options-warned");

const GLOB_MAGIC = /[*?[\]{}]/;

/** A found oxfmt config file. */
export interface OxfmtConfigFile {
	/** Whether it is an `oxfmt.config.*` module rather than a JSON rc file. */
	isModule: boolean;
	/** Its absolute path. */
	path: string;
}

/**
 * Oxfmt's generated types widen `jsdoc.commentLineStrategy` and
 * `jsdoc.lineWrappingStyle` to `string`, but its JSON schema (and therefore the
 * generated `oxfmt/oxfmt` rule type) keep them as literal enums. Re-narrow them
 * so option objects remain assignable to the rule.
 */
export type OxfmtOptions = Omit<FormatConfig, "jsdoc"> & {
	jsdoc?:
		| boolean
		| (Omit<JsdocConfig, "commentLineStrategy" | "lineWrappingStyle"> & {
				commentLineStrategy?: "keep" | "multiline" | "singleLine";
				lineWrappingStyle?: "balance" | "greedy";
		  });
};

/** Where an oxfmt override applies, relative to the config directory. */
export interface OverrideScope {
	/** Globs it skips: its `excludeFiles` and its negated `files`. */
	excludeFiles: Array<string>;
	files: Array<string>;
}

/** What the factories read from an oxfmt config. */
export interface ResolvedOxfmtConfig {
	/** The config's ignore patterns. */
	ignorePatterns?: Array<string>;
	/** The root format options. */
	options: OxfmtOptions;
	/** The config's overrides. */
	overrides?: Array<unknown>;
}

/**
 * List the oxfmt config files in one directory, without walking up.
 *
 * @param directory - Directory to check.
 * @returns The file names found, sorted.
 */
export function oxfmtConfigNamesIn(directory: string): Array<string> {
	return OXFMT_CONFIG_NAMES.filter((name) => fs.existsSync(path.join(directory, name))).sort();
}

/**
 * Find the oxfmt config the way oxfmt does: walk up from `cwd` to the
 * filesystem root and take the first directory that holds one. Like oxfmt,
 * refuse a directory that holds more than one.
 *
 * @param cwd - Directory to start from.
 * @returns The config file, if any.
 * @throws When one directory holds more than one oxfmt config file.
 */
export function findOxfmtConfig(cwd: string = process.cwd()): OxfmtConfigFile | undefined {
	let directory = path.resolve(cwd);
	for (;;) {
		const [first, second] = oxfmtConfigNamesIn(directory);
		if (second !== undefined) {
			throw new Error(
				`[@isentinel/eslint-config] Both '${first}' and '${second}' found in ${directory}. Keep one oxfmt config file.`,
			);
		}

		if (first !== undefined) {
			return {
				isModule: OXFMT_CONFIG_MODULES.some((name) => name === first),
				path: path.join(directory, first),
			};
		}

		const parent = path.dirname(directory);
		if (parent === directory) {
			return undefined;
		}

		directory = parent;
	}
}

/**
 * The string globs of an override's `files` or `excludeFiles`.
 *
 * @param value - One glob or a list of them, of unknown shape.
 * @returns The string globs.
 */
function globsOf(value: unknown): Array<string> {
	return [value].flat().filter((glob): glob is string => typeof glob === "string");
}

/**
 * Where an override applies: its `files`, minus its `excludeFiles` and any
 * negated glob in `files`.
 *
 * @param override - One override.
 * @returns Its scope.
 */
function scopeOf(override: Record<string, unknown>): OverrideScope {
	const globs = globsOf(override["files"]);
	return {
		excludeFiles: [
			...globsOf(override["excludeFiles"]),
			...globs.filter((glob) => glob.startsWith("!")).map((glob) => glob.slice(1)),
		],
		files: globs.filter((glob) => !glob.startsWith("!")),
	};
}

/** Oxfmt options that change the layout the JSON rules check. */
const JSON_LAYOUT_KEYS = ["bracketSpacing", "singleQuote", "tabWidth", "useTabs"];

/**
 * The overrides that change the layout of JSON files, where the JSON layout
 * rules, set from the root options, would disagree with oxfmt.
 *
 * @param overrides - Overrides, of unknown shape.
 * @returns Each such override's scope, in order.
 */
export function jsonLayoutOverrides(overrides: ReadonlyArray<unknown>): Array<OverrideScope> {
	return overrides.flatMap((override) => {
		if (
			!isRecord(override) ||
			!isRecord(override["options"]) ||
			!overrideMatches(override, JSON_EXTENSIONS)
		) {
			return [];
		}

		const { options } = override;
		return JSON_LAYOUT_KEYS.some((key) => key in options) ? [scopeOf(override)] : [];
	});
}

/**
 * The EditorConfig sections where oxfmt controls the quotes of JS/TS files.
 *
 * @param overrides - EditorConfig sections as oxfmt overrides.
 * @param singleQuote - Whether the root formatter options use single quotes.
 * @returns The scopes where the root quote rule can disagree with oxfmt.
 */
export function scriptQuoteOverrides(
	overrides: ReadonlyArray<EditorConfigOverride>,
	singleQuote: boolean,
): Array<OverrideScope> {
	return overrides
		.filter((override) => {
			return (
				override.options["singleQuote"] === !singleQuote &&
				overrideMatches(override, SCRIPT_EXTENSIONS)
			);
		})
		.map(scopeOf);
}

/**
 * Warn, at most once per process, about factory options that do not reach
 * oxfmt when it runs on its own: it formats with `oxfmt.config.ts` alone.
 * Through `isentinel-lint` they do reach it, as oxfmt gets only the files
 * ESLint lints. They still choose which Markdown code blocks ESLint formats,
 * and `formatters.toml` whether the TOML layout rules run.
 *
 * @param options - The factory options.
 * @param options.componentExts - Oxfmt formats only the extensions
 *   `isentinelOxfmt` is given.
 * @param options.formatters - Any value but `true` is ignored by oxfmt.
 * @param options.gitignore - Custom ignore files, or `false`, do not reach
 *   oxfmt.
 * @param options.ignores - User ignores do not reach oxfmt.
 */
export function warnStandaloneOptions({
	componentExts,
	formatters,
	gitignore,
	ignores,
}: {
	componentExts?: unknown;
	formatters?: unknown;
	gitignore?: unknown;
	ignores?: unknown;
}): void {
	const state: Record<symbol, unknown> = globalThis;
	// ESLint worker threads load the config again; the main thread warns.
	// isentinel-lint quiets all of its children but one.
	if (
		!isMainThread ||
		state[WARNED_STANDALONE] === true ||
		process.env[QUIET_WARNINGS_ENV] === "1"
	) {
		return;
	}

	const names = [
		formatters !== undefined && formatters !== true ? "formatters" : undefined,
		Array.isArray(componentExts) && componentExts.length > 0 ? "componentExts" : undefined,
		ignores === undefined || (Array.isArray(ignores) && ignores.length === 0)
			? undefined
			: "ignores",
		gitignore === false || isRecord(gitignore) ? "gitignore" : undefined,
	].filter((name) => name !== undefined);

	if (names.length > 0) {
		state[WARNED_STANDALONE] = true;
		console.warn(
			`[@isentinel/eslint-config] With formatter: "standalone", oxfmt run on its own formats with oxfmt.config.ts alone, so these options do not change what it formats: ${names.join(", ")}. Through isentinel-lint they do: oxfmt gets only the files ESLint lints. In ESLint they change only which Markdown code blocks ESLint formats, and formatters.toml turns the TOML layout rules on or off. Set the equivalent in isentinelOxfmt() (formatters, componentExts, ignorePatterns, format options).`,
		);
	}
}

/**
 * Warn, at most once per process, when an oxfmt override changes `printWidth`
 * or `tabWidth` for JS/TS files: ESLint and oxlint use the root values.
 *
 * @param overrides - The config's `overrides`.
 * @param source - The config file name.
 */
export function warnScriptWidthOverrides(overrides: unknown, source: string): void {
	const state: Record<symbol, unknown> = globalThis;
	if (state[WARNED_SCRIPT_OVERRIDE] === true || !Array.isArray(overrides)) {
		return;
	}

	const changesScriptWidth = overrides.some((override: unknown) => {
		if (!isRecord(override) || !isRecord(override["options"])) {
			return false;
		}

		const { printWidth, tabWidth } = override["options"];
		if (printWidth === undefined && tabWidth === undefined) {
			return false;
		}

		return overrideMatches(override, SCRIPT_EXTENSIONS);
	});

	if (changesScriptWidth) {
		state[WARNED_SCRIPT_OVERRIDE] = true;
		console.warn(
			`[@isentinel/eslint-config] ${source} has an override that changes printWidth or tabWidth for JS/TS files. ESLint and oxlint use the root values for those files.`,
		);
	}
}

/**
 * Resolve oxfmt format options from the config oxfmt itself would use (see
 * {@link findOxfmtConfig}): `.oxfmtrc.json`, `.oxfmtrc.jsonc`,
 * `oxfmt.config.ts` or `oxfmt.config.mts`.
 *
 * @returns The format options and overrides; empty options if none found.
 * @rejects When the config is ambiguous or cannot be loaded.
 */
export async function resolveOxfmtConfig(): Promise<ResolvedOxfmtConfig> {
	const config = findOxfmtConfig();
	if (config === undefined) {
		return { options: {} };
	}

	if (!config.isModule) {
		return rcConfig(config.path, await fs.promises.readFile(config.path, "utf-8"));
	}

	let loaded: unknown;
	try {
		loaded = await importConfigModule(config.path);
	} catch (err) {
		throw loadError(config.path, err);
	}

	return moduleConfig(config.path, loaded);
}

/**
 * Synchronous {@link resolveOxfmtConfig}, for the (synchronous) oxlint factory.
 * Loads a config module through jiti's synchronous API. Oxlint does not lint
 * Markdown code blocks, so it returns the format options alone.
 *
 * @returns The oxfmt format options, or an empty object if none found.
 * @throws When the config is ambiguous or cannot be loaded.
 */
export function resolveOxfmtConfigOptionsSync(): OxfmtOptions {
	const config = findOxfmtConfig();
	if (config === undefined) {
		return {};
	}

	if (!config.isModule) {
		return rcConfig(config.path, fs.readFileSync(config.path, "utf-8")).options;
	}

	let loaded: unknown;
	try {
		// Loaded on demand: most projects have no config module.
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- require() is untyped; this is jiti's own module type.
		const { createJiti } = require("jiti") as typeof import("jiti");
		const module: unknown = createJiti(import.meta.url, { moduleCache: false })(config.path);
		loaded = isRecord(module) && "default" in module ? module["default"] : module;
	} catch (err) {
		throw loadError(config.path, err);
	}

	return moduleConfig(config.path, loaded).options;
}

/**
 * Override the severity of all rules in a rules object, preserving rule
 * options. Rules set to `"off"` are not affected.
 *
 * @param rules - The rules object to override.
 * @param severity - The target severity level.
 * @param excludeRules - Rules to exclude from the severity override.
 * @returns A new rules object with overridden severities.
 */
export function overrideRuleSeverity(
	rules: Record<string, any>,
	severity: "error" | "warn",
	excludeRules: ReadonlySet<string> = new Set(),
): Record<string, any> {
	return Object.fromEntries(
		Object.entries(rules).map(([key, value]) => {
			if (value === "off" || value === 0 || excludeRules.has(key)) {
				return [key, value];
			}

			if (Array.isArray(value)) {
				const [currentSeverity, ...options] = value;
				if (currentSeverity === "off" || currentSeverity === 0) {
					return [key, value];
				}

				return [key, [severity, ...options]];
			}

			if (value === "error" || value === "warn" || value === 1 || value === 2) {
				return [key, severity];
			}

			return [key, value];
		}),
	);
}

export function shouldEnableFeature<T extends Record<string, any>>(
	options: boolean | T | undefined,
	key: keyof T,
	defaultValue = true,
): boolean {
	if (options === false) {
		return false;
	}

	if (options === true || options === undefined) {
		return defaultValue;
	}

	return options[key] !== false;
}

/**
 * Merge user type-aware ignores with a config's defaults.
 *
 * The defaults go last, so a user negation such as `!**\/src/**` cannot
 * re-include a file the defaults exclude.
 *
 * @param defaults - The config's own type-aware ignores.
 * @param ignores - The user's type-aware ignores (optional).
 * @returns The merged ignore globs.
 */
export function mergeTypeAwareIgnores(
	defaults: Array<string>,
	ignores: Array<string> = [],
): Array<string> {
	return [...ignores, ...defaults];
}

/**
 * Keeps `ignoresTypeAware` out of a type-aware complement block's `ignores`.
 * One merged `ignores` list would let a negation in either list re-include a
 * file the other excludes, so a second block turns the complement rules off on
 * every file `ignoresTypeAware` excludes. Its `ignores` is the inverse of
 * `ignoresTypeAware`: ignore all, then flip each glob.
 *
 * @param complement - A complement block scoped by the roblox globs alone.
 * @param ignoresTypeAware - Globs that must not get type-aware rules.
 * @returns The complement block, then its turn-off block.
 */
export function typeAwareComplement(
	complement: SetRequired<TypedFlatConfigItem, "files" | "name" | "rules">,
	ignoresTypeAware: Array<string>,
): Array<TypedFlatConfigItem> {
	if (ignoresTypeAware.length === 0) {
		return [complement];
	}

	return [
		complement,
		{
			name: `${complement.name}/ignores-type-aware`,
			files: complement.files,
			ignores: [
				"**",
				...ignoresTypeAware.map((glob) => {
					return glob.startsWith("!") ? glob.slice(1) : `!${glob}`;
				}),
			],
			rules: Object.fromEntries(Object.keys(complement.rules).map((rule) => [rule, "off"])),
		},
	];
}

/**
 * Whether a glob can match a file with one of `extensions`, judged by the
 * extension of its last segment (`*.ts`, `*.{ts,tsx}`, `*.?ts`, `*`, ...).
 *
 * @param glob - An override `files` glob.
 * @param extensions - The extensions to look for.
 * @returns Whether it can match such a file.
 */
function globMatchesExtension(glob: string, extensions: ReadonlyArray<string>): boolean {
	const base = glob.split("/").at(-1) ?? glob;
	const dot = base.lastIndexOf(".");
	if (dot === -1) {
		return base.includes("*");
	}

	const extension = base.slice(dot + 1);
	if (!GLOB_MAGIC.test(extension)) {
		return extensions.includes(extension);
	}

	return extensions.some((candidate) => path.matchesGlob(candidate, extension));
}

/**
 * Whether an oxfmt override can apply to a file with one of `extensions`.
 *
 * @param override - One entry of the config's `overrides`.
 * @param extensions - The extensions to look for.
 * @returns Whether its `files` can match such a file.
 */
function overrideMatches(
	override: Record<string, unknown>,
	extensions: ReadonlyArray<string>,
): boolean {
	const files: Array<unknown> = Array.isArray(override["files"])
		? override["files"]
		: [override["files"]];
	return files.some((glob) => {
		return (
			typeof glob === "string" &&
			expandBraces(glob).some((pattern) => globMatchesExtension(pattern, extensions))
		);
	});
}

async function importConfigModule(file: string): Promise<unknown> {
	if (process.features.typescript === false) {
		const { createJiti } = await import("jiti");
		return createJiti(import.meta.url, { moduleCache: false }).import(file, { default: true });
	}

	// Source: oxfmt's own config loader (importJsConfig in oxfmt/dist/cli.js).
	const url = pathToFileURL(file);
	url.searchParams.set("load", randomUUID());
	const module: unknown = await import(url.href);
	return isRecord(module) && "default" in module ? module["default"] : module;
}

function loadError(configPath: string, error: unknown): Error {
	return new Error(
		`[@isentinel/eslint-config] Failed to load ${path.basename(configPath)}: ${String(error)}`,
		{ cause: error },
	);
}

/**
 * Whether a config override is an `.editorconfig` section that
 * `isentinelOxfmt` copied in: the same globs (anchored or not) and a subset
 * of its options.
 *
 * @param override - One config override.
 * @param sections - The `.editorconfig` sections, as overrides.
 * @returns Whether it mirrors one of them.
 */
function mirrorsSection(override: unknown, sections: ReadonlyArray<EditorConfigOverride>): boolean {
	if (!isRecord(override) || !isRecord(override["options"])) {
		return false;
	}

	const { options } = override;
	const files = [override["files"]]
		.flat()
		.map((glob) => (typeof glob === "string" ? glob.replace(LEADING_DOT_SLASH, "") : glob));
	return sections.some((section) => {
		return (
			section.files.length === files.length &&
			section.files.every((glob, index) => glob === files[index]) &&
			Object.entries(options).every(([key, value]) => section.options[key] === value)
		);
	});
}

/**
 * Turn a loaded oxfmt config into `oxfmt/oxfmt` rule options, its ignore
 * patterns and its overrides. The rule takes format options only, so
 * `$schema`, `ignorePatterns` and `overrides` are dropped from the options.
 *
 * @param config - The loaded config.
 * @param config.$schema - Dropped.
 * @param config.ignorePatterns - Dropped from the options; oxfmt applies them
 *   itself, except in Markdown code blocks.
 * @param config.overrides - Dropped from the options, after the width check.
 * @param configPath - The config file, for the warning.
 * @returns The format options, ignore patterns and overrides.
 */
function toResolvedConfig(
	{ $schema: _schema, ignorePatterns, overrides, ...options }: Record<string, unknown>,
	configPath: string,
): ResolvedOxfmtConfig {
	// `isentinelOxfmt` copies the `.editorconfig` sections into the config:
	// name the real source of those.
	const sections = editorConfigOverrides({ cwd: path.dirname(configPath) });
	const list: Array<unknown> = Array.isArray(overrides) ? overrides : [];
	const copied = list.filter((override) => mirrorsSection(override, sections));
	warnScriptWidthOverrides(copied, ".editorconfig");
	warnScriptWidthOverrides(
		list.filter((override) => !copied.includes(override)),
		path.basename(configPath),
	);
	return {
		ignorePatterns: isStringArray(ignorePatterns) ? ignorePatterns : [],
		options,
		overrides: Array.isArray(overrides) ? overrides : [],
	};
}

function moduleConfig(configPath: string, loaded: unknown): ResolvedOxfmtConfig {
	if (!isRecord(loaded)) {
		throw loadError(configPath, new TypeError("the default export is not an object"));
	}

	return toResolvedConfig(loaded, configPath);
}

function rcConfig(configPath: string, content: string): ResolvedOxfmtConfig {
	let parsed: unknown;
	try {
		const { getStaticJSONValue, parseJSON } =
			loadModuleSync<typeof import("jsonc-eslint-parser")>("jsonc-eslint-parser");
		parsed = getStaticJSONValue(parseJSON(content, { jsonSyntax: "jsonc" }));
	} catch (err) {
		throw loadError(configPath, err);
	}

	if (!isRecord(parsed)) {
		throw loadError(configPath, new TypeError("the config is not an object"));
	}

	return toResolvedConfig(parsed, configPath);
}

/**
 * Resolves the lowest Node major version a semver range can match.
 *
 * @param range - A semver range such as `>=24.12.0` or `^24 || ^26`.
 * @returns The lowest major version, or `undefined` for an invalid range.
 */
function parseNodeMajor(range: string): number | undefined {
	try {
		return loadModuleSync<typeof import("semver")>("semver").minVersion(range)?.major;
	} catch {
		return undefined;
	}
}

/**
 * Reads the Node version range from the shared settings, checking both keys
 * `eslint-plugin-n` accepts so a project configuring it for that plugin gets
 * the preset's version-gated rules lined up for free.
 *
 * @param settings - The shared settings object, if any.
 * @returns The configured range, or `undefined` when unset.
 */
function readSettingsNodeVersion(settings?: Readonly<Record<string, unknown>>): string | undefined {
	for (const key of ["n", "node"]) {
		const setting = settings?.[key];
		const version = isRecord(setting) ? setting["version"] : undefined;
		if (typeof version === "string") {
			return version;
		}
	}

	return undefined;
}

/**
 * Reads the declared Node version range from a manifest, preferring
 * `engines.node` and falling back to the `devEngines.runtime` entry named
 * `node`, matching how `eslint-plugin-n` resolves the same question.
 *
 * @param manifest - The parsed manifest.
 * @returns The declared range, or `undefined` when the manifest declares none.
 */
function readNodeRange({ devEngines, engines }: Record<string, unknown>): string | undefined {
	if (isRecord(engines) && typeof engines["node"] === "string") {
		return engines["node"];
	}

	const runtime = isRecord(devEngines) ? devEngines["runtime"] : undefined;
	const runtimes = Array.isArray(runtime) ? runtime : [runtime];

	const match = runtimes.find(
		(entry): entry is Record<string, unknown> => isRecord(entry) && entry["name"] === "node",
	);
	const version = match?.["version"];
	return typeof version === "string" ? version : undefined;
}
