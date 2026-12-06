import type { Linter } from "eslint";
import { describe, it } from "vitest";

import { isUnusedDirective, settleUnusedDirectives } from "../src/unused-directives.ts";

function report(line: number, text: string): Linter.LintMessage {
	return { column: 1, line, message: text, ruleId: null, severity: 1 };
}

const WHOLE = report(
	3,
	"Unused eslint-disable directive (no problems were reported from 'a' or 'b').",
);
const ONLY_A = report(3, "Unused eslint-disable directive (no problems were reported from 'a').");
const ONLY_B = report(3, "Unused eslint-disable directive (no problems were reported from 'b').");

describe(isUnusedDirective, () => {
	it("should match the disable and enable reports ESLint writes", ({ expect }) => {
		expect.assertions(3);

		expect(isUnusedDirective(WHOLE)).toBe(true);
		expect(
			isUnusedDirective(
				report(
					9,
					"Unused eslint-enable directive (no matching eslint-disable directives were found for 'a').",
				),
			),
		).toBe(true);
		expect(
			isUnusedDirective(
				report(1, "Unused eslint-disable directive (no problems were reported)."),
			),
		).toBe(true);
	});

	it("should not match a rule's message", ({ expect }) => {
		expect.assertions(1);

		expect(isUnusedDirective({ ...WHOLE, ruleId: "unicorn/no-unused" })).toBe(false);
	});
});

describe(settleUnusedDirectives, () => {
	it("should keep a report every pass makes, once", ({ expect }) => {
		expect.assertions(1);

		expect(settleUnusedDirectives([[WHOLE], [{ ...WHOLE }]])).toStrictEqual([WHOLE]);
	});

	it("should drop a report one pass does not make", ({ expect }) => {
		expect.assertions(1);

		expect(settleUnusedDirectives([[WHOLE], []])).toStrictEqual([]);
	});

	it("should keep the per-rule report for a rule unused in every pass", ({ expect }) => {
		expect.assertions(1);

		// One pass used 'a', so it reports only 'b'; the other used neither.
		expect(settleUnusedDirectives([[ONLY_B], [WHOLE]])).toStrictEqual([ONLY_B]);
	});

	it("should drop a whole-comment report when one pass used a rule of it", ({ expect }) => {
		expect.assertions(1);

		// Each pass used one rule, so nothing is unused.
		expect(settleUnusedDirectives([[ONLY_B], [ONLY_A]])).toStrictEqual([]);
	});

	it("should keep a single pass's verdict as it stands", ({ expect }) => {
		expect.assertions(1);

		expect(settleUnusedDirectives([[WHOLE, ONLY_A]])).toStrictEqual([WHOLE, ONLY_A]);
	});

	it("should treat a report without a rule list as covering every rule", ({ expect }) => {
		expect.assertions(2);

		const bare = report(5, "Unused eslint-disable directive (no problems were reported).");

		expect(settleUnusedDirectives([[bare], [bare]])).toStrictEqual([bare]);
		expect(settleUnusedDirectives([[bare], []])).toStrictEqual([]);
	});

	it("should keep an enable report apart from a disable report on the same line", ({
		expect,
	}) => {
		expect.assertions(1);

		const enable = report(
			3,
			"Unused eslint-enable directive (no matching eslint-disable directives were found for 'a').",
		);

		expect(settleUnusedDirectives([[enable], [ONLY_A]])).toStrictEqual([]);
	});

	it("should compare reports per line", ({ expect }) => {
		expect.assertions(1);

		expect(settleUnusedDirectives([[ONLY_A], [{ ...ONLY_A, line: 4 }]])).toStrictEqual([]);
	});

	it("should keep nothing when no pass voted", ({ expect }) => {
		expect.assertions(1);

		expect(settleUnusedDirectives([])).toStrictEqual([]);
	});
});
