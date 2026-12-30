import { AsyncLocalStorage } from "node:async_hooks";

import type { ExplainMode } from "../explain-mode.ts";
import { rulePluginPrefix } from "../explain-mode.ts";
import { lazyPlugin } from "./lazy-plugin.ts";
import type { TypedFlatConfigItem } from "./types.ts";

type Plugin = NonNullable<TypedFlatConfigItem["plugins"]>[string];

const inertRule = { create: () => ({}), meta: { schema: false } };

/**
 * Stands in for a plugin that has no listed rule. It answers every rule name,
 * so a disable comment for one of its rules still resolves, and loads nothing.
 */
const inertPlugin: Plugin = {
	meta: { name: "isentinel/explain-inert", version: "1.0.0" },
	rules: new Proxy(
		{},
		{
			get: (_target, property) => (typeof property === "string" ? inertRule : undefined),
			has: () => true,
		},
	),
};

const composing = new AsyncLocalStorage<ExplainMode | undefined>();

/**
 * Compose a config with an explain mode that the config modules can read.
 *
 * @template T - The result of `compose`.
 * @param mode - The explain mode, or `undefined` when it is off.
 * @param compose - Builds the config.
 * @returns The result of `compose`.
 */
export function composeInExplainMode<T>(mode: ExplainMode | undefined, compose: () => T): T {
	return composing.run(mode, compose);
}

/**
 * Whether the config being composed is in explain mode with no listed rule of
 * a plugin, so a config module can skip what it reads from that plugin.
 *
 * @param prefix - The plugin prefix.
 * @returns Whether the plugin is unused.
 */
export function isUnusedInExplainMode(prefix: string): boolean {
	const mode = composing.getStore();
	return mode !== undefined && !mode.usesPlugin(prefix);
}

/**
 * Load a plugin, unless the config being composed is in explain mode.
 *
 * In explain mode a plugin with no listed rule becomes an inert stand-in, which
 * `applyExplainMode` removes. A plugin with a listed rule and a `specifier`
 * loads when ESLint first reads it, so a file that none of its rules apply to
 * does not load it. Pass a `specifier` only for a package that `require` can
 * load and whose rules apply to some files only.
 *
 * @template T - The plugin's shape.
 * @param prefix - The prefix the plugin is registered under.
 * @param load - Loads the plugin.
 * @param specifier - The plugin package, to defer the load in explain mode.
 * @returns The plugin, a deferred plugin, or an inert stand-in.
 */
export async function explainablePlugin<T>(
	prefix: string,
	load: () => Promise<T>,
	specifier?: string,
): Promise<T> {
	const mode = composing.getStore();
	if (mode === undefined) {
		return load();
	}

	if (!mode.usesPlugin(prefix)) {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the stand-in is only registered, never read
		return inertPlugin as T;
	}

	return specifier === undefined ? load() : lazyPlugin<T>(specifier);
}

/**
 * Load a parser or a plugin that provides a language, or in explain mode defer
 * it until ESLint reads it for a file of its language. The stand-in of
 * `explainablePlugin` has no language, so it cannot replace such a plugin.
 *
 * @template T - The module's shape.
 * @param specifier - The package.
 * @param load - Loads the package.
 * @returns The parser or plugin.
 */
export async function deferInExplainMode<T>(specifier: string, load: () => Promise<T>): Promise<T> {
	return composing.getStore() === undefined ? load() : lazyPlugin<T>(specifier);
}

/**
 * Limit resolved flat configs to the listed rules of explain mode.
 *
 * Each listed rule keeps every entry it has, enabled or `"off"`, so its
 * options and files stay as they were. Every other rule entry is removed. A
 * plugin with no listed rule is replaced by an inert stand-in, unless a
 * `language` or `processor` names it. A plugin with a listed rule stays, also
 * when no config item has an entry for that rule yet, so a later item can
 * enable it.
 *
 * This does not remove rules that need type information: the factory does that
 * before it calls this.
 *
 * @template T - The config item type.
 * @param configs - The resolved flat config items (mutated in place).
 * @param mode - The explain mode, from `explainMode`.
 * @returns The same `configs` array.
 */
export function applyExplainMode<T extends TypedFlatConfigItem>(
	configs: Array<T>,
	mode: ExplainMode,
): Array<T> {
	const referenced = new Set<string>();
	const mentioned = new Set<string>();
	const registered = new Set<string>();

	function isNeeded(prefix: string): boolean {
		return mode.usesPlugin(prefix) || referenced.has(prefix);
	}

	for (const config of configs) {
		for (const reference of [config.language, config.processor]) {
			if (typeof reference === "string") {
				referenced.add(rulePluginPrefix(reference));
			}
		}

		const { rules = {} } = config;
		for (const rule of Object.keys(rules)) {
			if (mode.rules.has(rule)) {
				continue;
			}

			mentioned.add(rulePluginPrefix(rule));
			delete rules[rule];
		}
	}

	for (const { plugins = {} } of configs) {
		for (const [prefix, plugin] of Object.entries(plugins)) {
			if (plugin === inertPlugin || isNeeded(prefix)) {
				registered.add(prefix);
				continue;
			}

			mentioned.add(prefix);
			delete plugins[prefix];
		}
	}

	const inert = [...mentioned].filter((prefix) => prefix !== "" && !registered.has(prefix));
	if (inert.length > 0) {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a plugins-only item is a valid `T`
		configs.push({
			name: "isentinel/explain/inert-plugins",
			plugins: Object.fromEntries(inert.map((prefix) => [prefix, inertPlugin])),
		} as T);
	}

	return configs;
}
