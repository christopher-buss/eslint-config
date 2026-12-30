/* eslint-disable unicorn/name-replacements -- "dist" is the build output directory, not an abbreviation. */
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const rootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const indexTypesPath = path.join(rootDirectory, "dist", "index.d.mts");
const contents = readFileSync(indexTypesPath, "utf8");

// The root ESLint bundle must not pull in oxlint type declarations. Match the
// oxlint type identifiers (Oxlint*, TypedOxlint* and the unprefixed re-exports)
// rather than the word "oxlint", which legitimately appears as the
// `oxlint?: boolean` option, plus any import/export from the "oxlint" module.
const oxlintTypePattern = /\b(?:Oxlint[A-Z]\w*|TypedOxlint\w*|DummyRuleMap|ExternalPluginEntry)\b/g;
const oxlintModulePattern = /(?:\bfrom|\bimport\()\s*["']oxlint["']/g;
const leaked = [
	...new Set([
		...Array.from(contents.matchAll(oxlintTypePattern), (match) => match[0]),
		...Array.from(contents.matchAll(oxlintModulePattern), (match) => match[0]),
	]),
].toSorted();

if (leaked.length > 0) {
	console.error(`[check-dist] dist/index.d.mts leaks oxlint references: ${leaked.join(", ")}`);
	process.exit(1);
}

console.log("[check-dist] dist/index.d.mts is free of oxlint references.");

// The lint runner launches every oxlint and oxfmt child through the bootstrap,
// and every ESLint child as the worker, and has no fallback without either, so
// a build that drops one ships a runner that cannot lint at all.
for (const entry of ["lint-bootstrap.mjs", "lint-eslint-worker.mjs"]) {
	if (!existsSync(path.join(rootDirectory, "dist", entry))) {
		console.error(`[check-dist] dist/${entry} is missing; isentinel-lint needs it.`);
		process.exit(1);
	}

	console.log(`[check-dist] dist/${entry} is present.`);
}

/**
 * Lint a YAML file with the build in explain mode, in a process where the YAML
 * plugin's package name does not resolve. An installed copy is in that state:
 * the plugin is part of the build and is not a dependency.
 *
 * @returns The rules that reported.
 */
async function lintYamlWithoutPluginPackage(): Promise<Array<null | string>> {
	registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === "eslint-plugin-yml") {
				throw new Error("eslint-plugin-yml is not installed");
			}

			return nextResolve(specifier, context);
		},
	});
	process.env["ESLINT_EXPLAIN"] = "1";

	const { ESLint } = await import("eslint");
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the build has the exports of the source
	const { isentinel } = (await import(
		pathToFileURL(path.join(rootDirectory, "dist", "index.mjs")).href
	)) as typeof import("../src/index.ts");
	const eslint = new ESLint({
		overrideConfig: await isentinel({ explain: ["yaml/plain-scalar"], gitignore: false }),
		overrideConfigFile: true,
	});
	const results = await eslint.lintFiles([
		path.join(rootDirectory, "fixtures", "explain", "sample.yaml"),
	]);
	return results.flatMap((result) => result.messages.map((message) => message.ruleId));
}

async function checkBundledYamlPlugin(): Promise<void> {
	const rules = await lintYamlWithoutPluginPackage();
	if (rules.join(",") !== "yaml/plain-scalar") {
		console.error(
			`[check-dist] explain mode did not lint YAML with the bundled plugin: ${rules.join(", ")}`,
		);
		process.exit(1);
	}

	console.log("[check-dist] explain mode lints YAML with the bundled plugin.");
}

void checkBundledYamlPlugin();
