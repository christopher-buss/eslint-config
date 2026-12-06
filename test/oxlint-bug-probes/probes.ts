import tsPlugin from "@typescript-eslint/eslint-plugin";

import type { Linter } from "eslint";
import unicornPlugin from "eslint-plugin-unicorn";

import type { BugProbe } from "./runner.ts";
import { source } from "./runner.ts";
import { testFrameworkProbes } from "./test-frameworks.ts";

const USELESS_UNDEFINED: Linter.RuleEntry = ["error", { checkArguments: false }];

/**
 * Probes for every bug hold in `oxlintBugHolds`, keyed the same way.
 * `test/oxlint-bug-probes.spec.ts` runs them and checks that the keys match.
 */
export const bugProbes: Readonly<Record<string, ReadonlyArray<BugProbe>>> = {
	...testFrameworkProbes,
	"ts/no-shadow": [
		{
			eslint: { plugins: { ts: tsPlugin }, rules: { "ts/no-shadow": "error" } },
			files: {
				"control.ts": source(
					"const value = 1;",
					"export function read(): number {",
					"\tconst value = 2;",
					"\treturn value;",
					"}",
					"export { value };",
				),
				"types.d.ts": source(
					"declare const value: number;",
					"",
					"declare namespace Example {",
					"\tconst value: string;",
					"}",
				),
			},
			issue: "https://github.com/oxc-project/oxc/issues/27469",
			oxlint: { plugins: ["typescript"], rules: { "no-shadow": "error" } },
			title: "the native port skips members of a declare namespace in a .d.ts file",
		},
	],
	"ts/no-unsafe-class-instance-assignment": [
		{
			// The bug is in tsgolint: enabling this rule changes what
			// no-unsafe-return reports. The ESLint side runs no-unsafe-return
			// alone, as tsgolint does today. typescript-eslint shows the same
			// false positive once both rules share one program, so the ESLint
			// side must not enable this rule.
			eslint: {
				plugins: { ts: tsPlugin },
				rules: { "ts/no-unsafe-return": "error" },
				typed: true,
			},
			files: {
				"control.ts": source(
					"declare const loose: any;",
					"export function leak(): number {",
					"\treturn loose;",
					"}",
				),
				"repro.ts": source(
					"declare const options: { callback?: (value: number) => number };",
					"const { callback = (value) => value } = options;",
					"export const result = callback(1);",
				),
			},
			issue: "https://github.com/oxc-project/oxc/issues/30457",
			oxlint: {
				options: { typeAware: true },
				plugins: ["typescript"],
				rules: {
					"typescript/no-unsafe-class-instance-assignment": "error",
					"typescript/no-unsafe-return": "error",
				},
			},
			title: "enabling the rule in tsgolint makes no-unsafe-return report a typed parameter",
		},
	],
	"unicorn/no-lonely-if": [
		{
			eslint: {
				plugins: { unicorn: unicornPlugin },
				rules: { "unicorn/no-lonely-if": "error" },
			},
			files: {
				"input.ts": source(
					"declare const foo: boolean;",
					"declare const bar: boolean;",
					"declare function work(): void;",
					"if (foo) {",
					"\tif (bar) {",
					"\t\twork();",
					"\t}",
					"}",
				),
			},
			fix: "input.ts",
			issue: "https://github.com/oxc-project/oxc/issues/684",
			oxlint: { plugins: ["unicorn"], rules: { "unicorn/no-lonely-if": "error" } },
			title: "the native port has no autofix",
		},
	],
	"unicorn/no-useless-undefined": [
		{
			eslint: {
				plugins: { unicorn: unicornPlugin },
				rules: { "unicorn/no-useless-undefined": USELESS_UNDEFINED },
			},
			files: {
				"input.ts": source(
					"let a = undefined;",
					"const { b = undefined } = {} as { b?: number };",
					"function c(p = undefined): number {",
					"\treturn p ?? 1;",
					"}",
					"export { a, b, c };",
				),
			},
			fix: "input.ts",
			issue: "https://github.com/oxc-project/oxc/issues/28978",
			oxlint: {
				plugins: ["unicorn"],
				rules: { "unicorn/no-useless-undefined": USELESS_UNDEFINED },
			},
			title: "the native autofix keeps undefined in destructuring and parameter defaults",
		},
	],
};
