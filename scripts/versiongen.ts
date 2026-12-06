import fs from "node:fs/promises";
import process from "node:process";
import { parsePnpmWorkspaceYaml } from "pnpm-workspace-yaml";

import { dependenciesMap } from "../src/cli/constants.ts";

/**
 * Write the catalog versions that the setup wizard adds to a project's
 * `devDependencies`.
 *
 * `--check` reports drift instead of writing, for the same reason as
 * `type-aware-gen.ts`: `pnpm gen` repairs the file in place and hides the
 * drift, so a catalog bump committed without regenerating would leave the
 * committed file stale.
 */

const OUTPUT = new URL("../src/cli/constants-generated.ts", import.meta.url);

const collator = new Intl.Collator();

const names = new Set(["eslint", "oxfmt", ...Object.values(dependenciesMap).flat()]);

const yaml = parsePnpmWorkspaceYaml(
	await fs.readFile(new URL("../pnpm-workspace.yaml", import.meta.url), "utf-8"),
).toJSON();
const catalogs = Object.values({
	default: yaml.catalog ?? {},
	...yaml.catalogs,
});

const versions = Object.fromEntries(
	Array.from(names, (name) => {
		const version = catalogs.map((catalog) => catalog[name]).find(Boolean);
		if (version === undefined) {
			throw new Error(`Package ${name} not found`);
		}

		return [name, version] as const;
	}).sort((a, b) => collator.compare(a[0], b[0])),
);

/**
 * Renders the version map, or reports the drift when checking.
 *
 * @returns The process exit code.
 */
async function main(): Promise<number> {
	const checking = process.argv.includes("--check");
	const desired = `export const versionsMap = ${JSON.stringify(versions, null, 2)}`;

	// An unreadable (or absent) file can never equal `desired`, so it falls
	// through to the write or the drift report.
	const current = await fs.readFile(OUTPUT, "utf8").catch(() => "");
	if (current === desired) {
		return 0;
	}

	if (checking) {
		console.error(
			"[versions] src/cli/constants-generated.ts is out of sync with the " +
				"catalog. Run `pnpm gen` and commit the result.",
		);
		return 1;
	}

	await fs.writeFile(OUTPUT, desired);
	return 0;
}

process.exit(await main());
