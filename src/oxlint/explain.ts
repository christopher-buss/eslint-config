import type { OxlintConfig } from "oxlint";

import type { ExplainMode } from "../explain-mode.ts";
import { rulePluginPrefix } from "../explain-mode.ts";
import { typeAwareNativeOxlintRuleNames } from "../generated/oxlint-native.ts";
import { translateRuleToOxlint } from "./routing.ts";
import { isOffEntry, jsPluginKey } from "./utils.ts";

/**
 * Limit an oxlint config to the listed rules of explain mode.
 *
 * Each listed rule keeps every entry it has, enabled or `"off"`, so its
 * options and files stay as they were. Every other rule entry is removed, every
 * category is turned off, and a jsPlugin with no enabled listed rule is not
 * loaded. Type-aware linting stays on only when a listed rule needs it.
 *
 * @param config - The oxlint config.
 * @param mode - The explain mode, from `explainMode`. Its rules use the ESLint
 *   or the oxlint name.
 * @returns A config that runs only the listed rules.
 */
export function applyExplainMode(config: OxlintConfig, mode: ExplainMode): OxlintConfig {
	const listed = new Set([...mode.rules].flatMap((rule) => [rule, translateRuleToOxlint(rule)]));
	const enabled = new Set<string>();

	function pick<T extends Record<string, unknown>>(rules: T): T {
		const kept = Object.entries(rules).filter(([rule]) => listed.has(rule));
		for (const [rule, entry] of kept) {
			if (entry !== undefined && !isOffEntry(entry)) {
				enabled.add(rule);
			}
		}

		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a subset of the entries of `rules`
		return Object.fromEntries(kept) as T;
	}

	const rules = config.rules === undefined ? undefined : pick(config.rules);
	const overrides = config.overrides?.map((override) => {
		return override.rules === undefined
			? override
			: { ...override, rules: pick(override.rules) };
	});
	const enabledPrefixes = new Set(Array.from(enabled, rulePluginPrefix));
	const needsTypes = [...enabled].some((rule) => typeAwareNativeOxlintRuleNames.has(rule));

	return {
		...config,
		...(config.categories === undefined
			? {}
			: {
					categories: Object.fromEntries(
						Object.keys(config.categories).map((category) => [category, "off"]),
					),
				}),
		...(config.jsPlugins === undefined || config.jsPlugins === null
			? {}
			: {
					jsPlugins: config.jsPlugins.filter((entry) => {
						return enabledPrefixes.has(jsPluginKey(entry));
					}),
				}),
		...(config.options === undefined
			? {}
			: {
					options: {
						...config.options,
						reportUnusedDisableDirectives: "off",
						typeAware: needsTypes && config.options.typeAware === true,
					},
				}),
		...(overrides === undefined ? {} : { overrides }),
		...(rules === undefined ? {} : { rules }),
	};
}
