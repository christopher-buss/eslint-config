import type { OptionsStylistic, TypedFlatConfigItem } from "../types.ts";

/**
 * Directive comments the comment-length rules must never wrap, on top of the
 * plugin's built-in `eslint-*`, `stylelint-*` and `tslint:*` set. The plugin
 * matches each entry as a case-sensitive substring, so `Stryker disable` also
 * covers `Stryker disable next-line`.
 */
export const SEMANTIC_COMMENTS = [
	"oxlint-disable",
	"oxlint-enable",
	"Stryker disable",
	"Stryker restore",
];

export interface CommentLengthRuleOptions {
	maxLength: number;
	multiLineMaxLength: number;
	/** Directive comments treated as semantic (never wrapped). */
	semanticComments?: Array<string>;
	tabSize: number;
}

/**
 * Comment style rules shared between the ESLint and oxlint factories.
 *
 * The directive-comment rules themselves differ per linter
 * (`eslint-comments/*` vs `oxlint-comments/*`) and live in the respective
 * config modules.
 *
 * @param options - Shared rule options.
 * @returns The rule map.
 */
export function commentsRules({ stylistic = true }: OptionsStylistic = {}): NonNullable<
	TypedFlatConfigItem["rules"]
> {
	return {
		...(stylistic !== false
			? {
					"no-inline-comments": "error",
					"style/multiline-comment-style": ["error", "separate-lines"],
				}
			: {}),
	};
}

/**
 * Comment length rules shared between the ESLint and oxlint factories.
 *
 * @param options - Shared rule options.
 * @returns The rule map.
 */
export function commentLengthRules({
	maxLength,
	multiLineMaxLength,
	semanticComments,
	tabSize,
}: CommentLengthRuleOptions): NonNullable<TypedFlatConfigItem["rules"]> {
	return {
		"comment-length/limit-multi-line-comments": [
			"error",
			{
				maxLength: multiLineMaxLength,
				mode: "compact-on-overflow",
				...(semanticComments ? { semanticComments } : {}),
				tabSize,
			},
		],
		"comment-length/limit-single-line-comments": [
			"error",
			{
				maxLength,
				...(semanticComments ? { semanticComments } : {}),
				tabSize,
			},
		],
	};
}
