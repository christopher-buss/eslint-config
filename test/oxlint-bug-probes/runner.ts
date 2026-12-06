import tsParser from "@typescript-eslint/parser";

import type { Linter } from "eslint";
import { ESLint } from "eslint";
import fs from "node:fs/promises";
import path from "node:path";

import { jsPluginAdapterFor } from "../../src/oxlint/adapters.ts";
import { resolveJsPluginSpecifier } from "../../src/oxlint/utils.ts";
import type { TypedFlatConfigItem } from "../../src/types.ts";
import { OXLINT_FIXTURES_TEMP, runOxlintFix, runOxlintLocations } from "../oxlint-run.ts";

/** One fixture and how each engine lints it. */
export interface ProbeSetup {
	/** The ESLint side: the rules under test, their plugins and settings. */
	eslint: {
		plugins?: TypedFlatConfigItem["plugins"];
		rules: Linter.RulesRecord;
		settings?: Record<string, unknown>;
		/** Give the parser a `tsconfig.json`, for type-aware rules. */
		typed?: boolean;
	};
	/** The files to lint, by path relative to the probe directory. */
	files: Readonly<Record<string, string>>;
	/** Compare the autofix output of this file instead of the reports. */
	fix?: string;
	/** The `.oxlintrc.json` for the oxlint side. */
	oxlint: Record<string, unknown> & { rules: Record<string, unknown> };
	/** What the probe shows. */
	title: string;
}

/**
 * An executable proof that an oxlint bug a hold works around still exists.
 *
 * The probe runs the same fixture through ESLint and through oxlint, each
 * configured as the preset configures the rule, and the hold stays valid only
 * while the two results differ — the `@ts-expect-error` of routing.
 */
export interface BugProbe extends ProbeSetup {
	/** The upstream issue this probe tracks, one of its hold's issues. */
	issue: string;
}

/** The probes of one hold. A hold without a probe has no executable check. */
export type HoldProbes = readonly [BugProbe, ...Array<BugProbe>];

/** What each engine produced for one probe. */
export interface ProbeResult {
	eslint: Array<string>;
	oxlint: Array<string>;
}

const TSCONFIG = JSON.stringify({
	compilerOptions: { module: "esnext", moduleResolution: "bundler", strict: true },
	include: ["**/*.ts"],
});

const SCRIPT_FILE = /\.[cm]?[jt]s$/;

/**
 * Join lines into a file with a trailing newline.
 *
 * @param lines - The lines of the file.
 * @returns The file text.
 */
export function source(...lines: Array<string>): string {
	return `${lines.join("\n")}\n`;
}

/**
 * Build a jsPlugin entry for the plugin that owns a rule, as the factory does.
 *
 * @param rule - The canonical ESLint rule name.
 * @returns The `.oxlintrc.json` jsPlugin entry and the rule's oxlint name.
 * @throws {Error} When no jsPlugin owns the rule.
 */
export function jsPluginFor(rule: string): {
	entry: { name: string; specifier: string };
	oxlintName: string;
} {
	const adapter = jsPluginAdapterFor(rule);
	if (adapter === undefined) {
		throw new Error(`No jsPlugin owns ${rule}`);
	}

	return {
		entry: {
			name: adapter.pluginAlias,
			specifier: resolveJsPluginSpecifier(adapter.specifier),
		},
		oxlintName: adapter.oxlintName,
	};
}

/**
 * Run one probe through both engines.
 *
 * Reports are reduced to `file:line rule` for the rules the probe enables.
 * Columns are left out: for some messages (an empty test title) the engines
 * point at different nodes of the same call. With {@link ProbeSetup.fix} the
 * result is the fixed file text instead.
 *
 * @param probe - The probe to run.
 * @returns What each engine produced, sorted.
 */
export async function runProbe(probe: ProbeSetup): Promise<ProbeResult> {
	await fs.mkdir(OXLINT_FIXTURES_TEMP, { recursive: true });
	const directory = await fs.mkdtemp(path.join(OXLINT_FIXTURES_TEMP, "probe-"));

	try {
		await writeProbe(probe, directory);
		const eslint = await runEslintSide(probe, directory);
		return { eslint, oxlint: await runOxlintSide(probe, directory) };
	} finally {
		await fs.rm(directory, { force: true, recursive: true });
	}
}

/**
 * Write the probe's files, its `.oxlintrc.json` and, when typed, a
 * `tsconfig.json`.
 *
 * @param probe - The probe to write.
 * @param directory - The scratch directory.
 */
async function writeProbe(probe: ProbeSetup, directory: string): Promise<void> {
	const files: Record<string, string> = {
		...probe.files,
		".oxlintrc.json": JSON.stringify({ categories: { correctness: "off" }, ...probe.oxlint }),
		...(probe.eslint.typed === true ? { "tsconfig.json": TSCONFIG } : {}),
	};

	await Promise.all(
		Object.entries(files).map(async ([file, code]) => {
			await fs.mkdir(path.dirname(path.join(directory, file)), { recursive: true });
			await fs.writeFile(path.join(directory, file), code);
		}),
	);
}

/**
 * The rule name without its plugin, the part both engines agree on.
 *
 * @param rule - An ESLint rule ID (`ts/no-shadow`) or an oxlint code
 *   (`eslint(no-shadow)`).
 * @returns The part after the plugin, such as `no-shadow`.
 */
function bareRuleName(rule: string): string {
	if (rule.endsWith(")")) {
		return rule.slice(rule.indexOf("(") + 1, -1);
	}

	return rule.slice(rule.indexOf("/") + 1);
}

async function runOxlintSide(probe: ProbeSetup, directory: string): Promise<Array<string>> {
	if (probe.fix !== undefined) {
		runOxlintFix(directory, probe.fix);
		return [await fs.readFile(path.join(directory, probe.fix), "utf8")];
	}

	const names = new Set(Object.keys(probe.oxlint.rules).map(bareRuleName));
	return runOxlintLocations(directory)
		.flatMap(({ code, location }) => {
			const name = bareRuleName(code);
			return names.has(name) ? [`${location} ${name}`] : [];
		})
		.sort();
}

function createEslint(probe: ProbeSetup, directory: string): ESLint {
	const { plugins = {}, rules, settings = {}, typed = false } = probe.eslint;
	return new ESLint({
		cwd: directory,
		fix: probe.fix !== undefined,
		overrideConfig: [
			{
				files: ["**/*.ts"],
				languageOptions: {
					parser: tsParser,
					parserOptions: typed
						? { project: "./tsconfig.json", tsconfigRootDir: directory }
						: {},
				},
			},
			{ plugins, rules, settings },
		],
		overrideConfigFile: true,
	});
}

async function runEslintSide(probe: ProbeSetup, directory: string): Promise<Array<string>> {
	const eslint = createEslint(probe, directory);
	const { rules } = probe.eslint;

	if (probe.fix !== undefined) {
		const [result] = await eslint.lintFiles([probe.fix]);
		return [result?.output ?? probe.files[probe.fix] ?? ""];
	}

	const scripts = Object.keys(probe.files).filter((file) => SCRIPT_FILE.test(file));
	const results = await eslint.lintFiles(scripts);
	const messages = results.flatMap((result) => {
		const file = path.relative(directory, result.filePath).replaceAll("\\", "/");
		return result.messages.map((message) => ({ file, message }));
	});

	const fatal = messages.filter(({ message }) => message.fatal === true);
	if (fatal.length > 0) {
		throw new Error(`ESLint could not parse the probe: ${JSON.stringify(fatal)}`);
	}

	return messages
		.flatMap(({ file, message }) => {
			const { line, ruleId } = message;
			return ruleId !== null && ruleId in rules
				? [`${file}:${line} ${bareRuleName(ruleId)}`]
				: [];
		})
		.sort();
}
