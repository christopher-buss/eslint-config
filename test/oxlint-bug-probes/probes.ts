import tsPlugin from "@typescript-eslint/eslint-plugin";

import unicornPlugin from "eslint-plugin-unicorn";

import type { BugProbe } from "./runner.ts";
import { source } from "./runner.ts";
import { testFrameworkProbes } from "./test-frameworks.ts";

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
					'declare module "example" {',
					"\tconst value: string;",
					"}",
				),
			},
			issue: "https://github.com/oxc-project/oxc/issues/27469",
			oxlint: { plugins: ["typescript"], rules: { "no-shadow": "error" } },
			title: "the native port skips members of a declare module in a .d.ts file",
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
};
