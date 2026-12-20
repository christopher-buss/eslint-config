import type { TypedFlatConfigItem } from "../types.ts";

/**
 * Landmines test-correctness rules shared between the ESLint and oxlint
 * factories.
 *
 * @returns The rule map.
 */
export function landminesTestRules(): NonNullable<TypedFlatConfigItem["rules"]> {
	return {
		"landmines/no-cold-import-in-test": "error",
		"landmines/no-elapsed-time-bound": "error",
		"landmines/no-fixed-sleep": "error",
		"landmines/no-parameter-branch": "error",
	};
}
