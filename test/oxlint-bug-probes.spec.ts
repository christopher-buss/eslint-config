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
	const see = probe.issue === undefined ? "" : ` (see ${probe.issue})`;
	return `oxlint ${oxlintVersion()} now matches ESLint for ${rule}: ${probe.title}; remove the hold${see}`;
}

/**
 * Bug holds with no issue link although a probe still shows a difference.
 *
 * @returns The held rules.
 */
function unlinkedHolds(): Array<string> {
	return Object.entries(oxlintBugHolds)
		.filter(([rule, hold]) => {
			const probes = bugProbes[rule] ?? [];
			return hold.issues.length === 0 && probes.some((probe) => probe.stale === undefined);
		})
		.map(([rule]) => rule);
}

/**
 * Probes that name an issue their hold does not list.
 *
 * @returns `rule: issue` pairs.
 */
function strayProbeIssues(): Array<string> {
	return probeCases
		.filter(({ probe, rule }) => {
			return (
				probe.issue !== undefined &&
				oxlintBugHolds[rule]?.issues.includes(probe.issue) !== true
			);
		})
		.map(({ probe, rule }) => `${rule}: ${String(probe.issue)}`);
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
		expect.assertions(1);

		expect(Object.keys(bugProbes).sort()).toStrictEqual(Object.keys(oxlintBugHolds).sort());
	});

	it("should link every bug hold with a known difference to an issue", ({ expect }) => {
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

	it.for(probeCases.filter(({ probe }) => probe.stale === undefined))(
		"should still show the bug behind the $rule hold: $probe.title",
		{ timeout },
		async (probeCase, { expect }) => {
			expect.assertions(2);

			const { eslint, oxlint } = await runProbe(probeCase.probe);

			expect([...eslint, ...oxlint], "the probe produced nothing").not.toStrictEqual([]);
			expect(oxlint, fixedMessage(probeCase)).not.toStrictEqual(eslint);
		},
	);

	it.for(probeCases.filter(({ probe }) => probe.stale !== undefined))(
		"should still match ESLint for the stale $rule hold ($probe.stale)",
		{ timeout },
		async ({ probe }, { expect }) => {
			expect.assertions(1);

			const { eslint, oxlint } = await runProbe(probe);

			expect(oxlint).toStrictEqual(eslint);
		},
	);
});
