import type { ESLint, Linter } from "eslint";
import { describe, it } from "vitest";

import { NO_ESLINT_ARGS } from "../src/lint-cli/lib/cli/eslint-args.ts";
import type { EslintOutcome } from "../src/lint-cli/lib/report/protocol.ts";
import { combineResults, summarize } from "../src/lint-cli/lib/report/summary.ts";

function message(
	line: number,
	column: number,
	severity: 1 | 2,
	ruleId: string,
): Linter.LintMessage {
	return { column, line, message: ruleId, ruleId, severity };
}

function result(filePath: string, messages: Array<Linter.LintMessage>): ESLint.LintResult {
	const errors = messages.filter((entry) => entry.severity === 2);
	return {
		errorCount: errors.length,
		fatalErrorCount: 0,
		filePath,
		fixableErrorCount: 0,
		fixableWarningCount: 0,
		messages,
		suppressedMessages: [],
		usedDeprecatedRules: [],
		warningCount: messages.length - errors.length,
	};
}

function replied(results: Array<ESLint.LintResult>): EslintOutcome {
	return { kind: "results", results, rulesMeta: {} };
}

describe(combineResults, () => {
	it("should merge one file's results from two passes into one, by line then column", ({
		expect,
	}) => {
		expect.assertions(1);

		const fast = [
			result("/p/a.ts", [message(3, 1, 1, "fast/b"), message(1, 5, 2, "fast/a")]),
			result("/p/b.json", [message(1, 1, 2, "json/x")]),
		];
		const typed = [result("/p/a.ts", [message(1, 2, 2, "ts/a"), message(2, 1, 1, "ts/b")])];

		expect(combineResults([fast, typed])).toStrictEqual([
			{
				...result("/p/a.ts", [
					message(1, 2, 2, "ts/a"),
					message(1, 5, 2, "fast/a"),
					message(2, 1, 1, "ts/b"),
					message(3, 1, 1, "fast/b"),
				]),
			},
			result("/p/b.json", [message(1, 1, 2, "json/x")]),
		]);
	});

	it("should keep a file's source when only the later pass reported it", ({ expect }) => {
		expect.assertions(1);

		const fast = [result("/p/a.ts", [])];
		const typed = [{ ...result("/p/a.ts", [message(1, 1, 2, "ts/a")]), source: "let a;\n" }];

		expect(combineResults([fast, typed])[0]!.source).toBe("let a;\n");
	});

	it("should sort the files by path, whichever pass finished first", ({ expect }) => {
		expect.assertions(1);

		const fast = [result("/p/c.ts", []), result("/p/a.ts", [])];
		const typed = [result("/p/b.ts", [])];

		expect(combineResults([typed, fast]).map((entry) => entry.filePath)).toStrictEqual([
			"/p/a.ts",
			"/p/b.ts",
			"/p/c.ts",
		]);
	});

	it("should sum every count and keeps suppressed messages from both passes", ({ expect }) => {
		expect.assertions(1);

		const first: ESLint.LintResult = {
			...result("/p/a.ts", []),
			fixableErrorCount: 1,
			suppressedMessages: [{ ...message(4, 1, 2, "x"), suppressions: [] }],
		};
		const second: ESLint.LintResult = {
			...result("/p/a.ts", []),
			fatalErrorCount: 1,
			fixableWarningCount: 2,
			suppressedMessages: [{ ...message(2, 1, 2, "y"), suppressions: [] }],
		};

		expect(combineResults([[first], [second]])).toStrictEqual([
			{
				...result("/p/a.ts", []),
				fatalErrorCount: 1,
				fixableErrorCount: 1,
				fixableWarningCount: 2,
				suppressedMessages: [
					{ ...message(2, 1, 2, "y"), suppressions: [] },
					{ ...message(4, 1, 2, "x"), suppressions: [] },
				],
			},
		]);
	});
});

describe(summarize, () => {
	it("should exit 0 for clean passes", ({ expect }) => {
		expect.assertions(2);

		const summary = summarize([replied([result("/p/a.ts", [])])], NO_ESLINT_ARGS);

		expect(summary.code).toBe(0);
		expect(summary.results).toHaveLength(1);
	});

	it("should exit 1 when any pass reports an error", ({ expect }) => {
		expect.assertions(1);

		const summary = summarize(
			[
				replied([result("/p/a.ts", [])]),
				replied([result("/p/a.ts", [message(1, 1, 2, "ts/a")])]),
			],
			NO_ESLINT_ARGS,
		);

		expect(summary.code).toBe(1);
	});

	it("should count --max-warnings over the warnings of every pass together", ({ expect }) => {
		expect.assertions(4);

		const outcomes = [
			replied([result("/p/a.ts", [message(1, 1, 1, "fast/a")])]),
			replied([result("/p/b.ts", [message(1, 1, 1, "ts/a")])]),
		];

		expect(summarize(outcomes, { ...NO_ESLINT_ARGS, maxWarnings: 2 }).code).toBe(0);

		const exceeded = summarize(outcomes, { ...NO_ESLINT_ARGS, maxWarnings: 1 });

		expect(exceeded.code).toBe(1);
		expect(exceeded.maxWarningsExceeded).toStrictEqual({ foundWarnings: 2, maxWarnings: 1 });
		expect(summarize(outcomes, NO_ESLINT_ARGS).code).toBe(0);
	});

	it("should hide warnings under --quiet but count them toward --max-warnings", ({ expect }) => {
		expect.assertions(4);

		const summary = summarize(
			[replied([result("/p/a.ts", [message(1, 1, 1, "w"), message(2, 1, 2, "e")])])],
			{ ...NO_ESLINT_ARGS, maxWarnings: 0, quiet: true },
		);

		expect(summary.results[0]!.messages).toStrictEqual([message(2, 1, 2, "e")]);
		expect(summary.results[0]!.warningCount).toBe(0);
		expect(summary.maxWarningsExceeded).toStrictEqual({ foundWarnings: 1, maxWarnings: 0 });
		expect(summary.code).toBe(1);
	});

	it("should drop the files with no errors under --quiet", ({ expect }) => {
		expect.assertions(1);

		const summary = summarize(
			[replied([result("/p/a.ts", [message(1, 1, 1, "w")]), result("/p/b.ts", [])])],
			{ ...NO_ESLINT_ARGS, quiet: true },
		);

		expect(summary.results).toStrictEqual([]);
	});

	it("should exit 2 with the message when a pass failed fatally", ({ expect }) => {
		expect.assertions(2);

		const summary = summarize(
			[
				replied([result("/p/a.ts", [message(1, 1, 2, "fast/a")])]),
				{ kind: "fatal", message: "No files matching the pattern", version: "10.0.0" },
			],
			NO_ESLINT_ARGS,
		);

		expect(summary.code).toBe(2);
		expect(summary.failures).toStrictEqual([
			"\nOops! Something went wrong! :(\n\nESLint: 10.0.0\n\nNo files matching the pattern\n",
		]);
	});

	it("should exit 2 when a pass died without a reply", ({ expect }) => {
		expect.assertions(2);

		const summary = summarize(
			[replied([result("/p/a.ts", [])]), { kind: "died" }],
			NO_ESLINT_ARGS,
		);

		expect(summary.code).toBe(2);
		expect(summary.failures).toStrictEqual([]);
	});

	it("should merge the rule metadata of every pass", ({ expect }) => {
		expect.assertions(1);

		const summary = summarize(
			[
				{ kind: "results", results: [], rulesMeta: { a: { type: "problem" } } },
				{ kind: "results", results: [], rulesMeta: { b: { type: "layout" } } },
			],
			NO_ESLINT_ARGS,
		);

		expect(summary.rulesMeta).toStrictEqual({ a: { type: "problem" }, b: { type: "layout" } });
	});
});
