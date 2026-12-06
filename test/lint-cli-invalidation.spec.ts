// cspell:words tsbuildinfo typeaware globals CLAUDECODE normalised buildinfo
// cspell:words tsgate
import fileEntryCache from "file-entry-cache";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "vitest";
import { describe, it } from "vitest";

import { writeHybridStatus } from "../src/hybrid-status.ts";
import type { BustOutcome } from "../src/lint-cli/lib/cache/bust.ts";
import { applyHashBust, CONFIG_DRIFT } from "../src/lint-cli/lib/cache/bust.ts";
import { computeConfigHash } from "../src/lint-cli/lib/cache/config-hash.ts";
import {
	ALL_CACHE_FILES,
	CACHE_FILE_FAST,
	CACHE_FILE_TYPE_AWARE,
	cacheFileFor,
} from "../src/lint-cli/lib/cache/constants.ts";
import { normalizePath, openCache } from "../src/lint-cli/lib/cache/entries.ts";
import { applyTypeAwareInvalidation } from "../src/lint-cli/lib/cache/invalidation.ts";
import { parseArguments } from "../src/lint-cli/lib/cli/options.ts";
import type { RunContext } from "../src/lint-cli/lib/context.ts";
import { resolveCacheKey } from "../src/lint-cli/lib/context.ts";
import type { CommandPlan } from "../src/lint-cli/lib/plan/compose.ts";
import { plan } from "../src/lint-cli/lib/plan/plan.ts";
import type { PassPlan } from "../src/lint-cli/lib/plan/sizing.ts";
import { stateDirectory } from "../src/lint-cli/lib/state.ts";
import { computeAffectedFiles, hasBuilderState } from "../src/lint-cli/lib/typescript/affected.ts";
import { allPasses, composeInDirectory, runContext, writeCacheFile } from "./lint-cli-helpers.ts";

/**
 * The config-variant key every fixture here runs under. All of these drive the
 * runner with an empty environment, so the key they resolve is fixed.
 */
const TEST_KEY = resolveCacheKey({});

/** The keyed type-aware cache file the runner reads and writes in a fixture. */
const TYPE_AWARE_CACHE = cacheFileFor(CACHE_FILE_TYPE_AWARE, TEST_KEY);

/** The keyed fast-pass cache file the runner reads and writes in a fixture. */
const FAST_CACHE = cacheFileFor(CACHE_FILE_FAST, TEST_KEY);

/** An environment that resolves to the no-autofix agent config variant. */
const AGENT_ENVIRONMENT = { ESLINT_AGENT_NO_AUTOFIX: "1" };

/** The agent variant's config-variant key. */
const AGENT_KEY = resolveCacheKey(AGENT_ENVIRONMENT);

/** The type-aware builder state-file prefix for the default variant. */
const TYPE_AWARE_BUILD_INFO = `tsbuildinfo-typeaware-${TEST_KEY}`;

/** The full-config builder state-file prefix for the default variant. */
const FULL_BUILD_INFO = `tsbuildinfo-full-${TEST_KEY}`;

// Every fixture names its lib: the es2020 default pulls in the DOM types,
// which TypeScript would parse again for every program a test builds.
const TSCONFIG = JSON.stringify({
	compilerOptions: { lib: ["es2020"], module: "commonjs", strict: true, target: "es2020" },
	include: ["src"],
});

/** The fixture the per-variant cache isolation tests share. */
const VARIANT_FIXTURE = {
	"eslint.config.ts": "export default [];\n",
	"src/a.ts": "export function a(): number { return 1; }\n",
	"tsconfig.json": TSCONFIG,
};

const DOM_TSCONFIG = JSON.stringify({
	compilerOptions: { lib: ["es2020", "dom"], module: "commonjs", strict: true, target: "es2020" },
	include: ["src"],
});

function createFixture(
	files: Record<string, string>,
	onTestFinished: TestContext["onTestFinished"],
): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-fx-"));

	onTestFinished(() => {
		fs.rmSync(root, { force: true, recursive: true });
	});

	// A sibling `node_modules/typescript` junction lets the CLI resolve the
	// real typescript from the fixture cwd. Sources stay outside any
	// node_modules path: TS never reports node_modules files affected.
	const typescriptDirectory = path.dirname(
		createRequire(import.meta.url).resolve("typescript/package.json"),
	);
	fs.mkdirSync(path.join(root, "node_modules"), { recursive: true });
	fs.symlinkSync(
		fs.realpathSync(typescriptDirectory),
		path.join(root, "node_modules", "typescript"),
		"junction",
	);

	const directory = path.join(root, "project");
	for (const [relative, content] of Object.entries(files)) {
		const absolute = path.join(directory, relative);
		fs.mkdirSync(path.dirname(absolute), { recursive: true });
		fs.writeFileSync(absolute, content);
	}

	// Seed a fresh hybrid status so the CLI's hybrid check trusts it rather
	// than probing a (here absent) ESLint binary. These fixtures ship no
	// eslint config file, so the status is always fresh; the seed keeps the
	// runner's oxlint/notice behaviour identical to a real hybrid project.
	fs.mkdirSync(path.join(directory, "node_modules"), { recursive: true });
	writeHybridStatus(directory, true);

	return directory;
}

/**
 * A solution-style entry tsconfig whose files all live behind `references`,
 * one of them behind a *nested* solution — the shape that made builder
 * invalidation a silent no-op before reference resolution recursed.
 */
const SOLUTION_FIXTURE = {
	"app/b.ts": "import { a } from '../src/a';\nexport function b() { return a(); }\n",
	"app/tsconfig.json": JSON.stringify({
		compilerOptions: {
			composite: true,
			lib: ["es2020"],
			module: "commonjs",
			strict: true,
			target: "es2020",
		},
		include: ["."],
	}),
	"nested-solution/tsconfig.json": JSON.stringify({
		files: [],
		include: [],
		references: [{ path: "../app" }],
	}),
	"src/a.ts": "export function a() { return 1; }\n",
	"tsconfig.json": JSON.stringify({
		files: [],
		include: [],
		references: [{ path: "./tsconfig.lib.json" }, { path: "./nested-solution" }],
	}),
	"tsconfig.lib.json": JSON.stringify({
		compilerOptions: {
			composite: true,
			lib: ["es2020"],
			module: "commonjs",
			strict: true,
			target: "es2020",
		},
		include: ["src"],
	}),
};

/**
 * Builder state files matching a prefix. Every project's buildinfo is suffixed
 * with a digest of its tsconfig path, which is a temp directory here and so
 * cannot be spelled out — tests match the stable prefix and count instead.
 *
 * @param directory - The fixture project root.
 * @param prefix - The `tsbuildinfo-<mode>-<key>` prefix to match.
 * @returns The matching absolute paths, empty when the cache directory is absent.
 */
function builderStateFiles(directory: string, prefix: string): Array<string> {
	const cacheDirectory = stateDirectory(directory);
	if (!fs.existsSync(cacheDirectory)) {
		return [];
	}

	return fs
		.readdirSync(cacheDirectory)
		.filter((name) => name.startsWith(prefix))
		.map((name) => path.join(cacheDirectory, name));
}

/**
 * The content of every type-aware builder state file, in the order
 * {@link builderStateFiles} lists them. A run that skipped the builder leaves
 * these byte-identical; one that ran it over a changed program does not.
 *
 * @param directory - The fixture project root.
 * @returns The matching files' contents.
 */
function builderStateContents(directory: string): Array<string> {
	return builderStateFiles(directory, TYPE_AWARE_BUILD_INFO).map((file) => {
		return fs.readFileSync(file, "utf8");
	});
}

/**
 * Compose a default (mutating) run inside a fixture, without the ambient git
 * environment.
 *
 * @param directory - The fixture project root.
 * @param argv - The CLI arguments (default: none).
 * @returns The composed command plan.
 */
function composeInFixture(directory: string, argv: Array<string> = []): CommandPlan {
	return composeInDirectory(argv, directory, { mutate: true });
}

/**
 * Describe a mutating run against a fixture, for the variant the environment
 * selects. The fixtures here drive the modules directly rather than through
 * `plan`, so each needs the same run context the planner would have built.
 *
 * @param directory - The fixture project root.
 * @param environment - The environment identifying the config variant.
 * @returns The run context.
 */
function runFor(directory: string, environment: NodeJS.ProcessEnv = {}): RunContext {
	return runContext(directory, { environment, mutate: true });
}

function seedCache(cacheFile: string, files: Array<string>): void {
	const cache = fileEntryCache.create(path.basename(cacheFile), path.dirname(cacheFile));
	for (const file of files) {
		cache.getFileDescriptor(file);
	}

	cache.reconcile();
}

/**
 * Seed a cache whose entries hold stored lint results, as ESLint writes them.
 *
 * @param cacheFile - The cache file to write.
 * @param files - The files to record.
 * @param reported - The files whose stored result holds one error.
 */
function seedResults(cacheFile: string, files: Array<string>, reported: Array<string>): void {
	const cache = fileEntryCache.create(path.basename(cacheFile), path.dirname(cacheFile));
	for (const file of files) {
		const messages = reported.includes(file)
			? [{ column: 1, line: 1, message: "stale", ruleId: "no-op", severity: 2 }]
			: [];
		cache.getFileDescriptor(file).meta.data = {
			results: { errorCount: messages.length, filePath: file, messages, warningCount: 0 },
		};
	}

	cache.reconcile();
}

function cacheHasEntry(cacheFile: string, file: string): boolean {
	if (!fs.existsSync(cacheFile)) {
		return false;
	}

	const cache = fileEntryCache.createFromFile(cacheFile);
	const target = normalizePath(file);
	return cache.cache.keys().some((key) => normalizePath(key) === target);
}

function touch(file: string): void {
	const future = Date.now() / 1000 + 60;
	fs.utimesSync(file, future, future);
}

function invalidate(
	cwd: string,
	targetFiles: Array<string>,
	alreadyDirty: ReadonlySet<string>,
	environment: NodeJS.ProcessEnv = {},
): ReturnType<typeof applyTypeAwareInvalidation> {
	const cacheLocation = path.join(cwd, ".eslintcache");
	return applyTypeAwareInvalidation(runFor(cwd, environment), {
		alreadyDirty,
		// The runner always hands over the handle it opened for the dirty
		// query; `undefined` when the cache file does not exist yet.
		cache: openCache(cacheLocation, false),
		cacheLocation,
		mode: undefined,
		targetFiles,
	});
}

describe(computeAffectedFiles, () => {
	it("should report every file on the first run, then nothing when unchanged", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(4);

		const directory = createFixture(
			{
				"src/a.ts": "export function a(): number { return 1; }\n",
				"src/b.ts":
					"import { a } from './a';\nexport function b(): number { return a() + 1; }\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const first = computeAffectedFiles(runFor(directory), undefined);

		expect(first!.firstRun).toBe(true);
		expect(first!.affected.size).toBeGreaterThan(0);

		const second = computeAffectedFiles(runFor(directory), undefined);

		expect(second!.firstRun).toBe(false);
		expect(second!.affected.size).toBe(0);
	});

	it("should skip gracefully when no tsconfig is present", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = createFixture({ "src/a.ts": "export const a = 1;\n" }, onTestFinished);

		expect(computeAffectedFiles(runFor(directory), undefined)).toBeUndefined();
	});

	it("should resolve files through a nested solution-style reference graph", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = createFixture(SOLUTION_FIXTURE, onTestFinished);
		const first = computeAffectedFiles(runFor(directory), undefined);

		expect(first!.firstRun).toBe(true);
		// The entry tsconfig owns no files; both of these come from a
		// referenced project, `app/b.ts` via a nested solution-style one.
		// `affected` holds OS-normalised paths, so compare in that form.
		expect(first!.affected).toContain(path.normalize(path.join(directory, "src/a.ts")));
		expect(first!.affected).toContain(path.normalize(path.join(directory, "app/b.ts")));
	});

	it("should keep builder state per referenced project", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = createFixture(SOLUTION_FIXTURE, onTestFinished);
		computeAffectedFiles(runFor(directory), "only");

		// One per file-owning project (lib + app); the file-less entry
		// tsconfig contributes no state of its own.
		expect(builderStateFiles(directory, TYPE_AWARE_BUILD_INFO)).toHaveLength(2);
	});

	it("should not report first-run when only some projects are new", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = createFixture(SOLUTION_FIXTURE, onTestFinished);
		// Warm every project, then drop one project's state so it looks newly
		// added while its siblings stay warm — the shape of a solution that
		// gains a reference.
		computeAffectedFiles(runFor(directory), "only");
		const stateFiles = builderStateFiles(directory, TYPE_AWARE_BUILD_INFO);

		expect(stateFiles.length).toBeGreaterThan(1);

		const [firstState = ""] = stateFiles;
		fs.rmSync(firstState);

		const result = computeAffectedFiles(runFor(directory), "only");

		// The run is first-run only when NO project had prior state.
		// Reporting it here (as an OR-fold across projects would) would make
		// the caller discard the warm projects' drained affected sets while
		// their builder state had already advanced — the stale-cache defect.
		expect(result!.firstRun).toBe(false);
	});
});

describe(applyTypeAwareInvalidation, () => {
	it("should not invalidate importers on an implementation-only edit", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(5);

		const directory = createFixture(
			{
				"src/a.ts": "export function a(): number { return 1; }\n",
				"src/b.ts":
					"import { a } from './a';\nexport function b(): number { return a() + 1; }\n",
				"src/c.ts":
					"import { b } from './b';\nexport function c(): number { return b() + 1; }\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const cacheFile = path.join(directory, ".eslintcache");
		const fileA = path.join(directory, "src/a.ts");
		const fileB = path.join(directory, "src/b.ts");
		const fileC = path.join(directory, "src/c.ts");
		computeAffectedFiles(runFor(directory), undefined);
		seedCache(cacheFile, [fileA, fileB, fileC]);
		fs.writeFileSync(fileA, "export function a(): number { return 42; }\n");
		touch(fileA);

		const dirty = new Set([normalizePath(fileA)]);
		const outcome = invalidate(directory, [fileA, fileB, fileC], dirty);

		expect(outcome.busted).toBe(false);
		expect(outcome.firstRun).toBe(false);
		expect(outcome.invalidated).toStrictEqual([]);
		expect(cacheHasEntry(cacheFile, fileB)).toBe(true);
		expect(cacheHasEntry(cacheFile, fileC)).toBe(true);
	});

	it("should invalidate transitive importers on an exported-type change", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(5);

		const directory = createFixture(
			{
				// Inferred return types so a's shape change propagates into c.
				"src/a.ts": "export function a() { return 1; }\n",
				"src/b.ts": "import { a } from './a';\nexport function b() { return a(); }\n",
				"src/c.ts": "import { b } from './b';\nexport function c() { return b(); }\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const cacheFile = path.join(directory, ".eslintcache");
		const fileA = path.join(directory, "src/a.ts");
		const fileB = path.join(directory, "src/b.ts");
		const fileC = path.join(directory, "src/c.ts");
		computeAffectedFiles(runFor(directory), undefined);
		seedCache(cacheFile, [fileA, fileB, fileC]);
		fs.writeFileSync(fileA, "export function a() { return 'now a string'; }\n");
		touch(fileA);

		const dirty = new Set([normalizePath(fileA)]);
		const outcome = invalidate(directory, [fileA, fileB, fileC], dirty);

		expect(outcome.busted).toBe(false);
		expect(outcome.invalidated).toContain(normalizePath(fileB));
		expect(outcome.invalidated).toContain(normalizePath(fileC));
		expect(cacheHasEntry(cacheFile, fileB)).toBe(false);
		expect(cacheHasEntry(cacheFile, fileC)).toBe(false);
	});

	it("should invalidate an importer in another referenced project", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = createFixture(SOLUTION_FIXTURE, onTestFinished);
		const cacheFile = path.join(directory, ".eslintcache");
		const fileA = path.join(directory, "src/a.ts");
		const fileB = path.join(directory, "app/b.ts");
		computeAffectedFiles(runFor(directory), undefined);
		seedCache(cacheFile, [fileA, fileB]);
		fs.writeFileSync(fileA, "export function a() { return 'now a string'; }\n");
		touch(fileA);

		const dirty = new Set([normalizePath(fileA)]);
		const outcome = invalidate(directory, [fileA, fileB], dirty);

		expect(outcome.busted).toBe(false);
		expect(outcome.invalidated).toContain(normalizePath(fileB));
		expect(cacheHasEntry(cacheFile, fileB)).toBe(false);
	});

	it("should invalidate everything on a global-augmentation edit", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(5);

		const directory = createFixture(
			{
				"src/a.ts": "export function a(): number { return 1; }\n",
				"src/b.ts":
					"import { a } from './a';\nexport function b(): number { return a() + 1; }\n",
				"src/globals.ts":
					"declare global { interface Window { foo: number; } }\nexport {};\n",
				"tsconfig.json": DOM_TSCONFIG,
			},
			onTestFinished,
		);

		const cacheFile = path.join(directory, ".eslintcache");
		const fileA = path.join(directory, "src/a.ts");
		const fileB = path.join(directory, "src/b.ts");
		const fileGlobals = path.join(directory, "src/globals.ts");
		computeAffectedFiles(runFor(directory), undefined);
		seedCache(cacheFile, [fileA, fileB, fileGlobals]);
		fs.writeFileSync(
			fileGlobals,
			"declare global { interface Window { foo: number; bar: string; } }\nexport {};\n",
		);
		touch(fileGlobals);

		const outcome = invalidate(
			directory,
			[fileA, fileB, fileGlobals],
			new Set([normalizePath(fileGlobals)]),
		);

		expect(outcome.busted).toBe(false);
		expect(outcome.invalidated).toContain(normalizePath(fileA));
		expect(outcome.invalidated).toContain(normalizePath(fileB));
		expect(cacheHasEntry(cacheFile, fileA)).toBe(false);
		expect(cacheHasEntry(cacheFile, fileB)).toBe(false);
	});

	it("should invalidate the importers of a re-export whose declaration did not change", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = createFixture(
			{
				"src/a.ts": "export function a() { return 1; }\n",
				"src/b.ts": "export { a } from './a';\n",
				"src/c.ts": "import { a } from './b';\nexport function c() { return a(); }\n",
				"src/d.ts": "import { c } from './c';\nexport const d = c();\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const files = ["a", "b", "c", "d"].map((name) => path.join(directory, `src/${name}.ts`));
		const [fileA = "", , fileC = "", fileD = ""] = files;
		computeAffectedFiles(runFor(directory), undefined);
		seedCache(path.join(directory, ".eslintcache"), files);
		fs.writeFileSync(fileA, "export function a() { return 'now a string'; }\n");
		touch(fileA);

		// The declaration of b.ts is the same text before and after, so the
		// builder stops there. c.ts and d.ts still see a new type.
		const outcome = invalidate(directory, files, new Set([normalizePath(fileA)]));

		expect(outcome.busted).toBe(false);
		expect(outcome.invalidated).toContain(normalizePath(fileC));
		expect(outcome.invalidated).toContain(normalizePath(fileD));
	});

	it("should invalidate the importers of an exported-type change under isolatedModules", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = createFixture(
			{
				"src/a.ts": "export function a() { return 1; }\n",
				"src/b.ts": "import { a } from './a';\nexport function b() { return a(); }\n",
				"src/c.ts": "import { b } from './b';\nexport function c() { return b(); }\n",
				"tsconfig.json": JSON.stringify({
					compilerOptions: {
						isolatedModules: true,
						lib: ["es2020"],
						module: "commonjs",
						strict: true,
						target: "es2020",
					},
					include: ["src"],
				}),
			},
			onTestFinished,
		);

		const files = ["a", "b", "c"].map((name) => path.join(directory, `src/${name}.ts`));
		const [fileA = "", fileB = "", fileC = ""] = files;
		computeAffectedFiles(runFor(directory), undefined);
		seedCache(path.join(directory, ".eslintcache"), files);
		fs.writeFileSync(fileA, "export function a() { return 'now a string'; }\n");
		touch(fileA);

		const outcome = invalidate(directory, files, new Set([normalizePath(fileA)]));

		expect(outcome.invalidated).toContain(normalizePath(fileB));
		expect(outcome.invalidated).toContain(normalizePath(fileC));
	});

	it("should invalidate the module a changed augmentation targets, and its importers", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = createFixture(
			{
				"src/a.ts":
					"export interface Box { x: number }\nexport const box: Box = { x: 1 };\n",
				"src/augment.ts":
					"export {};\ndeclare module './a' { interface Box { y?: number } }\n",
				"src/user.ts": "import { box } from './a';\nexport const value = box.y;\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const files = ["a", "augment", "user"].map((name) => {
			return path.join(directory, `src/${name}.ts`);
		});
		const [fileA = "", fileAugment = "", fileUser = ""] = files;
		computeAffectedFiles(runFor(directory), undefined);
		seedCache(path.join(directory, ".eslintcache"), files);
		fs.writeFileSync(
			fileAugment,
			"export {};\ndeclare module './a' { interface Box { y?: string } }\n",
		);
		touch(fileAugment);

		// a.ts does not import the augmentation, so no importer walk from it
		// finds a.ts.
		const outcome = invalidate(directory, files, new Set([normalizePath(fileAugment)]));

		expect(outcome.busted).toBe(false);
		expect(outcome.invalidated).toContain(normalizePath(fileA));
		expect(outcome.invalidated).toContain(normalizePath(fileUser));
	});

	it("should drop the entry of an affected file outside a narrow run's targets", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = createFixture(
			{
				"src/a.ts": "export function a() { return 1; }\n",
				"src/b.ts": "import { a } from './a';\nexport function b() { return a(); }\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const cacheFile = path.join(directory, ".eslintcache");
		const fileA = path.join(directory, "src/a.ts");
		const fileB = path.join(directory, "src/b.ts");
		computeAffectedFiles(runFor(directory), undefined);
		seedCache(cacheFile, [fileA, fileB]);
		fs.writeFileSync(fileA, "export function a() { return 'now a string'; }\n");
		touch(fileA);

		// The run lints only a.ts, but the builder state moves for the whole
		// project: no later run reports b.ts again.
		const outcome = invalidate(directory, [fileA], new Set([normalizePath(fileA)]));

		expect(outcome.busted).toBe(false);
		expect(outcome.invalidated).not.toContain(normalizePath(fileB));
		expect(cacheHasEntry(cacheFile, fileB)).toBe(false);
	});

	it("should refresh the builder state after a deleted file that nothing imported", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = createFixture(
			{
				"src/a.ts": "export function a(): number { return 1; }\n",
				"src/unused.ts": "export const unused = 1;\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		computeAffectedFiles(runFor(directory), "only");
		fs.rmSync(path.join(directory, "src/unused.ts"));

		const result = computeAffectedFiles(runFor(directory), "only");
		const [state = ""] = builderStateContents(directory);

		expect(result!.affected.size).toBe(0);
		// Without the refresh the state keeps naming the deleted file, and every
		// later run builds the program again.
		expect(state).not.toContain("unused.ts");

		computeAffectedFiles(runFor(directory), "only");

		expect(builderStateContents(directory)).toStrictEqual([state]);
	});

	it("should delete the whole cache file when the affected set exceeds the threshold", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = createFixture(
			{
				"src/a.ts": "export function a() { return 1; }\n",
				"src/b.ts": "import { a } from './a';\nexport function b() { return a(); }\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const cacheFile = path.join(directory, ".eslintcache");
		const fileA = path.join(directory, "src/a.ts");
		const fileB = path.join(directory, "src/b.ts");
		computeAffectedFiles(runFor(directory), undefined);
		seedCache(cacheFile, [fileA, fileB]);
		fs.writeFileSync(fileA, "export function a() { return 'string now'; }\n");
		touch(fileA);

		// Threshold 0: any affected file trips the escape valve.
		const dirty = new Set([normalizePath(fileA)]);
		const outcome = invalidate(directory, [fileA, fileB], dirty, {
			LINT_AFFECTED_BUST_THRESHOLD: "0",
		});

		expect(outcome.busted).toBe(true);
		expect(outcome.invalidated).toStrictEqual([]);
		expect(fs.existsSync(cacheFile)).toBe(false);
	});

	it("should delete a cache that outlived the builder state on the first run", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(5);

		const directory = createFixture(
			{
				"src/a.ts": "export function a(): number { return 1; }\n",
				"src/b.ts":
					"import { a } from './a';\nexport function b(): number { return a() + 1; }\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const cacheFile = path.join(directory, ".eslintcache");
		const fileA = path.join(directory, "src/a.ts");
		const fileB = path.join(directory, "src/b.ts");
		seedCache(cacheFile, [fileA, fileB]);

		const outcome = invalidate(directory, [fileA, fileB], new Set());

		expect(outcome.firstRun).toBe(true);
		expect(outcome.busted).toBe(true);
		expect(outcome.invalidated).toStrictEqual([]);
		expect(builderStateFiles(directory, FULL_BUILD_INFO)).toHaveLength(1);
		expect(fs.existsSync(cacheFile)).toBe(false);
	});

	it("should persist state without a bust on a first run with no cache", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(4);

		const directory = createFixture(
			{
				"src/a.ts": "export function a(): number { return 1; }\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const fileA = path.join(directory, "src/a.ts");

		const outcome = invalidate(directory, [fileA], new Set());

		expect(outcome.firstRun).toBe(true);
		expect(outcome.busted).toBe(false);
		expect(outcome.invalidated).toStrictEqual([]);
		expect(builderStateFiles(directory, FULL_BUILD_INFO)).toHaveLength(1);
	});

	it("should keep the cache once builder state exists", ({ expect, onTestFinished }) => {
		expect.assertions(3);

		const directory = createFixture(
			{
				"src/a.ts": "export function a(): number { return 1; }\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const cacheFile = path.join(directory, ".eslintcache");
		const fileA = path.join(directory, "src/a.ts");
		invalidate(directory, [fileA], new Set());
		seedCache(cacheFile, [fileA]);

		const outcome = invalidate(directory, [fileA], new Set());

		expect(outcome.firstRun).toBe(false);
		expect(outcome.busted).toBe(false);
		expect(cacheHasEntry(cacheFile, fileA)).toBe(true);
	});

	it("should skip when there is no tsconfig", ({ expect, onTestFinished }) => {
		expect.assertions(3);

		const directory = createFixture({ "src/a.ts": "export const a = 1;\n" }, onTestFinished);
		const cacheFile = path.join(directory, ".eslintcache");
		const fileA = path.join(directory, "src/a.ts");
		seedCache(cacheFile, [fileA]);

		const outcome = invalidate(directory, [fileA], new Set());

		expect(outcome.skipped).toBe(true);
		expect(outcome.invalidated).toStrictEqual([]);
		expect(cacheHasEntry(cacheFile, fileA)).toBe(true);
	});
});

describe("dirtyCache.removeEntries", () => {
	it("should remove only the named entries and keep the rest", ({ expect, onTestFinished }) => {
		expect.assertions(4);

		const directory = createFixture(
			{
				"src/a.ts": "export const a = 1;\n",
				"src/b.ts": "export const b = 2;\n",
				"src/c.ts": "export const c = 3;\n",
			},
			onTestFinished,
		);

		const cacheFile = path.join(directory, ".eslintcache");
		const fileA = path.join(directory, "src/a.ts");
		const fileB = path.join(directory, "src/b.ts");
		const fileC = path.join(directory, "src/c.ts");
		seedCache(cacheFile, [fileA, fileB, fileC]);

		// Forward-slash path proves separator-insensitive matching.
		const removed = openCache(cacheFile, false)!.removeEntries([
			fileB.split(path.sep).join("/"),
		]);

		expect(removed).toBe(1);
		expect(cacheHasEntry(cacheFile, fileA)).toBe(true);
		expect(cacheHasEntry(cacheFile, fileB)).toBe(false);
		expect(cacheHasEntry(cacheFile, fileC)).toBe(true);
	});
});

const JSON_TSCONFIG = JSON.stringify({
	compilerOptions: {
		esModuleInterop: true,
		lib: ["es2020"],
		module: "commonjs",
		resolveJsonModule: true,
		strict: true,
		target: "es2020",
	},
	include: ["src"],
});

describe("typed-pass skip", () => {
	it("should skip the typed pass in default mode when nothing type-relevant changed", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = createFixture(
			{
				"src/a.ts": "export function a(): number { return 1; }\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const cacheFile = path.join(directory, TYPE_AWARE_CACHE);
		const fileA = path.join(directory, "src/a.ts");
		// Establish builder state and seed the cache so a.ts is neither
		// mtime-dirty nor builder-affected on the next run.
		computeAffectedFiles(runFor(directory), "only");
		seedCache(cacheFile, [fileA]);

		const { commands, notice } = composeInFixture(directory);

		const labels = commands.map((command) => command.label);

		expect(labels).toContain("fast");
		expect(labels).not.toContain("typed");
		expect(notice).toMatch(/skipping the type-aware/);
	});

	it("should skip the typed pass when the only uncached files are ESLint-ignored", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = createFixture(
			{
				// A `.mjs` config so ESLint loads it without a TypeScript loader
				// in the fixture's bare node_modules.
				"eslint.config.mjs":
					'export default [{ files: ["**/*.{ts,mjs}"], rules: {} }, ' +
					'{ ignores: ["src/ignored.ts"] }];\n',
				"src/a.ts": "export function a(): number { return 1; }\n",
				"src/ignored.ts": "export function ignored(): number { return 2; }\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const cacheFile = path.join(directory, TYPE_AWARE_CACHE);
		// Seed every file ESLint actually lints. `src/ignored.ts` is a
		// target of the git listing but ESLint never lints it, so it
		// has no cache entry and reads as dirty on every run — the
		// phantom-dirty file that used to make the skip unreachable.
		computeAffectedFiles(runFor(directory), "only");
		seedCache(cacheFile, [
			path.join(directory, "src/a.ts"),
			path.join(directory, "eslint.config.mjs"),
		]);

		const { commands, notice } = composeInFixture(directory);

		expect(commands.map((command) => command.label)).not.toContain("typed");
		expect(notice).toMatch(/skipping the type-aware/);
	});

	it("should replay the typed cache's messages when it skips the typed pass", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = createFixture(
			{
				"src/a.ts": "export function a(): number { return 1; }\n",
				"src/b.ts": "export function b(): number { return 2; }\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const fileA = path.join(directory, "src/a.ts");
		const fileB = path.join(directory, "src/b.ts");
		computeAffectedFiles(runFor(directory), "only");
		seedResults(path.join(directory, TYPE_AWARE_CACHE), [fileA, fileB], [fileA]);

		const runPlan = plan(parseArguments([], {}), runContext(directory, { mutate: true }));
		const typed = allPasses(runPlan).find((pass) => pass.descriptor.label === "typed");

		expect(typed!.shouldRun).toBe(false);
		expect(typed!.replay!.map((result) => normalizePath(result.filePath))).toStrictEqual([
			normalizePath(fileA),
		]);
		expect(typed!.replay![0]!.errorCount).toBe(1);
	});

	it("should skip the fast pass too when no file it lints changed", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = createFixture(
			{
				"src/a.ts": "export function a(): number { return 1; }\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const fileA = path.join(directory, "src/a.ts");
		computeAffectedFiles(runFor(directory), "only");
		seedCache(path.join(directory, TYPE_AWARE_CACHE), [fileA]);
		seedCache(path.join(directory, FAST_CACHE), [fileA, path.join(directory, "tsconfig.json")]);

		const { commands, notice } = composeInFixture(directory, ["--eslint"]);

		expect(commands).toStrictEqual([]);
		expect(notice).toMatch(/skipping the fast ESLint pass/);
	});

	it.for<[string, Array<string>, Record<string, string>]>([
		["a --rule override", ["--eslint-args", "--no-inline-config"], {}],
		["a suppressions file", [], { "eslint-suppressions.json": "{}\n" }],
		["a target that matches no file", ["src/*.ts"], {}],
	])(
		"should never skip the typed pass with %s",
		([, argv, extraFiles], { expect, onTestFinished }) => {
			expect.assertions(1);

			const directory = createFixture(
				{
					"src/a.ts": "export function a(): number { return 1; }\n",
					"tsconfig.json": TSCONFIG,
					...extraFiles,
				},
				onTestFinished,
			);

			computeAffectedFiles(runFor(directory), "only");
			seedCache(path.join(directory, TYPE_AWARE_CACHE), [path.join(directory, "src/a.ts")]);

			// The cached results cannot stand in for the ESLint run: ESLint
			// applies these after its cache, or the listing cannot see every
			// target.
			const { commands } = composeInFixture(directory, argv);

			expect(commands.map((command) => command.label)).toContain("typed");
		},
	);

	it("should never skip the typed pass when a target resolves outside cwd", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = createFixture(
			{
				"src/a.ts": "export function a(): number { return 1; }\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const cacheFile = path.join(directory, TYPE_AWARE_CACHE);
		const fileA = path.join(directory, "src/a.ts");
		computeAffectedFiles(runFor(directory), "only");
		seedCache(cacheFile, [fileA]);

		// "src" is in-cwd and clean, but "../elsewhere" escapes cwd, so
		// the dirty count is unknowable: the typed pass must not
		// auto-skip and a notice is emitted.
		const { commands, notice } = composeInFixture(directory, ["src", "../elsewhere"]);

		expect(commands.map((command) => command.label)).toContain("typed");
		expect(notice).toMatch(/resolves outside the working directory/);
	});

	it("should skip the typed pass under --type-aware=only too", ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const directory = createFixture(
			{
				"src/a.ts": "export function a(): number { return 1; }\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const cacheFile = path.join(directory, TYPE_AWARE_CACHE);
		const fileA = path.join(directory, "src/a.ts");
		computeAffectedFiles(runFor(directory), "only");
		seedCache(cacheFile, [fileA]);

		const { commands, notice } = composeInFixture(directory, ["--type-aware=only"]);

		expect(commands.map((command) => command.label)).not.toContain("typed");
		expect(notice).toMatch(/skipping the type-aware/);
	});
});

describe("plan mutation", () => {
	it("should perform no I/O mutation in read-only (print) mode", ({ expect, onTestFinished }) => {
		expect.assertions(4);

		const directory = createFixture(
			{
				"src/a.ts": "export function a(): number { return 1; }\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const cacheFile = path.join(directory, TYPE_AWARE_CACHE);
		const fileA = path.join(directory, "src/a.ts");
		seedCache(cacheFile, [fileA]);

		const runPlan = plan(parseArguments([], {}), runContext(directory));

		expect(allPasses(runPlan).map((pass) => pass.descriptor.label)).toStrictEqual([
			"fast",
			"typed",
		]);
		// Read-only planning never runs the builder or deletes caches.
		expect(builderStateFiles(directory, TYPE_AWARE_BUILD_INFO)).toHaveLength(0);
		expect(fs.existsSync(cacheFile)).toBe(true);

		// The mutating plan, by contrast, runs the builder — once its deferred
		// stage is resolved, which is where a staged run moved it to.
		allPasses(plan(parseArguments([], {}), runContext(directory, { mutate: true })));

		expect(builderStateFiles(directory, TYPE_AWARE_BUILD_INFO)).toHaveLength(1);
	});

	it("should mark the typed pass skipped in the plan when nothing type-relevant changed", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = createFixture(
			{
				"src/a.ts": "export function a(): number { return 1; }\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const cacheFile = path.join(directory, TYPE_AWARE_CACHE);
		const fileA = path.join(directory, "src/a.ts");
		computeAffectedFiles(runFor(directory), "only");
		seedCache(cacheFile, [fileA]);

		const runPlan = plan(parseArguments([], {}), runContext(directory, { mutate: true }));
		const typed = allPasses(runPlan).find((pass) => pass.descriptor.label === "typed");

		expect(typed!.shouldRun).toBe(false);
		expect(typed!.skipReason).toMatch(/skipping the type-aware/);
	});

	it("should lose the typed cache together with the builder state", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = createFixture(
			{
				"src/a.ts": "export function a(): number { return 1; }\n",
				"src/b.ts": "import { a } from './a';\nexport const b = a() + 1;\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const cacheFile = path.join(directory, TYPE_AWARE_CACHE);
		const fileA = path.join(directory, "src/a.ts");
		const fileB = path.join(directory, "src/b.ts");
		computeAffectedFiles(runFor(directory), "only");
		seedCache(cacheFile, [fileA, fileB]);

		// Lose the builder state, as a fresh `node_modules` install does. The
		// hybrid status lives there too, so seed it again.
		fs.rmSync(stateDirectory(directory), { force: true, recursive: true });
		writeHybridStatus(directory, true);

		// Change the type `b.ts` imports. The builder has no state, so it
		// reports a first run and names no affected files: only a cache lost
		// with that state keeps `b.ts` from a stale cached result.
		fs.writeFileSync(fileA, "export function a(): string { return 'one'; }\n");

		expect(fs.existsSync(cacheFile)).toBe(false);

		const runPlan = plan(parseArguments([], {}), runContext(directory, { mutate: true }));
		const typed = allPasses(runPlan).find((pass) => pass.descriptor.label === "typed");

		expect(typed!.shouldRun).toBe(true);
		expect(cacheHasEntry(cacheFile, fileB)).toBe(false);
	});

	it("should drop the typed cache when only the builder state is lost", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = createFixture(
			{
				"src/a.ts": "export function a(): number { return 1; }\n",
				"src/b.ts": "import { a } from './a';\nexport const b = a() + 1;\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const cacheFile = path.join(directory, TYPE_AWARE_CACHE);
		const fileA = path.join(directory, "src/a.ts");
		const fileB = path.join(directory, "src/b.ts");
		computeAffectedFiles(runFor(directory), "only");
		seedCache(cacheFile, [fileA, fileB]);

		// Delete only the `.tsbuildinfo` files: the typed cache next to them
		// survives, and the builder reports a first run.
		for (const file of builderStateFiles(directory, TYPE_AWARE_BUILD_INFO)) {
			fs.rmSync(file);
		}

		fs.writeFileSync(fileA, "export function a(): string { return 'one'; }\n");

		expect(cacheHasEntry(cacheFile, fileB)).toBe(true);

		const runPlan = plan(parseArguments([], {}), runContext(directory, { mutate: true }));
		const typed = allPasses(runPlan).find((pass) => pass.descriptor.label === "typed");

		expect(typed!.shouldRun).toBe(true);
		expect(cacheHasEntry(cacheFile, fileB)).toBe(false);
	});
});

describe("per-variant cache isolation", () => {
	/**
	 * Seed a warm type-aware cache for one variant: establish its builder
	 * state so nothing is affected, then record `src/a.ts` as already linted.
	 *
	 * @param directory - The fixture root.
	 * @param environment - The environment identifying the variant.
	 * @returns The absolute path to the variant's seeded cache file.
	 */
	function seedVariant(directory: string, environment: NodeJS.ProcessEnv): string {
		const key = resolveCacheKey(environment);
		const cacheFile = path.join(directory, cacheFileFor(CACHE_FILE_TYPE_AWARE, key));
		computeAffectedFiles(runFor(directory, environment), "only");
		seedCache(cacheFile, [path.join(directory, "src/a.ts")]);
		return cacheFile;
	}

	it("should keep both caches warm when agent and non-agent runs alternate", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = createFixture(VARIANT_FIXTURE, onTestFinished);
		const humanCache = seedVariant(directory, {});
		const agentCache = seedVariant(directory, AGENT_ENVIRONMENT);

		plan(
			parseArguments([], {}),
			runContext(directory, { environment: AGENT_ENVIRONMENT, mutate: true }),
		);
		plan(parseArguments([], {}), runContext(directory, { mutate: true }));
		plan(
			parseArguments([], {}),
			runContext(directory, { environment: AGENT_ENVIRONMENT, mutate: true }),
		);

		// Before the split, each run rewrote the single cache with its own
		// resolved config, so the other variant re-linted everything.
		expect(fs.existsSync(humanCache)).toBe(true);
		expect(fs.existsSync(agentCache)).toBe(true);
	});

	it("should bust only the stale variant when the config changes", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = createFixture(VARIANT_FIXTURE, onTestFinished);
		const humanCache = seedVariant(directory, {});
		const agentCache = seedVariant(directory, AGENT_ENVIRONMENT);

		// The config now post-dates the agent cache but not the human one.
		const configSeconds = Date.now() / 1000 + 60;
		fs.utimesSync(path.join(directory, "eslint.config.ts"), configSeconds, configSeconds);
		fs.utimesSync(humanCache, configSeconds + 60, configSeconds + 60);

		plan(parseArguments([], {}), runContext(directory, { mutate: true }));

		expect(fs.existsSync(agentCache)).toBe(false);
		expect(fs.existsSync(humanCache)).toBe(true);
	});

	it("should never delete a stale cache in read-only (print) mode", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = createFixture(VARIANT_FIXTURE, onTestFinished);
		const agentCache = seedVariant(directory, AGENT_ENVIRONMENT);
		const configSeconds = Date.now() / 1000 + 60;
		fs.utimesSync(path.join(directory, "eslint.config.ts"), configSeconds, configSeconds);

		plan(parseArguments([], {}), runContext(directory));

		expect(fs.existsSync(agentCache)).toBe(true);
	});

	it("should key the builder state per variant", ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const directory = createFixture(VARIANT_FIXTURE, onTestFinished);
		computeAffectedFiles(runFor(directory), "only");
		computeAffectedFiles(runFor(directory, AGENT_ENVIRONMENT), "only");

		expect(builderStateFiles(directory, TYPE_AWARE_BUILD_INFO)).toHaveLength(1);
		expect(builderStateFiles(directory, `tsbuildinfo-typeaware-${AGENT_KEY}`)).toHaveLength(1);
	});
});

describe("resolveJsonModule invalidation", () => {
	it("should invalidate a .ts importer when an imported .json changes shape", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = createFixture(
			{
				"src/b.ts":
					"import data from './data.json';\nexport function b() { return data.value; }\n",
				"src/data.json": '{ "value": 1 }\n',
				"tsconfig.json": JSON_TSCONFIG,
			},
			onTestFinished,
		);

		const cacheFile = path.join(directory, ".eslintcache");
		const fileB = path.join(directory, "src/b.ts");
		const fileData = path.join(directory, "src/data.json");
		computeAffectedFiles(runFor(directory), undefined);
		seedCache(cacheFile, [fileB]);
		fs.writeFileSync(fileData, '{ "value": "now a string" }\n');
		touch(fileData);

		const outcome = invalidate(
			directory,
			[fileData, fileB],
			new Set([normalizePath(fileData)]),
		);

		expect(outcome.invalidated).toContain(normalizePath(fileB));
		expect(cacheHasEntry(cacheFile, fileB)).toBe(false);
	});
});

/** A config whose resolved shape depends on a local module it imports. */
const CONFIG_IMPORT_FIXTURE = {
	"eslint-rules.ts": "export const rules = { rules: {} };\n",
	// The config must actually match the fixture's files: ESLint reports a file
	// no config matches as ignored, and the runner drops ignored files from its
	// dirty count.
	"eslint.config.ts":
		"import './eslint-rules';\nexport default [{ files: ['**/*.ts'], rules: {} }];\n",
	"src/a.ts": "export function a(): number { return 1; }\n",
	"tsconfig.json": TSCONFIG,
};

function configBustFiles(directory: string): Array<string> {
	return [path.join(directory, "eslint.config.ts")];
}

/**
 * The config hash a fixture's entry point currently hashes to.
 *
 * @param directory - The fixture project root.
 * @returns The hash, or undefined when it could not be computed.
 */
function configHashFor(directory: string): string | undefined {
	return computeConfigHash(directory, configBustFiles(directory));
}

/**
 * Apply the config-drift bust to a run, hashing the fixture's config closure
 * the way the planner does.
 *
 * @param run - The run whose variant is busted.
 * @returns The bust outcome.
 */
function bustConfig(run: RunContext): BustOutcome {
	return applyHashBust(run, CONFIG_DRIFT, configHashFor(run.cwd));
}

function seedAllCaches(directory: string, key: string): void {
	for (const name of ALL_CACHE_FILES) {
		writeCacheFile(path.join(directory, cacheFileFor(name, key)));
	}
}

function cacheExists(directory: string, key: string, name: string): boolean {
	return fs.existsSync(path.join(directory, cacheFileFor(name, key)));
}

function everyCacheExists(directory: string, key: string): boolean {
	return ALL_CACHE_FILES.every((name) => cacheExists(directory, key, name));
}

function anyCacheExists(directory: string, key: string): boolean {
	return ALL_CACHE_FILES.some((name) => cacheExists(directory, key, name));
}

/**
 * The cleared-path list a config-drift bust of one variant must report: every
 * cache, in the order the bust deletes them. The planner sizes its passes
 * against these, so what the outcome names — not only what it deleted — is
 * behaviour.
 *
 * @param directory - The fixture project root.
 * @param key - The config-variant key whose caches were busted.
 * @returns The expected `BustOutcome.cleared` value.
 */
function allClearedPaths(directory: string, key: string): Array<string> {
	return ALL_CACHE_FILES.map((name) => path.join(directory, cacheFileFor(name, key)));
}

function editRules(directory: string): void {
	fs.writeFileSync(
		path.join(directory, "eslint-rules.ts"),
		"export const rules = { rules: { x: 1 } };\n",
	);
}

describe("applyConfigDriftBust", () => {
	it("should store the hash without busting on the first run", ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const directory = createFixture(CONFIG_IMPORT_FIXTURE, onTestFinished);
		seedAllCaches(directory, TEST_KEY);

		const outcome = bustConfig(runFor(directory));

		expect(outcome).toStrictEqual({ cleared: [], firstRun: true });
		expect(everyCacheExists(directory, TEST_KEY)).toBe(true);
	});

	it("should bust every cache when an imported config module changes", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = createFixture(CONFIG_IMPORT_FIXTURE, onTestFinished);
		bustConfig(runFor(directory));
		seedAllCaches(directory, TEST_KEY);
		editRules(directory);

		const outcome = bustConfig(runFor(directory));

		expect(outcome).toStrictEqual({
			cleared: allClearedPaths(directory, TEST_KEY),
			firstRun: false,
		});
		// Unlike the package.json bust, the fast (syntactic) cache is dropped
		// too: a rule-severity change alters a syntactic lint.
		expect(anyCacheExists(directory, TEST_KEY)).toBe(false);
	});

	it("should not bust when an imported module is only touched", ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const directory = createFixture(CONFIG_IMPORT_FIXTURE, onTestFinished);
		bustConfig(runFor(directory));
		seedAllCaches(directory, TEST_KEY);
		touch(path.join(directory, "eslint-rules.ts"));

		const outcome = bustConfig(runFor(directory));

		// Content-addressed, so an mtime bump with identical content is a
		// no-op.
		expect(outcome).toStrictEqual({ cleared: [], firstRun: false });
		expect(everyCacheExists(directory, TEST_KEY)).toBe(true);
	});

	it("should let each variant observe the same drift independently", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(4);

		const directory = createFixture(CONFIG_IMPORT_FIXTURE, onTestFinished);
		bustConfig(runFor(directory));
		bustConfig(runFor(directory, AGENT_ENVIRONMENT));
		seedAllCaches(directory, TEST_KEY);
		seedAllCaches(directory, AGENT_KEY);
		editRules(directory);

		expect(bustConfig(runFor(directory))).toStrictEqual({
			cleared: allClearedPaths(directory, TEST_KEY),
			firstRun: false,
		});
		// The no-agent run must not consume the drift on the agent's behalf.
		expect(everyCacheExists(directory, AGENT_KEY)).toBe(true);

		expect(bustConfig(runFor(directory, AGENT_ENVIRONMENT))).toStrictEqual({
			cleared: allClearedPaths(directory, AGENT_KEY),
			firstRun: false,
		});
		expect(anyCacheExists(directory, AGENT_KEY)).toBe(false);
	});

	it("should no-op when there is no config entry point", ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const directory = createFixture(CONFIG_IMPORT_FIXTURE, onTestFinished);
		seedAllCaches(directory, TEST_KEY);

		const outcome = applyHashBust(
			runFor(directory),
			CONFIG_DRIFT,
			computeConfigHash(directory, []),
		);

		expect(outcome).toStrictEqual({ cleared: [], firstRun: false });
		expect(everyCacheExists(directory, TEST_KEY)).toBe(true);
	});

	it("should no-op when typescript cannot be resolved", ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-cfg-"));
		onTestFinished(() => {
			fs.rmSync(directory, { force: true, recursive: true });
		});
		fs.writeFileSync(path.join(directory, "eslint.config.ts"), "export default [];\n");
		const roots = [path.join(directory, "eslint.config.ts")];

		expect(computeConfigHash(directory, roots)).toBeUndefined();
		expect(
			applyHashBust(runFor(directory), CONFIG_DRIFT, computeConfigHash(directory, roots)),
		).toStrictEqual({
			cleared: [],
			firstRun: false,
		});
	});
});

describe("computeConfigHash discovery", () => {
	it("should follow transitive imports and re-exports", ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const directory = createFixture(
			{
				"a.ts": "export * from './b';\n",
				"b.ts": "export const b = 1;\n",
				"eslint.config.ts": "import './a';\nexport default [];\n",
				"tsconfig.json": TSCONFIG,
			},
			onTestFinished,
		);

		const before = computeConfigHash(directory, configBustFiles(directory));
		fs.writeFileSync(path.join(directory, "b.ts"), "export const b = 2;\n");
		const after = computeConfigHash(directory, configBustFiles(directory));

		expect(before).toBeDefined();
		expect(after).not.toBe(before);
	});

	it("should resolve tsconfig path aliases", ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const directory = createFixture(
			{
				"config/rules.ts": "export const rules = {};\n",
				"eslint.config.ts": "import '@rules';\nexport default [];\n",
				"tsconfig.json": JSON.stringify({
					compilerOptions: {
						baseUrl: ".",
						lib: ["es2020"],
						module: "commonjs",
						paths: { "@rules": ["./config/rules"] },
						strict: true,
						target: "es2020",
					},
					include: ["src"],
				}),
			},
			onTestFinished,
		);

		const before = computeConfigHash(directory, configBustFiles(directory));
		fs.writeFileSync(
			path.join(directory, "config/rules.ts"),
			"export const rules = { x: 1 };\n",
		);
		const after = computeConfigHash(directory, configBustFiles(directory));

		expect(before).toBeDefined();
		expect(after).not.toBe(before);
	});

	it("should ignore files the config does not import", ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const directory = createFixture(
			{
				"eslint.config.ts": "import './rules';\nexport default [];\n",
				"rules.ts": "export const rules = {};\n",
				"tsconfig.json": TSCONFIG,
				"unrelated.ts": "export const x = 1;\n",
			},
			onTestFinished,
		);

		const before = computeConfigHash(directory, configBustFiles(directory));
		fs.writeFileSync(path.join(directory, "unrelated.ts"), "export const x = 2;\n");
		const after = computeConfigHash(directory, configBustFiles(directory));

		expect(before).toBeDefined();
		expect(after).toBe(before);
	});
});

describe(hasBuilderState, () => {
	it("should ignore a temp file left behind by an interrupted write", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		// Both the buildinfo emit and `writeState` stage through a sibling
		// `<name>.<pid>.tmp`, so a killed run leaves one under the same prefix
		// the scan matches. Counting it as state would re-enable the builder skip
		// with nothing on disk for the next run to invalidate against.
		const directory = createFixture(CONFIG_IMPORT_FIXTURE, onTestFinished);
		const stray = path.join(stateDirectory(directory), `${TYPE_AWARE_BUILD_INFO}-abc.4242.tmp`);
		fs.mkdirSync(path.dirname(stray), { recursive: true });
		fs.writeFileSync(stray, "");

		expect(hasBuilderState(runFor(directory), "only")).toBe(false);

		computeAffectedFiles(runFor(directory), "only");

		expect(hasBuilderState(runFor(directory), "only")).toBe(true);
	});
});

describe("config drift sizing", () => {
	function typedPass(runPlan: ReturnType<typeof plan>): PassPlan | undefined {
		return allPasses(runPlan).find((pass) => pass.descriptor.label === "typed");
	}

	it("should run no TypeScript builder when the drift bust cleared the caches", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = createFixture(CONFIG_IMPORT_FIXTURE, onTestFinished);
		const cacheFile = path.join(directory, TYPE_AWARE_CACHE);
		const fileA = path.join(directory, "src/a.ts");
		const args = parseArguments(["src"], {});
		computeAffectedFiles(runFor(directory), "only");
		seedCache(cacheFile, [fileA]);
		plan(args, runContext(directory, { mutate: true }));
		const before = builderStateContents(directory);

		expect(before).toHaveLength(1);

		// A type-relevant edit the builder would otherwise record, alongside the
		// config drift. Only the drift can reach the caches here: `eslint-rules`
		// is neither a lint target nor a cache-bust file.
		fs.writeFileSync(fileA, "export function a(): string { return 'now a string'; }\n");
		touch(fileA);
		editRules(directory);

		const drifted = plan(args, runContext(directory, { mutate: true }));

		expect(typedPass(drifted)!.shouldRun).toBe(true);
		// The bust already deleted this pass's cache, so every file is dirty and
		// the builder can only produce invalidation nothing will read.
		expect(builderStateContents(directory)).toStrictEqual(before);
	});

	it("should still seed absent builder state when the bust cleared the caches", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		// Store the config hash without ever running the builder, then give the
		// run caches to delete: the shape of a lint right after an install, which
		// discards `node_modules` (the builder state with it) but not the caches.
		const directory = createFixture(CONFIG_IMPORT_FIXTURE, onTestFinished);
		const args = parseArguments(["src"], {});
		bustConfig(runFor(directory));
		seedAllCaches(directory, TEST_KEY);
		editRules(directory);

		const drifted = plan(args, runContext(directory, { mutate: true }));

		expect(typedPass(drifted)!.shouldRun).toBe(true);
		// Skipping the builder here would leave the *next* run with no prior
		// state, so it would report a first run and discard its affected set —
		// and an importer of a file edited in between would keep a stale entry.
		expect(builderStateFiles(directory, TYPE_AWARE_BUILD_INFO)).toHaveLength(1);
	});

	it("should un-skip the typed pass when a module the config imports changed", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		// Lint only `src`; the imported `eslint-rules.ts` sits at the root, so it
		// is neither a lint target nor a cache-bust file. Editing it therefore
		// changes nothing the mtime dirty count can see — only the config-drift
		// bust can trigger the re-lint, isolating the fix.
		const directory = createFixture(CONFIG_IMPORT_FIXTURE, onTestFinished);
		const cacheFile = path.join(directory, TYPE_AWARE_CACHE);
		const fileA = path.join(directory, "src/a.ts");
		const args = parseArguments(["src"], {});
		computeAffectedFiles(runFor(directory), "only");
		seedCache(cacheFile, [fileA]);
		const warm = plan(args, runContext(directory, { mutate: true }));

		expect(typedPass(warm)!.shouldRun).toBe(false);

		// No bust file changes on disk, but the resolved config (and ESLint's
		// hashOfConfig) shifts, so the drift bust must delete the caches and
		// the typed pass must run at full size.
		editRules(directory);
		const drifted = plan(args, runContext(directory, { mutate: true }));

		expect(typedPass(drifted)!.shouldRun).toBe(true);
	});
});
