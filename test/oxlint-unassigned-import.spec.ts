import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "vitest";

import { isRecord } from "../src/guards.ts";
import { oxlintImports } from "../src/oxlint/configs/imports.ts";
import { OXLINT_TIMEOUT, oxlintBinary } from "./oxlint-run.ts";

const isWindows = os.platform() === "win32";

const RULE = "import/no-unassigned-import";

const FIXTURE = [
	'import "vitest";',
	'import "jest-extended";',
	'import "@scope/pkg/jest-extended";',
	'import "other";',
	"",
].join("\n");

/**
 * The rule entry the preset sets for declaration files.
 *
 * @returns The entry from `isentinel/imports/oxlint/unassigned/dts`.
 */
function dtsRuleEntry(): unknown {
	const block = oxlintImports().find((config) => {
		return config.name === "isentinel/imports/oxlint/unassigned/dts";
	});

	return block?.rules?.[RULE];
}

/**
 * Lints `types.d.ts` in a directory and returns the lines the rule reported.
 *
 * @param directory - Directory with the fixture and `.oxlintrc.json`.
 * @returns The reported lines.
 */
function runOxlint(directory: string): Array<number> {
	const result = spawnSync(
		oxlintBinary(),
		["-c", ".oxlintrc.json", "--disable-nested-config", "-f", "json", "types.d.ts"],
		{ cwd: directory, encoding: "utf8", shell: isWindows },
	);

	if (result.status === null || result.status > 1) {
		throw new Error(`oxlint failed: status=${result.status}, stderr=${result.stderr}`);
	}

	const parsed: unknown = JSON.parse(result.stdout);
	const diagnostics =
		isRecord(parsed) && Array.isArray(parsed["diagnostics"]) ? parsed["diagnostics"] : [];

	return diagnostics
		.filter((diagnostic): diagnostic is { labels: Array<{ span: { line: number } }> } => {
			return (
				isRecord(diagnostic) &&
				typeof diagnostic["code"] === "string" &&
				diagnostic["code"].includes("no-unassigned-import") &&
				Array.isArray(diagnostic["labels"])
			);
		})
		.map((diagnostic) => diagnostic.labels[0]?.span.line ?? 0);
}

describe("oxlint import/no-unassigned-import in declaration files", () => {
	it(
		"allows vitest and jest-extended, including scoped subpaths",
		async ({ expect, onTestFinished }) => {
			expect.assertions(1);

			const directory = await fs.mkdtemp(path.join(os.tmpdir(), "unassigned-import-"));
			onTestFinished(async () => {
				await fs.rm(directory, { force: true, recursive: true });
			});

			await fs.writeFile(path.join(directory, "types.d.ts"), FIXTURE);
			await fs.writeFile(
				path.join(directory, ".oxlintrc.json"),
				JSON.stringify({
					categories: {},
					plugins: ["import"],
					rules: { [RULE]: dtsRuleEntry() },
				}),
			);

			expect(runOxlint(directory)).toStrictEqual([4]);
		},
		OXLINT_TIMEOUT,
	);
});
