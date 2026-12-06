import jestPlugin from "eslint-plugin-jest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "vitest";

import { isRecord } from "../src/guards.ts";
import { oxlintFamilyPolicies } from "../src/oxlint/adapters.ts";
import { oxlintBugHolds, resolveOxlintRule } from "../src/oxlint/routing.ts";
import { bugProbes } from "./oxlint-bug-probes/probes.ts";
import type { BugProbe } from "./oxlint-bug-probes/runner.ts";
import { jsPluginFor, runProbe } from "./oxlint-bug-probes/runner.ts";
import { JEST_GLOBAL_PACKAGE_FILES } from "./oxlint-bug-probes/test-frameworks.ts";
import { OXLINT_TIMEOUT as timeout } from "./oxlint-run.ts";

interface ProbeCase {
	probe: BugProbe;
	rule: string;
}

const probeCases: Array<ProbeCase> = Object.entries(bugProbes).flatMap(([rule, probes]) => {
	return probes.map((probe) => ({ probe, rule }));
});

/**
 * The installed oxlint version, for the message a fixed bug produces.
 *
 * @returns The version from oxlint's `package.json`.
 */
function oxlintVersion(): string {
	const manifest: unknown = JSON.parse(
		readFileSync(
			path.resolve(import.meta.dirname, "..", "node_modules", "oxlint", "package.json"),
			"utf8",
		),
	);
	return isRecord(manifest) ? String(manifest["version"]) : "unknown";
}

/**
 * The failure a probe gives once oxlint stops showing the bug.
 *
 * @param probeCase - The probe that found no difference, and its hold.
 * @returns The message that tells the maintainer what to do.
 */
function fixedMessage({ probe, rule }: ProbeCase): string {
	return `oxlint ${oxlintVersion()} now matches ESLint for ${rule}: ${probe.title}; remove this probe, and remove the hold only when none of its other probes finds a difference (see ${probe.issue})`;
}

/** An issue on an upstream GitHub tracker, never this repository's own. */
const UPSTREAM_ISSUE =
	/^https:\/\/github\.com\/(?!christopher-buss\/eslint-config\/)[\w.-]+\/[\w.-]+\/issues\/\d+$/;

/**
 * Bug holds without an upstream issue: no issues at all, or a link that is not
 * an upstream issue. Such a hold cannot be audited and will never be fixed.
 *
 * @returns `rule: problem` pairs.
 */
function unlinkedHolds(): Array<string> {
	return Object.entries(oxlintBugHolds).flatMap(([rule, hold]) => {
		const issues: ReadonlyArray<string> = hold.issues;
		if (issues.length === 0) {
			return [`${rule}: no issue`];
		}

		return issues
			.filter((issue) => !UPSTREAM_ISSUE.test(issue))
			.map((issue) => `${rule}: ${issue}`);
	});
}

/**
 * Probes that name an issue their hold does not list.
 *
 * @returns `rule: issue` pairs.
 */
function strayProbeIssues(): Array<string> {
	return probeCases
		.filter(({ probe, rule }) => oxlintBugHolds[rule]?.issues.includes(probe.issue) !== true)
		.map(({ probe, rule }) => `${rule}: ${probe.issue}`);
}

/**
 * Bug holds the resolver does not route where the hold says the rule runs.
 *
 * @returns One line per mismatch.
 */
function routingMismatches(): Array<string> {
	return Object.entries(oxlintBugHolds).flatMap(([rule, hold]) => {
		if (rule.endsWith("/*")) {
			const policy = oxlintFamilyPolicies[rule.slice(0, -2)];
			return policy === hold.runsIn ? [] : [`${rule}: family policy ${String(policy)}`];
		}

		const { kind } = resolveOxlintRule(rule);
		const expected = hold.runsIn === "eslint" ? "eslint-only" : "js-plugin";
		return kind === expected ? [] : [`${rule}: routed ${kind}`];
	});
}

describe("oxlint bug holds", () => {
	it("should give every bug hold a probe, and every probe a hold", ({ expect }) => {
		expect.assertions(2);

		const holdsWithoutProbes = Object.entries(bugProbes)
			.filter(([, probes]) => probes.length === 0)
			.map(([rule]) => rule);

		expect(Object.keys(bugProbes).sort()).toStrictEqual(Object.keys(oxlintBugHolds).sort());
		expect(holdsWithoutProbes).toStrictEqual([]);
	});

	it("should link every bug hold to at least one upstream issue", ({ expect }) => {
		expect.assertions(1);

		expect(unlinkedHolds()).toStrictEqual([]);
	});

	it("should name only issues of its own hold in each probe", ({ expect }) => {
		expect.assertions(1);

		expect(strayProbeIssues()).toStrictEqual([]);
	});

	it("should route every bug hold where it says it runs", ({ expect }) => {
		expect.assertions(1);

		expect(routingMismatches()).toStrictEqual([]);
	});
});

describe("oxlint bug probes", () => {
	it(
		"should find no difference when both sides run the same rule",
		async ({ expect }) => {
			expect.assertions(2);

			// The control for every probe below: the ESLint rule on both sides
			// (through the jsPlugin in oxlint) must normalize to equal results,
			// so a probe only passes on a real difference.
			const { entry, oxlintName } = jsPluginFor("jest/valid-title");
			const settings = { jest: { globalPackage: "@rbxts/jest-globals" } };
			const result = await runProbe({
				eslint: {
					plugins: { jest: jestPlugin },
					rules: { "jest/valid-title": "error" },
					settings,
				},
				files: JEST_GLOBAL_PACKAGE_FILES,
				oxlint: { jsPlugins: [entry], rules: { [oxlintName]: "error" }, settings },
				title: "control",
			});

			expect(result.eslint).not.toStrictEqual([]);
			expect(result.oxlint).toStrictEqual(result.eslint);
		},
		timeout,
	);

	it.for(probeCases)(
		"should still show the bug behind the $rule hold: $probe.title",
		{ timeout },
		async (probeCase, { expect }) => {
			expect.assertions(2);

			const { eslint, oxlint } = await runProbe(probeCase.probe);

			expect([...eslint, ...oxlint], "the probe produced nothing").not.toStrictEqual([]);
			expect(oxlint, fixedMessage(probeCase)).not.toStrictEqual(eslint);
		},
	);
});
