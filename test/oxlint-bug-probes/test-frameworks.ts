import vitestPlugin from "@vitest/eslint-plugin";

import type { Linter } from "eslint";
import jestPlugin from "eslint-plugin-jest";

import type { BugProbe } from "./runner.ts";
import { source } from "./runner.ts";

const VALID_TITLE: Linter.RuleEntry = [
	"error",
	{
		ignoreTypeOfDescribeName: true,
		mustMatch: { it: ["^should", 'Test title must start with "should"'] },
	},
];

const TYPECHECK_ISSUE = "https://github.com/oxc-project/oxc/issues/30875";

const JEST_SETTINGS = { jest: { globalPackage: "@rbxts/jest-globals" } };

const MUST_MATCH_BODY = ['describe("x", () => {', '\tit("derives a thing", () => {});', "});"];

/**
 * Test files that use Jest both as globals and through `@rbxts/jest-globals`.
 * Both engines see the globals; only one that reads `globalPackage` sees the
 * import.
 */
export const JEST_GLOBAL_PACKAGE_FILES: Readonly<Record<string, string>> = {
	"globals.spec.ts": source('describe("", () => {});'),
	"imported.spec.ts": source(
		'import { describe, it } from "@rbxts/jest-globals";',
		"",
		'describe("", () => {',
		'\tit("", () => {});',
		"});",
	),
};

const TYPED_TITLES = source(
	'import { describe, it } from "vitest";',
	"",
	'import { helper, LABEL, Widget } from "./subject";',
	"",
	'describe("x", () => {',
	'\tit("", () => {});',
	"\tit(helper, () => {});",
	"\tit(Widget, () => {});",
	"\tit(LABEL, () => {});",
	"});",
);

/** Probes for the Jest and Vitest holds. */
export const testFrameworkProbes: Readonly<Record<string, ReadonlyArray<BugProbe>>> = {
	"jest/*": [
		{
			eslint: {
				plugins: { jest: jestPlugin },
				rules: { "jest/valid-title": "error" },
				settings: JEST_SETTINGS,
			},
			files: JEST_GLOBAL_PACKAGE_FILES,
			issue: "https://github.com/oxc-project/oxc/issues/23290",
			oxlint: {
				plugins: ["jest"],
				rules: { "jest/valid-title": "error" },
				settings: JEST_SETTINGS,
			},
			title: "the native jest plugin ignores settings.jest.globalPackage",
		},
		{
			eslint: { plugins: { jest: jestPlugin }, rules: { "jest/valid-title": VALID_TITLE } },
			files: { "must.spec.ts": source(...MUST_MATCH_BODY) },
			issue: "https://github.com/oxc-project/oxc/issues/30877",
			oxlint: { plugins: ["jest"], rules: { "jest/valid-title": VALID_TITLE } },
			title: "the native jest/valid-title ignores the [pattern, message] form of mustMatch",
		},
	],
	"vitest/prefer-describe-function-title": [
		{
			eslint: {
				plugins: { vitest: vitestPlugin },
				rules: { "vitest/prefer-describe-function-title": "error" },
				settings: { vitest: { typecheck: true } },
				typed: true,
			},
			files: {
				"repro.test.ts": source(
					'import { describe } from "vitest";',
					"",
					'import { helper } from "./subject";',
					"",
					'describe("helper", () => {});',
					"describe(helper, () => {});",
				),
				"subject.ts": source("export function helper(): number { return 1; }"),
			},
			issue: TYPECHECK_ISSUE,
			oxlint: {
				plugins: ["vitest"],
				rules: { "vitest/prefer-describe-function-title": "error" },
				settings: { vitest: { typecheck: true } },
			},
			title: "the native port reports no string title under typecheck",
		},
	],
	"vitest/valid-title": [
		{
			eslint: {
				plugins: { vitest: vitestPlugin },
				rules: { "vitest/valid-title": VALID_TITLE },
				settings: { vitest: { typecheck: true } },
				typed: true,
			},
			files: {
				"repro.test.ts": TYPED_TITLES,
				"subject.ts": source(
					"export function helper(): number { return 1; }",
					"export class Widget {}",
					'export const LABEL = "should x";',
				),
			},
			issue: TYPECHECK_ISSUE,
			oxlint: {
				plugins: ["vitest"],
				rules: { "vitest/valid-title": VALID_TITLE },
				settings: { vitest: { typecheck: true } },
			},
			title: "the native port reports function, class and string-variable titles under typecheck",
		},
		{
			eslint: {
				plugins: { vitest: vitestPlugin },
				rules: { "vitest/valid-title": VALID_TITLE },
				settings: { vitest: { typecheck: true } },
				typed: true,
			},
			files: {
				"describe.test.ts": source(
					'import { describe } from "vitest";',
					"",
					'describe("", () => {});',
				),
			},
			issue: TYPECHECK_ISSUE,
			oxlint: {
				plugins: ["vitest"],
				rules: { "vitest/valid-title": VALID_TITLE },
				settings: { vitest: { typecheck: true } },
			},
			title: "the native port skips every describe title check under typecheck",
		},
		{
			eslint: {
				plugins: { vitest: vitestPlugin },
				rules: { "vitest/valid-title": VALID_TITLE },
			},
			files: {
				"must.test.ts": source(
					'import { describe, it } from "vitest";',
					"",
					...MUST_MATCH_BODY,
				),
			},
			issue: "https://github.com/oxc-project/oxc/issues/30877",
			oxlint: { plugins: ["vitest"], rules: { "vitest/valid-title": VALID_TITLE } },
			title: "the native port ignores the [pattern, message] form of mustMatch",
		},
	],
};
