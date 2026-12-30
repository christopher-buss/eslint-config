import process from "node:process";

/** The state of explain mode for one process. */
export interface ExplainMode {
	/** The listed rules: the only rules that run. */
	readonly rules: ReadonlySet<string>;
	/**
	 * Whether a listed rule belongs to a plugin, so a config can skip loading
	 * a plugin that has no listed rule.
	 *
	 * @param prefix - The plugin prefix as rule names carry it (`ts`, `vitest`).
	 * @returns Whether a listed rule starts with `prefix/`.
	 */
	usesPlugin(prefix: string): boolean;
}

/**
 * The plugins whose rule options come from the formatter configuration
 * (`oxfmt.config.ts`, `.prettierrc`, `.editorconfig`). Explain mode reads that
 * configuration only when a listed rule belongs to one of them.
 */
export const FORMATTER_PREFIXES: ReadonlyArray<string> = [
	"comment-length",
	"flawless",
	"jsonc",
	"oxfmt",
	"style",
];

/**
 * Whether a factory reads the formatter configuration from disk.
 *
 * @param mode - The explain mode, or `undefined` when it is off.
 * @returns `false` in explain mode when no listed rule uses that configuration.
 */
export function readsFormatterConfig(mode: ExplainMode | undefined): boolean {
	return mode === undefined || FORMATTER_PREFIXES.some((prefix) => mode.usesPlugin(prefix));
}

/**
 * The plugin prefix of a rule name: everything before the last `/`, as ESLint
 * splits it. A core rule has the prefix `""`.
 *
 * @param rule - A rule such as `ts/no-explicit-any`.
 * @returns The part before the last `/`, or `""`.
 */
export function rulePluginPrefix(rule: string): string {
	const index = rule.lastIndexOf("/");
	return index === -1 ? "" : rule.slice(0, index);
}

/**
 * Read explain mode for this process.
 *
 * Explain mode is on when the `ESLINT_EXPLAIN` environment variable is `1` or
 * `true`. A tool sets it on the lint process it starts for one file, so the
 * config file needs no edit.
 *
 * @param rules - The listed rules, named as the config names them (`ts/*`, not
 *   `@typescript-eslint/*`).
 * @returns The mode, or `undefined` when explain mode is off.
 */
export function explainMode(rules: Iterable<string> = []): ExplainMode | undefined {
	const value = process.env["ESLINT_EXPLAIN"];
	if (value !== "1" && value !== "true") {
		return undefined;
	}

	const listed = new Set(rules);
	const prefixes = new Set(Array.from(listed, rulePluginPrefix));
	return {
		rules: listed,
		usesPlugin: (prefix) => prefixes.has(prefix),
	};
}
