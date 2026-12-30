import type { ExternalPluginEntry, OxlintConfig, RuleCategories } from "oxlint";

import type { ExplainMode } from "../explain-mode.ts";
import { rulePluginPrefix } from "../explain-mode.ts";
import { typeAwareNativeOxlintRuleNames } from "../generated/oxlint-native.ts";
import { translateRuleToOxlint } from "./routing.ts";
import { isNativePlugin, isOffEntry } from "./utils.ts";

const TYPESCRIPT_ESLINT_PREFIX = /^@typescript-eslint\//;

const CATEGORIES_OFF = {
	correctness: "off",
	nursery: "off",
	pedantic: "off",
	perf: "off",
	restriction: "off",
	style: "off",
	suspicious: "off",
} as const satisfies Record<keyof RuleCategories, "off">;

/**
 * Limit an oxlint config to the listed rules of explain mode.
 *
 * Each listed rule keeps every entry it has, enabled or `"off"`, so its
 * options and files stay as they were. Every other rule entry is removed and
 * every category is turned off. A named jsPlugin stays only where a listed rule
 * of that plugin has an entry, at the top level and on each override. A
 * jsPlugin given as a bare specifier has no known rule prefix, so it stays
 * when a listed rule belongs to no named or native plugin. Type-aware linting
 * stays on only when an enabled listed rule needs it.
 *
 * @param config - The oxlint config.
 * @param mode - The explain mode, from `explainMode`. Its rules use the ESLint
 *   or the oxlint name.
 * @returns A config that runs only the listed rules.
 */
export function applyExplainMode(config: OxlintConfig, mode: ExplainMode): OxlintConfig {
	const listed = new Set(
		[...mode.rules].flatMap((rule) => {
			return [rule, translateRuleToOxlint(rule), canonicalRule(rule)];
		}),
	);
	const enabled = new Set<string>();
	const prefixes = new Set<string>();

	function pick<T extends Record<string, unknown>>(rules: T): T {
		const kept = Object.entries(rules).filter(([rule]) => {
			return listed.has(rule) || listed.has(canonicalRule(rule));
		});
		for (const [rule, entry] of kept) {
			prefixes.add(rulePluginPrefix(canonicalRule(rule)));
			if (entry !== undefined && !isOffEntry(entry)) {
				enabled.add(canonicalRule(rule));
			}
		}

		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a subset of the entries of `rules`
		return Object.fromEntries(kept) as T;
	}

	const rules = config.rules === undefined ? undefined : pick(config.rules);
	const picked = config.overrides?.map((override) => {
		return override.rules === undefined
			? override
			: { ...override, rules: pick(override.rules) };
	});

	const registered = [config, ...(config.overrides ?? [])].flatMap((scope) => {
		return scope.jsPlugins ?? [];
	});
	const named = new Set(
		registered.flatMap((entry) => (typeof entry === "string" ? [] : entry.name)),
	);
	const keepsBare = [...prefixes].some((prefix) => {
		return prefix !== "" && !isNativePlugin(prefix) && !named.has(prefix);
	});

	function keep(entries: Array<ExternalPluginEntry>): Array<ExternalPluginEntry> {
		return entries.filter((entry) => {
			return typeof entry === "string" ? keepsBare : prefixes.has(entry.name);
		});
	}

	const overrides = picked?.map((override) => {
		return override.jsPlugins === undefined || override.jsPlugins === null
			? override
			: { ...override, jsPlugins: keep(override.jsPlugins) };
	});
	const needsTypes = [...enabled].some((rule) => typeAwareNativeOxlintRuleNames.has(rule));

	return {
		...config,
		categories: CATEGORIES_OFF,
		...(config.jsPlugins === undefined || config.jsPlugins === null
			? {}
			: { jsPlugins: keep(config.jsPlugins) }),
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

function canonicalRule(rule: string): string {
	return translateRuleToOxlint(rule.replace(TYPESCRIPT_ESLINT_PREFIX, "typescript/"));
}
