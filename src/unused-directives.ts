import type { Linter } from "eslint";

// ESLint exposes no structured field for these reports (`ruleId` is `null`), so
// matching depends on its message text.
const UNUSED_DIRECTIVE = /^Unused eslint-(?:disable|enable) directive/u;
const QUOTED_RULE = /'([^']+)'/gu;

/**
 * Whether a message is ESLint's report of an unused `eslint-disable` or
 * `eslint-enable` directive.
 *
 * @param message - A lint message.
 * @returns Whether it reports an unused directive.
 */
export function isUnusedDirective(message: Linter.LintMessage): boolean {
	return message.ruleId === null && UNUSED_DIRECTIVE.test(message.message);
}

/**
 * Settle the unused-directive reports of several passes that each linted a part
 * of one file's rules.
 *
 * A pass reports a directive unused when none of the rules it runs used it, so
 * a directive for a rule of another pass looks unused to it. A rule in a
 * directive is unused only when no pass that saw it used it: a report survives
 * only if every rule it names is reported unused by every pass. Identical
 * reports from several passes are kept once.
 *
 * A pass that used none of a directive's rules reports the whole comment; one
 * that used some reports each unused rule on its own, with a fix that removes
 * just that rule. So a partly used directive keeps the per-rule reports, and
 * their fixes never touch a rule any pass used.
 *
 * @param votes - The unused-directive reports of each pass that saw the
 *   directives. An empty vote keeps nothing: that pass found every directive
 *   used, or has no verdict to give.
 * @returns The reports that survive, in vote order.
 */
export function settleUnusedDirectives(
	votes: ReadonlyArray<ReadonlyArray<Linter.LintMessage>>,
): Array<Linter.LintMessage> {
	const unused = votes.map((reports) => new Set(reports.flatMap(directiveKeys)));
	const emitted = new Set<string>();
	const kept: Array<Linter.LintMessage> = [];
	for (const message of votes.flat()) {
		const keys = directiveKeys(message);
		const id = keys.join("\n");
		const isUnused = keys.every((key) => unused.every((set) => set.has(key)));
		if (!isUnused || emitted.has(id)) {
			continue;
		}

		emitted.add(id);
		kept.push(message);
	}

	return kept;
}

/**
 * Keys each rule an unused-directive report names, so reports from different
 * passes compare per rule. A report without a rule list covers every rule.
 *
 * @param message - An unused-directive report.
 * @returns One key per named rule.
 */
function directiveKeys(message: Linter.LintMessage): Array<string> {
	const kind = message.message.startsWith("Unused eslint-enable") ? "enable" : "disable";
	const rules = Array.from(message.message.matchAll(QUOTED_RULE), ([, rule]) => rule);
	return (rules.length > 0 ? rules : ["*"]).map((rule) => `${message.line}\0${kind}\0${rule}`);
}
