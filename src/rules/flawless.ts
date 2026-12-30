import type { OptionsHasRoblox, OptionsStylistic, TypedFlatConfigItem } from "../types.ts";

export interface ArrowStyleRuleOptions {
	maxLen?: number | undefined;
	printWidth?: number | undefined;
	tabWidth?: number | undefined;
}

/**
 * Luau globals whose functions only compute a value, for
 * `flawless/no-ignored-return`. `table` also has functions that mutate, so
 * only its pure members are listed.
 */
const ROBLOX_PURE_FUNCTIONS = [
	"bit32",
	"buffer",
	"math",
	"os",
	"string",
	"table.clone",
	"table.create",
	"table.isfrozen",
	"utf8",
	"vector",
] as const;

/** Options for the flawless rule maps. */
export interface FlawlessRuleOptions extends OptionsHasRoblox {
	/** Add the anti-slop rules. */
	antiSlop?: boolean;
}

/**
 * The anti-slop comment word limit. Shared with the YAML and TOML configs,
 * which lint `#` comments with the same limit.
 *
 * @returns The rule map.
 */
export function maxCommentLengthRules(): NonNullable<TypedFlatConfigItem["rules"]> {
	return {
		"flawless/max-comment-length": ["error", { maximumWords: 50 }],
	};
}

/**
 * Base (non-React) flawless rules shared between the ESLint and oxlint
 * factories. The React flawless rules live in the react rule map; the
 * type-aware rules live in {@link flawlessTypeAwareRules} and
 * {@link flawlessTypeAwareJsxRules}, plus the type-aware
 * `flawless/naming-convention` in its own config; the test-only rules, and the
 * non-JS `flawless/no-redundant-tsconfig-options`, `flawless/toml-*` and
 * `flawless/yaml-*` rules are configured by their own configs.
 *
 * @param options - Shared stylistic, arrow and anti-slop rule options.
 * @returns The rule map.
 */
export function flawlessRules({
	antiSlop = false,
	roblox = true,
	stylistic = true,
	...arrowOptions
}: ArrowStyleRuleOptions & FlawlessRuleOptions & OptionsStylistic = {}): NonNullable<
	TypedFlatConfigItem["rules"]
> {
	return {
		"flawless/cognitive-complexity": ["warn", { threshold: 15 }],
		"flawless/filename-match-default-export": "error",
		"flawless/no-export-default-arrow": "error",
		"flawless/no-floating-point-equality": "error",

		...(stylistic === false
			? {}
			: {
					"flawless/max-lines-per-function": [
						"warn",
						{ max: 30, skipBlankLines: true, skipComments: true },
					] as const,
					"flawless/prefer-parameter-destructuring": "warn",

					...arrowStyleRules(arrowOptions),
				}),

		...(antiSlop ? antiSlopRules({ roblox }) : {}),
	};
}

/**
 * Type-aware flawless rules. ESLint only: oxlint jsPlugins have no type
 * information.
 *
 * @param options - Anti-slop and roblox options.
 * @returns The rule map.
 */
export function flawlessTypeAwareRules({
	antiSlop = false,
	roblox = true,
}: FlawlessRuleOptions = {}): NonNullable<TypedFlatConfigItem["rules"]> {
	return {
		"flawless/no-ignored-return": roblox
			? ["error", { pureFunctions: [...ROBLOX_PURE_FUNCTIONS] }]
			: "error",
		"flawless/no-redundant-type-annotation": "error",

		...(antiSlop ? antiSlopTypeAwareRules({ roblox }) : {}),
	};
}

/**
 * Type-aware flawless rules that only check function components. ESLint only,
 * like {@link flawlessTypeAwareRules}. Scoped to TSX files: type information is
 * only available for TypeScript, and components live in `.tsx` files.
 *
 * @returns The rule map.
 */
export function flawlessTypeAwareJsxRules(): NonNullable<TypedFlatConfigItem["rules"]> {
	return {
		"flawless/prefer-read-only-props": "error",
	};
}

/**
 * Syntactic anti-slop rules: patterns AI-written code tends to produce.
 *
 * `flawless/no-reflect-get` is complement-only: `Reflect` has no declaration
 * in `@rbxts/types`, so it can only fire in standard-TS/Node land.
 *
 * @param options - Whether the rules target roblox-ts.
 * @returns The rule map.
 */
function antiSlopRules({
	roblox = true,
}: OptionsHasRoblox): NonNullable<TypedFlatConfigItem["rules"]> {
	return {
		...maxCommentLengthRules(),
		"flawless/max-files-per-directory": ["error", { max: 7 }],
		"flawless/no-em-dash": "error",
		"flawless/no-known-value-widening": "error",
		"flawless/no-object-parameters": "error",
		"flawless/no-shape-in-symbol-names": "error",
		"flawless/no-trivial-functions": "error",
		"flawless/no-unknown-parameters": "error",
		"flawless/no-unsafe-dictionary-type": "error",

		...(roblox ? {} : { "flawless/no-reflect-get": "error" }),
	};
}

/**
 * The arrow return style rule.
 *
 * @param options - Shared rule options.
 * @returns The rule map.
 */
function arrowStyleRules({ maxLen, printWidth, tabWidth }: ArrowStyleRuleOptions = {}): NonNullable<
	TypedFlatConfigItem["rules"]
> {
	return {
		"flawless/arrow-return-style": [
			"error",
			{
				jsxAlwaysUseExplicitReturn: true,
				maxLen: maxLen ?? printWidth ?? 100,
				maxObjectProperties: 2,
				namedExportsAlwaysUseExplicitReturn: true,
				objectReturnStyle: "complex-explicit" as const,
				...(tabWidth !== undefined ? { tabWidth } : {}),
				...(printWidth !== undefined ? { useOxfmt: { printWidth } } : {}),
			},
		],
	};
}

/**
 * Type-aware anti-slop rules.
 *
 * `flawless/no-reflect-set` is complement-only, like `flawless/no-reflect-get`.
 * Roblox-ts has no iterator helpers, so `flawless/no-materialized-filter-map`
 * only suggests the array forms there.
 *
 * @param options - Whether the rules target roblox-ts.
 * @returns The rule map.
 */
function antiSlopTypeAwareRules({
	roblox = true,
}: OptionsHasRoblox): NonNullable<TypedFlatConfigItem["rules"]> {
	return {
		"flawless/no-conditional-empty-object-spread": "error",
		"flawless/no-materialized-filter-map": ["error", { iteratorHelpers: !roblox }],
		"flawless/no-unknown-returns": "error",

		...(roblox ? {} : { "flawless/no-reflect-set": "error" }),
	};
}
