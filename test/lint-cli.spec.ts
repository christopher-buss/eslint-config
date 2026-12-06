// cspell:words typeaware lintable mtimes CLAUDECODE extensionless
import fileEntryCache from "file-entry-cache";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { satisfies } from "semver";
import type { TestContext } from "vitest";
import { describe, it, vi } from "vitest";

import { isRecord } from "../src/guards.ts";
import type { HybridStatus } from "../src/hybrid-status.ts";
import {
	HYBRID_STATUS_ENV,
	hybridStatusPath,
	readHybridStatus,
	writeHybridStatus,
	writeHybridStatusForCwd,
} from "../src/hybrid-status.ts";
import type { BustOutcome } from "../src/lint-cli/lib/cache/bust.ts";
import { applyHashBust, PACKAGE_RESOLUTION } from "../src/lint-cli/lib/cache/bust.ts";
import {
	ALL_CACHE_FILES,
	CACHE_FILE_DEFAULT,
	CACHE_FILE_FAST,
	CACHE_FILE_TYPE_AWARE,
	cacheFileFor,
} from "../src/lint-cli/lib/cache/constants.ts";
import {
	isCacheStale,
	maxMtimeMs,
	normalizePath,
	openCache,
	sweepStaleCaches,
} from "../src/lint-cli/lib/cache/entries.ts";
import { computePackageJsonHash } from "../src/lint-cli/lib/cache/package-hash.ts";
import { NO_ESLINT_ARGS } from "../src/lint-cli/lib/cli/eslint-args.ts";
import { parseArguments } from "../src/lint-cli/lib/cli/options.ts";
import { splitArgs } from "../src/lint-cli/lib/cli/split-args.ts";
import type {
	ChildCommand,
	ComposeContext,
	LintCliOptions,
} from "../src/lint-cli/lib/cli/types.ts";
import { CliError } from "../src/lint-cli/lib/cli/types.ts";
import type { RunContext } from "../src/lint-cli/lib/context.ts";
import { configChildEnvironment, resolveCacheKey } from "../src/lint-cli/lib/context.ts";
import { collectOutcomes, execute, executeStaged } from "../src/lint-cli/lib/exec/execute.ts";
import { formatCommandLine } from "../src/lint-cli/lib/exec/shell.ts";
import type { RepositoryFiles } from "../src/lint-cli/lib/files/collect.ts";
import { collectRepositoryFiles, oxlintTargets } from "../src/lint-cli/lib/files/collect.ts";
import { findWorkspaceRoot } from "../src/lint-cli/lib/files/workspace.ts";
import {
	HYBRID_UNKNOWN_WARNING,
	HYBRID_UNVERIFIED_NOTICE,
	NON_HYBRID_WARNING,
	resolveOxlintRun,
} from "../src/lint-cli/lib/hybrid/gate.ts";
import { parseHybridPrintConfig } from "../src/lint-cli/lib/hybrid/probe.ts";
import { composeEslintCommand, composeOxlintCommand } from "../src/lint-cli/lib/plan/command.ts";
import {
	computeWorkerCount,
	resolveFastFilesPerWorker,
	resolveOxlintThreads,
	resolveWorkerLimits,
	TYPED_MAX_WORKERS,
} from "../src/lint-cli/lib/plan/concurrency.ts";
import type { FixInputs } from "../src/lint-cli/lib/plan/fix.ts";
import { collectFixTargets, planFixChild } from "../src/lint-cli/lib/plan/fix.ts";
import { resolveHeapBudget } from "../src/lint-cli/lib/plan/heap.ts";
import type { PassDescriptor } from "../src/lint-cli/lib/plan/passes.ts";
import {
	FAST_PASS,
	FULL_PASS,
	maxWorkersFor,
	TYPED_PASS,
} from "../src/lint-cli/lib/plan/passes.ts";
import { plan } from "../src/lint-cli/lib/plan/plan.ts";
import type { PassPlan } from "../src/lint-cli/lib/plan/sizing.ts";
import { collectSkippedVerdicts } from "../src/lint-cli/lib/plan/verdicts.ts";
import type { EslintOutcome } from "../src/lint-cli/lib/report/protocol.ts";
import { runLint } from "../src/lint-cli/lib/run.ts";
import { stateDirectory } from "../src/lint-cli/lib/state.ts";
import { resolvePackageManifest } from "../src/resolve-package.ts";
import {
	composeInDirectory,
	runContext,
	TEST_MEMORY,
	writeCacheFile,
	writeFakeEslint,
} from "./lint-cli-helpers.ts";

function baseContext(overrides: Partial<ComposeContext> = {}): ComposeContext {
	return {
		agentsFormatterPath: "/dist/formatter-agents.mjs",
		cacheLocation: ".eslintcache",
		ci: false,
		concurrency: "off",
		dirtyCount: 0,
		eslintLabel: "eslint",
		fix: false,
		heap: undefined,
		paths: ["."],
		typeAwareEnv: undefined,
		...overrides,
	};
}

function options(overrides: Partial<LintCliOptions> = {}): LintCliOptions {
	return {
		agents: false,
		cache: true,
		concurrency: undefined,
		eslint: false,
		eslintArgs: NO_ESLINT_ARGS,
		filesFrom: undefined,
		fix: false,
		oxfmt: true,
		oxlint: false,
		oxlintArgs: [],
		oxlintTypeAware: true,
		paths: ["."],
		print: false,
		typeAware: undefined,
		...overrides,
	};
}

function temporaryDirectory(onTestFinished: TestContext["onTestFinished"]): string {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-"));

	onTestFinished(() => {
		fs.rmSync(directory, { force: true, recursive: true });
	});

	return directory;
}

/**
 * Lint a directory with the real ESLint, leaving the cache it writes behind.
 *
 * @param cwd - The directory to lint.
 * @param cacheFile - Where ESLint should write its cache.
 */
function lintWithCache(cwd: string, cacheFile: string): void {
	const manifest = createRequire(`${process.cwd()}/`).resolve("eslint/package.json");
	const bin = path.join(path.dirname(manifest), "bin", "eslint.js");

	try {
		execFileSync(process.execPath, [bin, "--cache", "--cache-location", cacheFile, "."], {
			cwd,
			stdio: "ignore",
		});
	} catch {
		// ESLint exits non-zero on the errors this fixture is built to produce.
	}
}

/**
 * The files-per-worker ratio the `computeWorkerCount` cases are written
 * against.
 */
const FILES_PER_WORKER = 350;

function workerCount(dirty: number, max: number): "off" | number {
	return computeWorkerCount({
		dirtyCount: dirty,
		filesPerWorker: FILES_PER_WORKER,
		maxWorkers: max,
	});
}

/**
 * The keyed cache file name a run under `environment` writes for a pass. Cache
 * files carry a config-variant key, so assertions derive the name rather than
 * hardcoding it.
 *
 * @param baseName - The pass's cache base name.
 * @param environment - The environment the run resolves its key from.
 * @returns The keyed cache file name.
 */
function keyedCacheFile(baseName: string, environment: NodeJS.ProcessEnv = {}): string {
	return cacheFileFor(baseName, resolveCacheKey(environment));
}

function seedFileCache(cacheFile: string, files: Array<string>): void {
	const cache = fileEntryCache.create(path.basename(cacheFile), path.dirname(cacheFile));
	for (const file of files) {
		cache.getFileDescriptor(file);
	}

	cache.reconcile();
}

function concurrencyArgument(commands: Array<ChildCommand>, label: string): string {
	const command = commands.find((entry) => entry.label === label);
	return command?.bin === "eslint" ? String(command.request.options.concurrency) : "";
}

describe(parseArguments, () => {
	it("should default paths to '.'", ({ expect }) => {
		expect.assertions(1);

		expect(parseArguments([], {}).paths).toStrictEqual(["."]);
	});

	it("should keep explicit paths", ({ expect }) => {
		expect.assertions(1);

		expect(parseArguments(["src", "test"], {}).paths).toStrictEqual(["src", "test"]);
	});

	it("should error when --eslint and --oxlint are combined", ({ expect }) => {
		expect.assertions(1);

		expect(() => parseArguments(["--eslint", "--oxlint"], {})).toThrow(CliError);
	});

	it("should error when --fix is combined with --type-aware", ({ expect }) => {
		expect.assertions(1);

		expect(() => parseArguments(["--fix", "--type-aware=only"], {})).toThrow(
			/Cannot combine --fix with --type-aware/,
		);
	});

	it("should error on unknown flags", ({ expect }) => {
		expect.assertions(1);

		expect(() => parseArguments(["--nope"], {})).toThrow(CliError);
	});

	it("should error on invalid --concurrency", ({ expect }) => {
		expect.assertions(1);

		expect(() => parseArguments(["--concurrency", "banana"], {})).toThrow(
			/Invalid --concurrency/,
		);
	});

	it("should accept numeric and off concurrency overrides", ({ expect }) => {
		expect.assertions(2);

		expect(parseArguments(["--concurrency", "6"], {}).concurrency).toBe(6);
		expect(parseArguments(["--concurrency", "off"], {}).concurrency).toBe("off");
	});

	it("should error when bare -- passthrough is used without a single tool", ({ expect }) => {
		expect.assertions(2);

		expect(() => parseArguments(["--", "--foo"], {})).toThrow(/single tool/);
		expect(() => parseArguments(["--eslint", "--oxlint", "--", "--foo"], {})).toThrow(CliError);
	});

	it("should forward -- passthrough to the selected tool", ({ expect }) => {
		expect.assertions(2);

		expect(parseArguments(["--oxlint", "--", "--deny", "all"], {}).oxlintArgs).toStrictEqual([
			"--deny",
			"all",
		]);
		expect(
			parseArguments(["--eslint", "--", "--max-warnings", "0"], {}).eslintArgs.maxWarnings,
		).toBe(0);
	});

	it("should split dash-prefixed per-tool extra args", ({ expect }) => {
		expect.assertions(2);

		const parsed = parseArguments(
			["--eslint-args", "--max-warnings 0", "--oxlint-args=--quiet"],
			{},
		);

		expect(parsed.eslintArgs.maxWarnings).toBe(0);
		expect(parsed.oxlintArgs).toStrictEqual(["--quiet"]);
	});

	it("should parse cache and type-aware toggles", ({ expect }) => {
		expect.assertions(3);

		const parsed = parseArguments(
			["--no-cache", "--no-oxlint-type-aware", "--type-aware=off"],
			{},
		);

		expect(parsed.cache).toBe(false);
		expect(parsed.oxlintTypeAware).toBe(false);
		expect(parsed.typeAware).toBe("off");
	});

	it("should default --agents to the detected agent session", ({ expect }) => {
		expect.assertions(2);

		expect(parseArguments([], {}).agents).toBe(false);
		expect(parseArguments([], { CLAUDECODE: "1" }).agents).toBe(true);
	});

	it("should let --agents and --no-agents override the detection", ({ expect }) => {
		expect.assertions(2);

		expect(parseArguments(["--agents"], {}).agents).toBe(true);
		expect(parseArguments(["--no-agents"], { CLAUDECODE: "1" }).agents).toBe(false);
	});
});

describe(computeWorkerCount, () => {
	it("should return off for zero or single-worker workloads", ({ expect }) => {
		expect.assertions(2);

		expect(workerCount(0, 8)).toBe("off");
		expect(workerCount(350, 8)).toBe("off");
	});

	it("should scale with the dirty count", ({ expect }) => {
		expect.assertions(2);

		expect(workerCount(400, 8)).toBe(2);
		expect(workerCount(1400, 8)).toBe(4);
	});

	it("should cap at maxWorkers", ({ expect }) => {
		expect.assertions(1);

		expect(workerCount(100_000, 3)).toBe(3);
	});

	it("should return off when the cap is below two", ({ expect }) => {
		expect.assertions(1);

		expect(workerCount(100_000, 1)).toBe("off");
	});
});

describe("per-pass worker caps", () => {
	it("should cap the program-building passes below the shared cap", ({ expect }) => {
		expect.assertions(4);

		const limits = resolveWorkerLimits({}, 64, false);

		expect(limits.maxWorkers).toBe(16);
		expect(maxWorkersFor(TYPED_PASS, limits)).toBe(TYPED_MAX_WORKERS);
		expect(maxWorkersFor(FULL_PASS, limits)).toBe(TYPED_MAX_WORKERS);
		expect(maxWorkersFor(FAST_PASS, limits)).toBe(16);
	});

	it("should leave the shared cap alone when it is already the tighter one", ({ expect }) => {
		expect.assertions(1);

		const limits = resolveWorkerLimits({}, 16, false);

		expect(maxWorkersFor(TYPED_PASS, limits)).toBe(4);
	});

	it("should never override an explicit LINT_MAX_WORKERS", ({ expect }) => {
		expect.assertions(2);

		const limits = resolveWorkerLimits({ LINT_MAX_WORKERS: "12" }, 64, false);

		expect(maxWorkersFor(TYPED_PASS, limits)).toBe(12);
		expect(maxWorkersFor(FAST_PASS, limits)).toBe(12);
	});
});

describe(resolveWorkerLimits, () => {
	it("should default to 300 files per worker and a quarter of the CPUs", ({ expect }) => {
		expect.assertions(1);

		expect(resolveWorkerLimits({}, 16, false)).toStrictEqual({
			explicitMaxWorkers: false,
			filesPerWorker: 300,
			maxWorkers: 4,
			typedMaxWorkers: 4,
		});
	});

	it("should honour env overrides", ({ expect }) => {
		expect.assertions(1);

		const limits = resolveWorkerLimits(
			{ FILES_PER_WORKER: "200", LINT_MAX_WORKERS: "6" },
			16,
			false,
		);

		expect(limits).toStrictEqual({
			explicitMaxWorkers: true,
			filesPerWorker: 200,
			maxWorkers: 6,
			typedMaxWorkers: 6,
		});
	});

	it("should ignore invalid env overrides", ({ expect }) => {
		expect.assertions(1);

		const limits = resolveWorkerLimits(
			{ FILES_PER_WORKER: "0", LINT_MAX_WORKERS: "x" },
			16,
			false,
		);

		expect(limits).toStrictEqual({
			explicitMaxWorkers: false,
			filesPerWorker: 300,
			maxWorkers: 4,
			typedMaxWorkers: 4,
		});
	});

	it("should use the full parallelism in CI", ({ expect }) => {
		expect.assertions(1);

		expect(resolveWorkerLimits({}, 4, true)).toStrictEqual({
			explicitMaxWorkers: false,
			filesPerWorker: 300,
			maxWorkers: 4,
			typedMaxWorkers: 4,
		});
	});

	it("should cap the program-building passes at five workers on a 32-thread machine", ({
		expect,
	}) => {
		expect.assertions(1);

		expect(resolveWorkerLimits({}, 32, false).typedMaxWorkers).toBe(5);
	});

	it("should still cap the program-building passes in CI", ({ expect }) => {
		expect.assertions(2);

		const limits = resolveWorkerLimits({}, 16, true);

		expect(limits.maxWorkers).toBe(16);
		expect(limits.typedMaxWorkers).toBe(TYPED_MAX_WORKERS);
	});

	it("should prefer an explicit LINT_MAX_WORKERS over the CI sizing", ({ expect }) => {
		expect.assertions(2);

		const limits = resolveWorkerLimits({ LINT_MAX_WORKERS: "2" }, 16, true);

		expect(limits.maxWorkers).toBe(2);
		expect(limits.typedMaxWorkers).toBe(2);
	});
});

describe("cache helpers", () => {
	it("should fold case only where the filesystem is case-insensitive", ({ expect }) => {
		expect.assertions(2);

		const upper = path.resolve("/repo/src/Foo.ts");
		const lower = path.resolve("/repo/src/foo.ts");

		expect(normalizePath(upper, "linux")).not.toBe(normalizePath(lower, "linux"));
		expect(normalizePath(upper, "win32")).toBe(normalizePath(lower, "win32"));
	});

	it("should detect a bust file newer than the cache", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const cacheFile = path.join(directory, ".eslintcache");
		const configFile = path.join(directory, "eslint.config.ts");
		fs.writeFileSync(cacheFile, "{}");
		fs.writeFileSync(configFile, "export default []");
		const future = Date.now() / 1000 + 60;
		fs.utimesSync(configFile, future, future);

		expect(isCacheStale(cacheFile, maxMtimeMs([configFile]))).toBe(true);
	});

	it("should return false when the cache is newer than every bust file", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const cacheFile = path.join(directory, ".eslintcache");
		const configFile = path.join(directory, "eslint.config.ts");
		fs.writeFileSync(configFile, "export default []");
		const past = Date.now() / 1000 - 60;
		fs.utimesSync(configFile, past, past);
		fs.writeFileSync(cacheFile, "{}");

		expect(isCacheStale(cacheFile, maxMtimeMs([configFile]))).toBe(false);
	});

	it("should return false when the cache file is missing", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);

		expect(isCacheStale(path.join(directory, "missing"), maxMtimeMs([]))).toBe(false);
	});

	it("should sweep every managed cache file when all are stale", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const caches = ALL_CACHE_FILES.map((name) => path.join(stateDirectory(directory), name));
		for (const cacheFile of caches) {
			writeCacheFile(cacheFile);
		}

		// A bust newer than every cache makes all of them stale.
		sweepStaleCaches(directory, Date.now() + 60_000);

		expect(caches.every((cacheFile) => !fs.existsSync(cacheFile))).toBe(true);
	});

	it("should sweep keyed cache variants, not just the base names", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const variants = ALL_CACHE_FILES.flatMap((name) => [
			cacheFileFor(name, "aaaa1111"),
			cacheFileFor(name, "bbbb2222"),
		]);
		for (const name of variants) {
			writeCacheFile(path.join(directory, name));
		}

		sweepStaleCaches(directory, Date.now() + 60_000);

		expect(variants.every((name) => !fs.existsSync(path.join(directory, name)))).toBe(true);
	});

	describe(sweepStaleCaches, () => {
		/**
		 * Write a cache file whose mtime sits a fixed offset from the bust
		 * file's, so staleness never depends on filesystem timestamp
		 * resolution.
		 *
		 * @param filePath - The cache file to write.
		 * @param mtimeSeconds - The mtime to stamp it with, in seconds.
		 */
		function writeCacheAt(filePath: string, mtimeSeconds: number): void {
			writeCacheFile(filePath);
			fs.utimesSync(filePath, mtimeSeconds, mtimeSeconds);
		}

		it("should delete only the individually stale variants", ({ expect, onTestFinished }) => {
			expect.assertions(3);

			const directory = temporaryDirectory(onTestFinished);
			const configFile = path.join(directory, "eslint.config.ts");
			const bustSeconds = Date.now() / 1000;
			fs.writeFileSync(configFile, "export default [];");
			fs.utimesSync(configFile, bustSeconds, bustSeconds);

			const stale = path.join(directory, cacheFileFor(CACHE_FILE_FAST, "aaaa1111"));
			const fresh = path.join(directory, cacheFileFor(CACHE_FILE_FAST, "bbbb2222"));
			writeCacheAt(stale, bustSeconds - 60);
			writeCacheAt(fresh, bustSeconds + 60);

			const removed = sweepStaleCaches(directory, bustSeconds * 1000);

			expect(removed).toStrictEqual([stale]);
			expect(fs.existsSync(stale)).toBe(false);
			expect(fs.existsSync(fresh)).toBe(true);
		});

		it("should delete nothing when there is no bust file", ({ expect, onTestFinished }) => {
			expect.assertions(2);

			const directory = temporaryDirectory(onTestFinished);
			const cacheFile = path.join(directory, cacheFileFor(CACHE_FILE_FAST, "aaaa1111"));
			writeCacheFile(cacheFile);

			expect(sweepStaleCaches(directory, undefined)).toStrictEqual([]);
			expect(fs.existsSync(cacheFile)).toBe(true);
		});
	});

	describe(resolveCacheKey, () => {
		it("should separate the CI, no-autofix and default variants", ({ expect }) => {
			expect.assertions(1);

			const keys = [
				resolveCacheKey({}),
				resolveCacheKey({ CI: "true" }),
				resolveCacheKey({ ESLINT_AGENT_NO_AUTOFIX: "1" }),
			];

			const unique = new Set(keys);

			expect(unique.size).toBe(keys.length);
		});

		it("should share one variant across agent, editor-terminal and plain runs", ({
			expect,
		}) => {
			expect.assertions(2);

			// Agent detection never changes the config, and every child gets
			// `ESLINT_IN_EDITOR=false`, so neither may split the cache.
			expect(resolveCacheKey({ CLAUDECODE: "1" })).toBe(resolveCacheKey({}));
			expect(resolveCacheKey({ VSCODE_PID: "1" })).toBe(resolveCacheKey({}));
		});

		it("should key on an explicit ESLINT_IN_EDITOR only when it turns editor mode on", ({
			expect,
		}) => {
			expect.assertions(3);

			expect(resolveCacheKey({ ESLINT_IN_EDITOR: "false" })).toBe(resolveCacheKey({}));
			expect(resolveCacheKey({ ESLINT_IN_EDITOR: "true" })).not.toBe(resolveCacheKey({}));
			expect(resolveCacheKey({ ESLINT_IN_EDITOR: "1" })).toBe(
				resolveCacheKey({ ESLINT_IN_EDITOR: "true" }),
			);
		});
	});

	describe(configChildEnvironment, () => {
		it("should pin editor mode off unless the user set ESLINT_IN_EDITOR", ({ expect }) => {
			expect.assertions(3);

			expect(configChildEnvironment({})).toStrictEqual({ ESLINT_IN_EDITOR: "false" });
			expect(configChildEnvironment({ VSCODE_PID: "1" })).toStrictEqual({
				ESLINT_IN_EDITOR: "false",
			});
			expect(configChildEnvironment({ ESLINT_IN_EDITOR: "true" })).toStrictEqual({});
		});

		it("should honour the ISENTINEL_LINT_CACHE_KEY escape hatch", ({ expect }) => {
			expect.assertions(2);

			expect(resolveCacheKey({ ISENTINEL_LINT_CACHE_KEY: "strict" })).not.toBe(
				resolveCacheKey({}),
			);
			expect(resolveCacheKey({ ISENTINEL_LINT_CACHE_KEY: "strict" })).toBe(
				resolveCacheKey({ ISENTINEL_LINT_CACHE_KEY: "strict" }),
			);
		});
	});

	/**
	 * The files ESLint would re-lint, as the runner counts them: a missing
	 * cache file means every candidate is dirty.
	 *
	 * @param cacheFile - The ESLint cache file to read.
	 * @param files - The candidate files.
	 * @returns The files needing a re-lint.
	 */
	function dirtyFiles(cacheFile: string, files: Array<string>): Array<string> {
		return openCache(cacheFile, false)?.getUpdatedFiles(files) ?? files;
	}

	it("should count all files when the cache is missing", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const fileA = path.join(directory, "a.ts");
		const fileB = path.join(directory, "b.ts");
		fs.writeFileSync(fileA, "const a = 1;");
		fs.writeFileSync(fileB, "const b = 2;");

		expect(dirtyFiles(path.join(directory, "missing"), [fileA, fileB])).toHaveLength(2);
	});

	it("should count only changed and uncached files", ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const directory = temporaryDirectory(onTestFinished);
		const cacheFile = path.join(directory, ".eslintcache");
		const fileA = path.join(directory, "a.ts");
		const fileB = path.join(directory, "b.ts");
		fs.writeFileSync(fileA, "const a = 1;");
		fs.writeFileSync(fileB, "const b = 2;");

		const cache = fileEntryCache.createFromFile(cacheFile);
		cache.getFileDescriptor(fileA);
		cache.reconcile();

		// fileA is cached and unchanged; fileB was never seen.
		expect(dirtyFiles(cacheFile, [fileA, fileB])).toHaveLength(1);

		fs.writeFileSync(fileA, "const a = 42;");
		const future = Date.now() / 1000 + 60;
		fs.utimesSync(fileA, future, future);

		expect(dirtyFiles(cacheFile, [fileA, fileB])).toHaveLength(2);
	});

	/**
	 * The version range ESLint declares for one of its own dependencies.
	 *
	 * @param name - The dependency to look up.
	 * @returns The declared semver range.
	 */
	function eslintDependencyRange(name: string): string {
		const manifest = createRequire(`${process.cwd()}/`).resolve("eslint/package.json");
		const parsed: unknown = JSON.parse(fs.readFileSync(manifest, "utf8"));
		const dependencies = isRecord(parsed) ? parsed["dependencies"] : undefined;
		return String(isRecord(dependencies) ? dependencies[name] : undefined);
	}

	function installedVersion(name: string): string {
		const manifest = resolvePackageManifest(name, process.cwd());
		const parsed: unknown = JSON.parse(fs.readFileSync(manifest!, "utf8"));
		return isRecord(parsed) ? String(parsed["version"]) : "";
	}

	it("should resolve a file-entry-cache ESLint would load itself", ({ expect }) => {
		expect.assertions(1);

		// The runner and ESLint read and write the same `.eslintcache` files
		// through their own copies of this library, so the runner's copy has to
		// be one ESLint would load itself. A version outside that range writes
		// entries ESLint parses as none, turning every surgical removal into a
		// silent wipe of the whole cache.
		const version = installedVersion("file-entry-cache");

		expect(satisfies(version, eslintDependencyRange("file-entry-cache"))).toBe(true);
	});

	it("should remove one entry from a cache without disturbing the rest", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = temporaryDirectory(onTestFinished);
		const cacheFile = path.join(directory, ".eslintcache");
		const files = ["a.ts", "b.ts", "c.ts"].map((name) => path.join(directory, name));
		for (const file of files) {
			fs.writeFileSync(file, "export const value = 1;");
		}

		const seeded = fileEntryCache.createFromFile(cacheFile);
		for (const file of files) {
			seeded.getFileDescriptor(file);
		}

		seeded.reconcile();

		expect(openCache(cacheFile, false)!.removeEntries([files[0]!])).toBe(1);
		// The cache does not keep its keys in insertion order.
		expect(fileEntryCache.createFromFile(cacheFile).cache.keys().toSorted()).toStrictEqual(
			files.slice(1),
		);
	});

	it("should leave a changed file dirty after a removal writes the cache", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const cacheFile = path.join(directory, ".eslintcache");
		const edited = path.join(directory, "edited.js");
		const dropped = path.join(directory, "dropped.js");
		fs.writeFileSync(edited, "const a = 1;\n");
		fs.writeFileSync(dropped, "const b = 2;\n");
		fs.writeFileSync(path.join(directory, "eslint.config.mjs"), "export default [];\n");

		lintWithCache(directory, cacheFile);
		fs.writeFileSync(edited, "const a = 42;\n");
		setMtimeInFuture(edited);

		// Asking a cache which files changed restamps every entry it looked at
		// with the file's current size and mtime. Persisting that would leave
		// the edited file looking freshly linted and skip it next run.
		const loaded = openCache(cacheFile, false)!;
		loaded.getUpdatedFiles([edited, dropped]);
		loaded.removeEntries([dropped]);

		expect(openCache(cacheFile, false)!.getUpdatedFiles([edited])).toStrictEqual([edited]);
	});

	it("should report the cached files a check run left messages on", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = temporaryDirectory(onTestFinished);
		const cacheFile = path.join(directory, ".eslintcache");
		const dirty = path.join(directory, "dirty.js");
		const clean = path.join(directory, "clean.js");
		fs.writeFileSync(dirty, "var value = 1;\n");
		fs.writeFileSync(clean, "const value = 1;\n");
		fs.writeFileSync(
			path.join(directory, "eslint.config.mjs"),
			'export default [{ rules: { "no-var": "error" } }];\n',
		);

		// Seeded by ESLint itself: where it puts a file's messages is its own
		// business, and hand-writing the layout here would only assert that the
		// runner agrees with itself.
		lintWithCache(directory, cacheFile);

		const loaded = openCache(cacheFile, false);

		expect(loaded!.filesWithMessages([dirty, clean])).toStrictEqual([dirty]);
		// A file the caller did not ask about is never reported, however dirty
		// its entry: each pass only owns the targets it linted.
		expect(loaded!.filesWithMessages([clean])).toStrictEqual([]);
	});
});

describe("collectRepositoryFiles lintable set", () => {
	it("should collect the TS/JS family plus JSONC, YAML, TOML, Markdown and Lua", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const lintable = [
			"a.ts",
			"b.tsx",
			"c.js",
			"config.json",
			"tsconfig.jsonc",
			"data.json5",
			"ci.yaml",
			"pnpm-workspace.yml",
			"Cargo.toml",
			"README.md",
			"init.lua",
		];
		const excluded = ["notes.txt", "styles.css"];
		for (const name of [...lintable, ...excluded]) {
			fs.writeFileSync(path.join(directory, name), "");
		}

		const files = collectRepositoryFiles(directory, ["."]).lintable;
		const collected = files.map((file) => path.basename(file));

		expect(collected.toSorted()).toStrictEqual(lintable.toSorted());
	});
});

describe(oxlintTargets, () => {
	it("should keep the TS/JS family, directories and extensionless paths", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		fs.mkdirSync(path.join(directory, "src"));

		expect(
			oxlintTargets(directory, ["a.ts", "b.tsx", "c.js", "src", "Makefile"]),
		).toStrictEqual(["a.ts", "b.tsx", "c.js", "src", "Makefile"]);
	});

	it("should drop non-TS/JS file extensions", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);

		expect(oxlintTargets(directory, ["pnpm-lock.yaml", "README.md"])).toStrictEqual([]);
	});

	it("should drop a gitignored file oxlint would refuse, collapsing an all-ignored set", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		execFileSync("git", ["init", "-q"], { cwd: directory });
		fs.writeFileSync(path.join(directory, ".gitignore"), "src/typegen.d.ts\n");

		// The only oxlint-eligible target is the one git ignores, so the set
		// collapses to empty rather than handing oxlint an all-ignored run it
		// exits non-zero on.
		expect(oxlintTargets(directory, ["pnpm-lock.yaml", "src/typegen.d.ts"])).toStrictEqual([]);
	});

	it("should keep non-ignored targets alongside an ignored one", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		execFileSync("git", ["init", "-q"], { cwd: directory });
		fs.writeFileSync(path.join(directory, ".gitignore"), "src/typegen.d.ts\n");

		expect(oxlintTargets(directory, ["src/typegen.d.ts", "src/index.ts"])).toStrictEqual([
			"src/index.ts",
		]);
	});

	it("should filter nothing outside a git repository", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);

		expect(oxlintTargets(directory, ["a.ts", "b.ts"])).toStrictEqual(["a.ts", "b.ts"]);
	});
});

describe(splitArgs, () => {
	it("should split on whitespace and respect quotes", ({ expect }) => {
		expect.assertions(3);

		expect(splitArgs("--max-warnings 0")).toStrictEqual(["--max-warnings", "0"]);
		expect(splitArgs("--rule 'no-console: error'")).toStrictEqual([
			"--rule",
			"no-console: error",
		]);
		expect(splitArgs("  ")).toStrictEqual([]);
	});
});

describe("command composition", () => {
	it("should compose the oxlint command with type-aware, agents and fix", ({ expect }) => {
		expect.assertions(2);

		const command = composeOxlintCommand(options({ agents: true, fix: true }), {
			oxlintTypeAware: true,
			paths: ["src"],
		});

		expect(command.args).toStrictEqual([
			"--format",
			"agent",
			"--type-aware",
			"--fix",
			"--no-error-on-unmatched-pattern",
			"src",
		]);
		expect(command.env).toStrictEqual({});
	});

	it("should omit --type-aware from oxlint when disabled", ({ expect }) => {
		expect.assertions(1);

		const command = composeOxlintCommand(options(), { oxlintTypeAware: false, paths: ["."] });

		expect(command.args).not.toContain("--type-aware");
	});

	// A tracked file the oxlint config ignores (`src/generated/*.ts`) survives
	// `oxlintTargets`, which only sees git's ignores, and leaves oxlint with
	// nothing to lint. Bare, that exits non-zero and fails a hook.
	it("should never let an all-ignored target set fail the oxlint pass", ({ expect }) => {
		expect.assertions(1);

		const command = composeOxlintCommand(options(), {
			oxlintTypeAware: false,
			paths: ["src/generated/oxlint-capabilities.ts"],
		});

		expect(command.args).toStrictEqual([
			"--no-error-on-unmatched-pattern",
			"src/generated/oxlint-capabilities.ts",
		]);
	});

	it("should compose the ESLint command with cache location and concurrency", ({ expect }) => {
		expect.assertions(3);

		const command = composeEslintCommand(
			options(),
			baseContext({
				cacheLocation: ".eslintcache-fast",
				concurrency: 4,
				eslintLabel: "fast",
				paths: ["src"],
				typeAwareEnv: "off",
			}),
		);

		expect(command.request).toStrictEqual({
			options: {
				allowInlineConfig: true,
				cache: true,
				cacheLocation: ".eslintcache-fast",
				concurrency: 4,
				fix: false,
				flags: [],
				warnIgnored: false,
			},
			targets: ["src"],
		});
		expect(command.env).toStrictEqual({
			ESLINT_TYPE_AWARE: "off",
			[HYBRID_STATUS_ENV]: "1",
		});
		expect(command.label).toBe("fast");
	});

	it("should add the content cache strategy in CI", ({ expect }) => {
		expect.assertions(2);

		const command = composeEslintCommand(options(), baseContext({ ci: true, concurrency: 2 }));

		expect(command.request.options.cache).toBe(true);
		expect(command.request.options.cacheStrategy).toBe("content");
	});

	it("should let a user --cache-strategy win over the CI default", ({ expect }) => {
		expect.assertions(1);

		const command = composeEslintCommand(
			options({ eslintArgs: { ...NO_ESLINT_ARGS, cacheStrategy: "metadata" } }),
			baseContext({ ci: true }),
		);

		expect(command.request.options.cacheStrategy).toBe("metadata");
	});

	it("should drop cache options when caching is disabled", ({ expect }) => {
		expect.assertions(3);

		const command = composeEslintCommand(options({ cache: false }), baseContext({ ci: true }));

		expect(command.request.options.cache).toBe(false);
		expect(command.request.options).not.toHaveProperty("cacheLocation");
		expect(command.request.options).not.toHaveProperty("cacheStrategy");
	});

	it("should map the typed ESLint arguments onto the request", ({ expect }) => {
		expect.assertions(2);

		const eslintArgs = {
			...NO_ESLINT_ARGS,
			fixTypes: ["problem" as const],
			flags: ["unstable_a"],
			inlineConfig: false,
			rules: { eqeqeq: "off" },
		};
		const check = composeEslintCommand(options({ eslintArgs, fix: true }), baseContext());
		const fix = composeEslintCommand(
			options({ eslintArgs, fix: true }),
			baseContext({ fix: true }),
		);

		expect(check.request.options).toStrictEqual({
			allowInlineConfig: false,
			cache: true,
			cacheLocation: ".eslintcache",
			concurrency: "off",
			fix: false,
			flags: ["unstable_a"],
			overrideConfig: { rules: { eqeqeq: "off" } },
			warnIgnored: false,
		});
		// Only the child that fixes applies the fix types.
		expect(fix.request.options.fixTypes).toStrictEqual(["problem"]);
	});

	it("should add --fix only for the child the context marks as the fix pass", ({ expect }) => {
		expect.assertions(2);

		// `--fix` belongs to the one narrow child that applies fixes, never to
		// the check children of the same run.
		expect(
			composeEslintCommand(options({ fix: true }), baseContext()).request.options.fix,
		).toBe(false);
		expect(
			composeEslintCommand(options({ fix: true }), baseContext({ fix: true })).request.options
				.fix,
		).toBe(true);
	});

	it("should print the agents formatter unless --format names another", ({ expect }) => {
		expect.assertions(2);

		const agents = composeEslintCommand(
			options({ agents: true }),
			baseContext({ agentsFormatterPath: "/dist/formatter-agents.mjs" }),
		);
		const json = composeEslintCommand(
			options({ agents: true, eslintArgs: { ...NO_ESLINT_ARGS, format: "json" } }),
			baseContext({ agentsFormatterPath: "/dist/formatter-agents.mjs" }),
		);

		expect(formatCommandLine(agents)).toContain("--format /dist/formatter-agents.mjs");
		expect(formatCommandLine(json)).toBe(
			"ISENTINEL_WRITE_HYBRID_STATUS=1 eslint --cache --cache-location .eslintcache " +
				"--no-warn-ignored --concurrency off --format json .",
		);
	});
});

describe(formatCommandLine, () => {
	it("should render a shell-equivalent line with an env prefix", ({ expect }) => {
		expect.assertions(1);

		const command = composeEslintCommand(
			options(),
			baseContext({
				cacheLocation: ".eslintcache-fast",
				ci: true,
				concurrency: 4,
				typeAwareEnv: "off",
			}),
		);

		expect(formatCommandLine(command)).toBe(
			"ESLINT_TYPE_AWARE=off ISENTINEL_WRITE_HYBRID_STATUS=1 eslint --cache --cache-location .eslintcache-fast " +
				"--no-warn-ignored --concurrency 4 --cache-strategy content .",
		);
	});

	it("should render the typed ESLint arguments back as flags", ({ expect }) => {
		expect.assertions(1);

		const command = composeEslintCommand(
			options({
				eslintArgs: {
					...NO_ESLINT_ARGS,
					cacheStrategy: "metadata",
					fixTypes: ["layout"],
					maxWarnings: 0,
					quiet: true,
					rules: { eqeqeq: "off" },
				},
				fix: true,
			}),
			baseContext({ fix: true, paths: ["-dash.ts"] }),
		);

		expect(formatCommandLine(command)).toBe(
			"ISENTINEL_WRITE_HYBRID_STATUS=1 eslint --cache --cache-location .eslintcache " +
				"--no-warn-ignored --concurrency off --cache-strategy metadata --fix " +
				'--rule \'{"eqeqeq":"off"}\' --fix-type layout --max-warnings 0 --quiet ./-dash.ts',
		);
	});

	it("should render oxlint without an env prefix", ({ expect }) => {
		expect.assertions(1);

		const command = composeOxlintCommand(options(), { oxlintTypeAware: true, paths: ["."] });

		expect(formatCommandLine(command)).toBe(
			"oxlint --type-aware --no-error-on-unmatched-pattern .",
		);
	});
});

/**
 * The heap flag a program-building child gets on {@link TEST_MEMORY}: its whole
 * 64 GB budget, as the fixtures lint with a single worker.
 */
const TEST_HEAP = "NODE_OPTIONS=--max-old-space-size=65536";

function printLines(
	argv: Array<string>,
	directory: string,
	environment: NodeJS.ProcessEnv = {},
): Array<string> {
	const { commands } = composeInDirectory(argv, directory, { environment });
	return commands.map((command) => formatCommandLine(command));
}

/**
 * The planned `--threads` flag that a printed oxlint line carries.
 *
 * @param ci - Whether the run is in CI.
 * @returns The flag and its value.
 */
function oxlintThreads(ci = false): string {
	return `--threads ${String(resolveOxlintThreads(options(), os.availableParallelism(), ci))}`;
}

describe("compose --print", () => {
	it("should compose the default concurrent two-pass mode plus oxlint", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);

		expect(printLines([], directory)).toStrictEqual([
			`oxlint ${oxlintThreads()} --type-aware --no-error-on-unmatched-pattern .`,
			`ESLINT_TYPE_AWARE=off ISENTINEL_WRITE_HYBRID_STATUS=1 eslint --cache --cache-location ${keyedCacheFile(CACHE_FILE_FAST)} ` +
				"--no-warn-ignored --concurrency off --report-unused-disable-directives-severity warn .",
			`ESLINT_TYPE_AWARE=only ISENTINEL_WRITE_HYBRID_STATUS=1 ISENTINEL_QUIET_CONFIG_WARNINGS=1 ${TEST_HEAP} eslint --cache --cache-location ${keyedCacheFile(CACHE_FILE_TYPE_AWARE)} ` +
				"--no-warn-ignored --concurrency off --report-unused-disable-directives-severity warn .",
		]);
	});

	it("should compose only the fast pass for --type-aware=off", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);

		expect(printLines(["--type-aware=off"], directory)).toStrictEqual([
			`oxlint ${oxlintThreads()} --no-error-on-unmatched-pattern .`,
			`ESLINT_TYPE_AWARE=off ISENTINEL_WRITE_HYBRID_STATUS=1 eslint --cache --cache-location ${keyedCacheFile(CACHE_FILE_FAST)} ` +
				"--no-warn-ignored --concurrency off --report-unused-disable-directives-severity warn .",
		]);
	});

	it("should compose only the typed pass for --type-aware=only", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);

		expect(printLines(["--type-aware=only"], directory)).toStrictEqual([
			`oxlint ${oxlintThreads()} --type-aware --no-error-on-unmatched-pattern .`,
			`ESLINT_TYPE_AWARE=only ISENTINEL_WRITE_HYBRID_STATUS=1 ${TEST_HEAP} eslint --cache --cache-location ${keyedCacheFile(CACHE_FILE_TYPE_AWARE)} ` +
				"--no-warn-ignored --concurrency off --report-unused-disable-directives-severity warn .",
		]);
	});

	it("should compose the agent formatters from the environment alone", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = temporaryDirectory(onTestFinished);
		const lines = printLines([], directory, { CLAUDECODE: "1" });

		expect(lines[0]).toContain("--format agent");
		expect(lines.slice(1).every((line) => /--format \S*formatter-agents\.mjs/.test(line))).toBe(
			true,
		);
		expect(
			printLines(["--no-agents"], directory, { CLAUDECODE: "1" }).join("\n"),
		).not.toContain("--format");
	});

	it("should compose the full config for the --type-aware=full escape hatch", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);

		expect(printLines(["--type-aware=full"], directory)).toStrictEqual([
			`oxlint ${oxlintThreads()} --type-aware --no-error-on-unmatched-pattern .`,
			`ISENTINEL_WRITE_HYBRID_STATUS=1 ${TEST_HEAP} eslint --cache --cache-location ${keyedCacheFile(CACHE_FILE_DEFAULT)} --no-warn-ignored --concurrency off .`,
		]);
	});

	it("should compose a single full pass with the content cache strategy in CI", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);

		expect(printLines([], directory, { CI: "true" })).toStrictEqual([
			`oxlint ${oxlintThreads(true)} --type-aware --no-error-on-unmatched-pattern .`,
			`ISENTINEL_WRITE_HYBRID_STATUS=1 ${TEST_HEAP} eslint --cache --cache-location ${keyedCacheFile(CACHE_FILE_DEFAULT, { CI: "true" })} --no-warn-ignored --concurrency off --cache-strategy content .`,
		]);
	});

	it("should drop oxlint when no target is a file it can lint", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);

		expect(printLines(["package.json"], directory)).toStrictEqual([
			`ESLINT_TYPE_AWARE=off ISENTINEL_WRITE_HYBRID_STATUS=1 eslint --cache --cache-location ${keyedCacheFile(CACHE_FILE_FAST)} ` +
				"--no-warn-ignored --concurrency off --report-unused-disable-directives-severity warn package.json",
			`ESLINT_TYPE_AWARE=only ISENTINEL_WRITE_HYBRID_STATUS=1 ISENTINEL_QUIET_CONFIG_WARNINGS=1 ${TEST_HEAP} eslint --cache --cache-location ${keyedCacheFile(CACHE_FILE_TYPE_AWARE)} ` +
				"--no-warn-ignored --concurrency off --report-unused-disable-directives-severity warn package.json",
		]);
	});

	it("should pass oxlint only the targets it can lint", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);

		expect(printLines(["package.json", "src/index.ts", "docs"], directory)[0]).toBe(
			`oxlint ${oxlintThreads()} --type-aware --no-error-on-unmatched-pattern src/index.ts docs`,
		);
	});

	it("should compose a fix run's check children without --fix", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);

		// The fix child is conditional on what the checks report, so it cannot
		// be composed up front and never appears in a printed plan.
		expect(printLines(["--fix"], directory)).toStrictEqual([
			`oxlint ${oxlintThreads()} --type-aware --fix --no-error-on-unmatched-pattern .`,
			`ESLINT_TYPE_AWARE=off ISENTINEL_WRITE_HYBRID_STATUS=1 eslint --cache --cache-location ${keyedCacheFile(CACHE_FILE_FAST)} ` +
				"--no-warn-ignored --concurrency off --report-unused-disable-directives-severity warn .",
			`ESLINT_TYPE_AWARE=only ISENTINEL_WRITE_HYBRID_STATUS=1 ISENTINEL_QUIET_CONFIG_WARNINGS=1 ${TEST_HEAP} eslint --cache --cache-location ${keyedCacheFile(CACHE_FILE_TYPE_AWARE)} ` +
				"--no-warn-ignored --concurrency off --report-unused-disable-directives-severity warn .",
		]);
	});
});

describe(plan, () => {
	it("should return the default fast + typed passes as data", ({ expect, onTestFinished }) => {
		expect.assertions(5);

		const directory = temporaryDirectory(onTestFinished);
		const staged = plan(parseArguments([], {}), runContext(directory));

		expect(staged.eager.oxlint).toBe(true);
		expect(staged.eager.oxlintTypeAware).toBe(true);
		expect(staged.eager.passes.map((pass) => pass.descriptor.label)).toStrictEqual([
			"fast",
			"typed",
		]);
		// A read-only plan never auto-skips the typed pass.
		expect(staged.eager.passes.every((pass) => pass.shouldRun)).toBe(true);
		// ...nor stages one: --print runs no builder to move off the path.
		expect(staged.resolveDeferred).toBeUndefined();
	});

	it("should plan no ESLint passes for an oxlint-only run", ({ expect, onTestFinished }) => {
		expect.assertions(3);

		const directory = temporaryDirectory(onTestFinished);
		const staged = plan(parseArguments(["--oxlint"], {}), runContext(directory));

		expect(staged.eager.oxlint).toBe(true);
		expect(staged.eager.passes).toStrictEqual([]);
		expect(staged.resolveDeferred).toBeUndefined();
	});

	it("should collapse to a single pass for the explicit modes", ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const directory = temporaryDirectory(onTestFinished);
		const fast = plan(parseArguments(["--type-aware=off"], {}), runContext(directory));
		const full = plan(
			parseArguments([], {}),
			runContext(directory, { environment: { CI: "true" } }),
		);

		expect(fast.eager.passes.map((pass) => pass.descriptor.label)).toStrictEqual(["fast"]);
		expect(full.eager.passes.map((pass) => pass.descriptor.label)).toStrictEqual(["eslint"]);
	});
});

describe("plan staging", () => {
	function stagedLabels(
		argv: Array<string>,
		directory: string,
		environment: NodeJS.ProcessEnv = {},
	): { deferred: Array<string>; eager: Array<string> } {
		const staged = plan(
			parseArguments(argv, environment),
			runContext(directory, { environment, mutate: true }),
		);

		return {
			deferred: (staged.resolveDeferred?.() ?? []).map((pass) => pass.descriptor.label),
			eager: staged.eager.passes.map((pass) => pass.descriptor.label),
		};
	}

	/**
	 * A fixture whose oxlint child survives the hybrid gate: a fresh status
	 * file and no `eslint.config.*` to make it look stale.
	 *
	 * @param onTestFinished - Registers the directory's cleanup.
	 * @returns The fixture directory.
	 */
	function hybridDirectory(onTestFinished: TestContext["onTestFinished"]): string {
		const directory = temporaryDirectory(onTestFinished);
		fs.mkdirSync(path.join(directory, "node_modules"));
		writeHybridStatus(directory, true);
		return directory;
	}

	it("should hold the typed pass back from a default run", ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const { deferred, eager } = stagedLabels([], hybridDirectory(onTestFinished));

		expect(eager).toStrictEqual(["fast"]);
		expect(deferred).toStrictEqual(["typed"]);
	});

	it("should hold a lone typed or full pass back behind the oxlint child", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(4);

		const only = stagedLabels(["--type-aware=only"], hybridDirectory(onTestFinished));
		const ci = stagedLabels([], hybridDirectory(onTestFinished), { CI: "true" });

		expect(only.eager).toStrictEqual([]);
		expect(only.deferred).toStrictEqual(["typed"]);
		expect(ci.eager).toStrictEqual([]);
		expect(ci.deferred).toStrictEqual(["eslint"]);
	});

	it("should never stage --print", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = hybridDirectory(onTestFinished);
		const printed = plan(parseArguments([], {}), runContext(directory));

		expect(printed.resolveDeferred).toBeUndefined();
	});

	it("should never stage a fix run, whose oxlint child is not a sibling", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		// A fix run spawns oxlint alone, ahead of the checks, so the fast pass
		// would be the only eager child and could end up alone once the typed
		// pass auto-skips.
		const { deferred, eager } = stagedLabels(["--fix"], hybridDirectory(onTestFinished));

		expect(eager).toStrictEqual(["fast", "typed"]);
		expect(deferred).toStrictEqual([]);
	});

	it("should never stage a run whose eager half could end up a lone child", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		// --eslint drops the oxlint child, leaving the fast pass alone; the typed
		// pass may still auto-skip, which would strip the run back to one child.
		const split = stagedLabels(["--eslint"], hybridDirectory(onTestFinished));

		expect(split.eager).toStrictEqual(["fast", "typed"]);
		expect(split.deferred).toStrictEqual([]);
	});

	it("should never stage a run with nothing to lint alongside the builder", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		// --eslint drops oxlint and =only leaves no syntactic pass, so the typed
		// child is the whole run: holding it back would only delay it.
		const only = stagedLabels(
			["--eslint", "--type-aware=only"],
			hybridDirectory(onTestFinished),
		);

		expect(only.eager).toStrictEqual(["typed"]);
		expect(only.deferred).toStrictEqual([]);
	});
});

describe("fast pass sizing", () => {
	it("should size the fast pass from FAST_FILES_PER_WORKER and the typed pass from 300", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = temporaryDirectory(onTestFinished);
		for (const name of ["a.ts", "b.ts", "c.ts"]) {
			fs.writeFileSync(path.join(directory, name), "export const x = 1;\n");
		}

		const { commands } = composeInDirectory([], directory, {
			environment: { FAST_FILES_PER_WORKER: "1", LINT_MAX_WORKERS: "8" },
		});

		// Three dirty files: FAST_FILES_PER_WORKER=1 => 3 fast workers; the
		// typed pass keeps the 300-file default => a single worker (off).
		expect(concurrencyArgument(commands, "fast")).toBe("3");
		expect(concurrencyArgument(commands, "typed")).toBe("off");
	});
});

describe(resolveFastFilesPerWorker, () => {
	it("should default to 800 and honour FAST_FILES_PER_WORKER", ({ expect }) => {
		expect.assertions(3);

		expect(resolveFastFilesPerWorker({})).toBe(800);
		expect(resolveFastFilesPerWorker({ FAST_FILES_PER_WORKER: "200" })).toBe(200);
		expect(resolveFastFilesPerWorker({ FAST_FILES_PER_WORKER: "0" })).toBe(800);
	});
});

describe("applyPackageJsonBust", () => {
	function writePackageJson(directory: string, value: Record<string, unknown>): void {
		fs.writeFileSync(path.join(directory, "package.json"), JSON.stringify(value));
	}

	const key = resolveCacheKey({});

	function seedCaches(directory: string): void {
		for (const name of ALL_CACHE_FILES) {
			writeCacheFile(path.join(directory, cacheFileFor(name, key)));
		}
	}

	function everyCacheExists(directory: string): boolean {
		return ALL_CACHE_FILES.every((name) => {
			return fs.existsSync(path.join(directory, cacheFileFor(name, key)));
		});
	}

	/**
	 * The cleared-path list this bust must report: the two type-aware caches,
	 * in the order it deletes them. Spelled out rather than read back from
	 * `PACKAGE_RESOLUTION.caches`, which would only assert the code against
	 * itself.
	 *
	 * @param directory - The fixture root.
	 * @param variantKey - The config-variant key whose caches were busted.
	 * @returns The expected `BustOutcome.cleared` value.
	 */
	function typeAwareClearedPaths(directory: string, variantKey: string): Array<string> {
		return [CACHE_FILE_DEFAULT, CACHE_FILE_TYPE_AWARE].map((name) => {
			return path.join(directory, cacheFileFor(name, variantKey));
		});
	}

	/**
	 * Apply the package-resolution bust to a run, hashing its `package.json`
	 * the way the planner does.
	 *
	 * @param run - The run whose variant is busted.
	 * @returns The bust outcome.
	 */
	function bustPackage(run: RunContext): BustOutcome {
		return applyHashBust(run, PACKAGE_RESOLUTION, computePackageJsonHash(run.cwd));
	}

	it("should store the hash without busting on the first run", ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const directory = temporaryDirectory(onTestFinished);
		writePackageJson(directory, { exports: "./index.js" });
		seedCaches(directory);

		const outcome = bustPackage(runContext(directory));

		expect(outcome).toStrictEqual({ cleared: [], firstRun: true });
		expect(everyCacheExists(directory)).toBe(true);
	});

	it("should delete the type-aware caches but keep the fast cache when exports change", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(4);

		const directory = temporaryDirectory(onTestFinished);
		writePackageJson(directory, { exports: "./index.js" });
		bustPackage(runContext(directory));
		seedCaches(directory);

		writePackageJson(directory, { exports: "./other.js" });
		const outcome = bustPackage(runContext(directory));

		expect(outcome).toStrictEqual({
			cleared: typeAwareClearedPaths(directory, key),
			firstRun: false,
		});
		expect(fs.existsSync(path.join(directory, cacheFileFor(CACHE_FILE_TYPE_AWARE, key)))).toBe(
			false,
		);
		expect(fs.existsSync(path.join(directory, cacheFileFor(CACHE_FILE_DEFAULT, key)))).toBe(
			false,
		);
		expect(fs.existsSync(path.join(directory, cacheFileFor(CACHE_FILE_FAST, key)))).toBe(true);
	});

	it("should not bust when only unrelated fields change", ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const directory = temporaryDirectory(onTestFinished);
		writePackageJson(directory, { exports: "./index.js", scripts: { build: "tsc" } });
		bustPackage(runContext(directory));
		seedCaches(directory);

		writePackageJson(directory, {
			exports: "./index.js",
			scripts: { build: "tsc --noEmit" },
			version: "9.9.9",
		});
		const outcome = bustPackage(runContext(directory));

		expect(outcome).toStrictEqual({ cleared: [], firstRun: false });
		expect(everyCacheExists(directory)).toBe(true);
	});

	it("should let each variant observe the same bump independently", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(4);

		const directory = temporaryDirectory(onTestFinished);
		const agentEnvironment = { ESLINT_AGENT_NO_AUTOFIX: "1" };
		const agentKey = resolveCacheKey(agentEnvironment);
		const agentRun = runContext(directory, { environment: agentEnvironment });
		writePackageJson(directory, { exports: "./index.js" });
		bustPackage(runContext(directory));
		bustPackage(agentRun);

		seedCaches(directory);
		for (const name of ALL_CACHE_FILES) {
			writeCacheFile(path.join(directory, cacheFileFor(name, agentKey)));
		}

		writePackageJson(directory, { exports: "./other.js" });

		// The no-agent run busts only its own caches, and crucially does not
		// consume the bump on the agent variant's behalf: a shared state file
		// would make the second call a no-op and leave the agent's type-aware
		// caches permanently stale.
		expect(bustPackage(runContext(directory))).toStrictEqual({
			cleared: typeAwareClearedPaths(directory, key),
			firstRun: false,
		});
		expect(
			fs.existsSync(path.join(directory, cacheFileFor(CACHE_FILE_TYPE_AWARE, agentKey))),
		).toBe(true);

		expect(bustPackage(agentRun)).toStrictEqual({
			cleared: typeAwareClearedPaths(directory, agentKey),
			firstRun: false,
		});
		expect(
			fs.existsSync(path.join(directory, cacheFileFor(CACHE_FILE_TYPE_AWARE, agentKey))),
		).toBe(false);
	});

	it("should hash resolution fields independent of key order", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const dependencies = { a: "1", b: "2" };
		writePackageJson(directory, { dependencies, exports: "./index.js" });
		const first = computePackageJsonHash(directory);

		// Reverse the insertion order programmatically so the hash, not the
		// literal, is what proves order-independence.
		const reversed = Object.fromEntries(Object.entries(dependencies).reverse());
		writePackageJson(directory, { dependencies: reversed, exports: "./index.js" });
		const second = computePackageJsonHash(directory);

		expect(first).toBe(second);
	});

	it("should fold a workspace-root dependency bump into the sub-package hash", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-ph-"));
		onTestFinished(() => {
			fs.rmSync(root, { force: true, recursive: true });
		});
		fs.writeFileSync(path.join(root, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
		writePackageJson(root, { dependencies: { shared: "1.0.0" } });
		const app = path.join(root, "packages", "app");
		fs.mkdirSync(app, { recursive: true });
		writePackageJson(app, { exports: "./index.js" });

		const before = computePackageJsonHash(app);

		// The sub-package package.json is untouched; only the hoisted root
		// dependency changes — the combined hash must still move.
		writePackageJson(root, { dependencies: { shared: "2.0.0" } });
		const after = computePackageJsonHash(app);

		expect(before).not.toBe(after);
	});
});

/**
 * An ESLint child for the executor tests: the fast pass over the fixture.
 *
 * @param label - The pass it stands for.
 * @returns The child, as `composeEslintCommand` builds it.
 */
function eslintChild(label: ChildCommand["label"] = "eslint"): ChildCommand {
	return composeEslintCommand(options(), baseContext({ eslintLabel: label }));
}

describe(execute, () => {
	it("should run every child to completion and aggregate a non-zero exit", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(4);

		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-run-"));
		onTestFinished(() => {
			fs.rmSync(directory, { force: true, recursive: true });
		});
		const eslintMarker = path.join(directory, "eslint-ran");

		// oxlint fails at once; the ESLint worker only lints after a delay. A
		// kill-on-failure would kill it before it writes its marker.
		writeFakeOxlint(directory, "process.exit(1);");
		writeFakeEslint(
			directory,
			`await new Promise((resolve) => setTimeout(resolve, 250));
			fs.writeFileSync(${JSON.stringify(eslintMarker)}, "ran");`,
		);

		const outcomes: Array<EslintOutcome> = [];
		const code = await execute(
			[{ args: [], bin: "oxlint", env: {}, label: "oxc", watchHeap: false }, eslintChild()],
			directory,
			false,
			{ sink: collectOutcomes(outcomes) },
		);

		expect(code).toBe(1);
		expect(fs.existsSync(eslintMarker)).toBe(true);
		expect(outcomes).toStrictEqual([{ kind: "results", results: [], rulesMeta: {} }]);

		// The runner owns ESLint's exit code, so a worker that replied never
		// fails the group on its own.
		expect(await execute([eslintChild()], directory, true)).toBe(0);
	}, 15_000);

	it("should hand the worker its request over IPC and return its results", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-worker-")),
		);
		onTestFinished(() => {
			fs.rmSync(directory, { force: true, recursive: true });
		});
		writeFakeEslint(
			directory,
			'return [{ filePath: "a.ts", messages: [], options, output: "y", patterns, source: "x" }];',
		);

		const outcomes: Array<EslintOutcome> = [];
		await execute([eslintChild("fast")], directory, true, { sink: collectOutcomes(outcomes) });

		expect(outcomes).toStrictEqual([
			{
				kind: "results",
				// `source` and `output` cross the channel, for the formatter.
				results: [
					{
						filePath: "a.ts",
						messages: [],
						// The fake echoes what the worker handed ESLint.
						options: {
							allowInlineConfig: true,
							cache: true,
							cacheLocation: ".eslintcache",
							concurrency: "off",
							cwd: directory,
							fix: false,
							flags: [],
							warnIgnored: false,
						},
						output: "y",
						patterns: ["."],
						source: "x",
					},
				],
				rulesMeta: {},
			},
		]);
	}, 15_000);

	it("should reply a thrown error as fatal, with ESLint's message", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-fatal-"));
		onTestFinished(() => {
			fs.rmSync(directory, { force: true, recursive: true });
		});
		writeFakeEslint(directory, 'throw new Error("config exploded");');

		const outcomes: Array<EslintOutcome> = [];
		await execute([eslintChild()], directory, true, { sink: collectOutcomes(outcomes) });

		expect(outcomes).toHaveLength(1);
		expect(outcomes).toMatchObject([{ kind: "fatal", version: "0.0.0" }]);
		// The message is the error's stack, as ESLint's bin prints it.
		expect(JSON.stringify(outcomes)).toContain("Error: config exploded");
	}, 15_000);
});

describe(executeStaged, () => {
	it("should spawn the eager children before it resolves the deferred ones", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(4);

		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-staged-"));
		onTestFinished(() => {
			fs.rmSync(directory, { force: true, recursive: true });
		});
		const oxcMarker = path.join(directory, "oxc-ran");

		// oxlint writes its marker after a delay; the resolver below checks the
		// file, which can only be missing if the child really started first.
		writeFakeOxlint(
			directory,
			`const fs=require("node:fs");setTimeout(()=>{fs.writeFileSync(${JSON.stringify(
				oxcMarker,
			)},"ran");process.exit(1);},250);`,
		);
		writeFakeEslint(directory);

		let oxcDoneAtResolve = true;
		const outcomes: Array<EslintOutcome> = [];
		const code = await executeStaged(
			[{ args: [], bin: "oxlint", env: {}, label: "oxc", watchHeap: false }],
			directory,
			() => {
				oxcDoneAtResolve = fs.existsSync(oxcMarker);
				return [eslintChild("typed")];
			},
			{ sink: collectOutcomes(outcomes) },
		);

		// oxlint only writes its marker after 250ms, so the resolver running
		// before it appeared — and the marker existing afterwards — is the
		// eager child linting through the deferred planning step.
		expect(oxcDoneAtResolve).toBe(false);
		expect(fs.existsSync(oxcMarker)).toBe(true);
		expect(code).toBe(1);
		expect(outcomes).toHaveLength(1);
	}, 15_000);

	it("should skip the deferred group when the resolver plans nothing", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-staged-"));
		onTestFinished(() => {
			fs.rmSync(directory, { force: true, recursive: true });
		});
		writeFakeOxlint(directory, "process.exit(0);");

		let resolverCalls = 0;
		const code = await executeStaged(
			[{ args: [], bin: "oxlint", env: {}, label: "oxc", watchHeap: false }],
			directory,
			() => {
				resolverCalls += 1;
				return [];
			},
		);

		expect(code).toBe(0);
		expect(resolverCalls).toBe(1);
	}, 15_000);
});

function repositoryFiles(overrides: Partial<RepositoryFiles> = {}): RepositoryFiles {
	return {
		bustFiles: [],
		configFiles: [],
		lintable: [],
		outsideCwdTargets: [],
		targeted: [],
		typeAware: [],
		unresolvedTargets: [],
		...overrides,
	};
}

describe(collectFixTargets, () => {
	/**
	 * A pass whose cache records the given files, each carrying a message when
	 * listed in `reported`.
	 *
	 * @param directory - The fixture root the cache file lives in.
	 * @param descriptor - The pass the cache belongs to.
	 * @param linted - Absolute paths the pass linted.
	 * @param reported - Absolute paths whose entry carries a message.
	 * @returns The planned pass, marked as having run.
	 */
	function passWithCache(
		directory: string,
		descriptor: PassDescriptor,
		linted: Array<string>,
		reported: Array<string>,
	): PassPlan {
		const cacheFile = cacheFileFor(descriptor.cacheFileBase, resolveCacheKey({}));
		const cache = fileEntryCache.createFromFile(path.join(directory, cacheFile));
		for (const file of linted) {
			// `reconcile` drops any entry whose file is gone, so the fixture has
			// to exist on disk for its cached verdict to survive.
			fs.writeFileSync(file, "export const value = 1;");
			cache.getFileDescriptor(file).meta.data = {
				results: { messages: reported.includes(file) ? [{ ruleId: "no-op" }] : [] },
			};
		}

		cache.reconcile();
		return {
			cacheFile,
			concurrency: "off",
			descriptor,
			dirtyCount: linted.length,
			heap: undefined,
			replay: undefined,
			shouldRun: true,
			skipReason: undefined,
		};
	}

	it("should union the files every pass that ran reported a message on", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const readme = path.join(directory, "README.md");
		const service = path.join(directory, "service.ts");
		const clean = path.join(directory, "clean.ts");

		const passes = [
			passWithCache(directory, FAST_PASS, [readme, service, clean], [readme]),
			passWithCache(directory, TYPED_PASS, [service, clean], [service]),
		];

		expect(
			collectFixTargets(
				passes,
				runContext(directory),
				repositoryFiles({
					lintable: [readme, service, clean],
					typeAware: [service, clean],
				}),
			),
		).toStrictEqual([readme, service]);
	});

	it("should report nothing when every pass came back clean", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const service = path.join(directory, "service.ts");
		const passes = [passWithCache(directory, FAST_PASS, [service], [])];

		expect(
			collectFixTargets(
				passes,
				runContext(directory),
				repositoryFiles({ lintable: [service], typeAware: [service] }),
			),
		).toStrictEqual([]);
	});

	/**
	 * The inputs a `--fix` run hands the fix child, with the pieces each test
	 * varies.
	 *
	 * @param overrides - The files and options to plan against.
	 * @returns The composed inputs.
	 */
	function fixInputs(overrides: Partial<FixInputs> = {}): FixInputs {
		return {
			agentsFormatterPath: "",
			files: repositoryFiles(),
			heap: resolveHeapBudget({}, TEST_MEMORY),
			limits: {
				explicitMaxWorkers: false,
				filesPerWorker: 20,
				maxWorkers: 4,
				typedMaxWorkers: 2,
			},
			options: options({ fix: true, paths: ["src"] }),
			...overrides,
		};
	}

	it("should fall back to the run's paths when --no-cache leaves no verdict", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const passes = [passWithCache(directory, FAST_PASS, [], [])];
		const inputs = fixInputs({
			options: options({ cache: false, fix: true, paths: ["src"] }),
		});

		expect(planFixChild(passes, runContext(directory), inputs)!.request.targets).toStrictEqual([
			"src",
		]);
	});

	it("should size a --no-cache child by the files its raw paths expand to", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const passes = [passWithCache(directory, FAST_PASS, [], [])];
		const lintable = Array.from({ length: 40 }, (_, index) => {
			return path.join(directory, `file-${index}.ts`);
		});
		const inputs = fixInputs({
			files: repositoryFiles({ lintable }),
			options: options({ cache: false, fix: true, paths: ["src"] }),
		});

		// One raw path, but 40 files at 20 per worker: two workers.
		expect(planFixChild(passes, runContext(directory), inputs)!.workers!.maxWorkers).toBe(2);
	});

	it("should size an outside-cwd fix target for the worker cap", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const passes = [passWithCache(directory, FAST_PASS, [], [])];
		const child = planFixChild(
			passes,
			runContext(directory),
			fixInputs({ files: repositoryFiles({ outsideCwdTargets: ["../sibling"] }) }),
		);

		expect(child!.workers!.maxWorkers).toBe(2);
	});

	it("should still lint an outside-cwd target after clean checks", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const passes = [passWithCache(directory, FAST_PASS, [], [])];

		// The cwd-relative listing the verdict is looked up against cannot see
		// a target outside cwd, so no verdict covers it — narrowing it away
		// would mean never fixing it.
		const child = planFixChild(
			passes,
			runContext(directory),
			fixInputs({ files: repositoryFiles({ outsideCwdTargets: ["../sibling"] }) }),
		);

		expect(child!.request.targets.at(-1)).toBe("../sibling");
	});

	it("should keep the narrowing for the in-cwd half of a mixed run", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const dirty = path.join(directory, "dirty.ts");
		const clean = path.join(directory, "clean.ts");
		const passes = [passWithCache(directory, FAST_PASS, [dirty, clean], [dirty])];

		const child = planFixChild(
			passes,
			runContext(directory),
			fixInputs({
				files: repositoryFiles({
					lintable: [dirty, clean],
					outsideCwdTargets: ["../sibling"],
				}),
				options: options({ fix: true, paths: ["src", "../sibling"] }),
			}),
		);

		expect(child!.request.targets).toStrictEqual([dirty, "../sibling"]);
	});

	it("should deny the cache to a child carrying a target no verdict covers", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const passes = [passWithCache(directory, FAST_PASS, [], [])];

		// A raw target names no file the cache can be invalidated by path, so a
		// stale clean entry would let ESLint skip the very file it was handed.
		const child = planFixChild(
			passes,
			runContext(directory),
			fixInputs({ files: repositoryFiles({ outsideCwdTargets: ["../sibling"] }) }),
		);

		expect(child!.request.options.cache).toBe(false);
	});

	it("should drop the full-config cache entry of every file it hands the child", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const dirty = path.join(directory, "dirty.ts");
		const passes = [passWithCache(directory, FAST_PASS, [dirty], [dirty])];
		const fullCache = path.join(
			directory,
			cacheFileFor(CACHE_FILE_DEFAULT, resolveCacheKey({})),
		);
		seedFileCache(fullCache, [dirty]);

		planFixChild(
			passes,
			runContext(directory),
			fixInputs({ files: repositoryFiles({ lintable: [dirty] }) }),
		);

		expect(openCache(fullCache, false)!.getUpdatedFiles([dirty])).toStrictEqual([dirty]);
	});

	it("should still read the cache of an auto-skipped pass", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const service = path.join(directory, "service.ts");
		const skipped = passWithCache(directory, TYPED_PASS, [service], [service]);

		// The pass skipped because nothing type-relevant changed, so its cached
		// verdict is the current one. Ignoring it would leave a standing fixable
		// error unfixed until something unrelated moved.
		expect(
			collectFixTargets(
				[{ ...skipped, shouldRun: false }],
				runContext(directory),
				repositoryFiles({ lintable: [service], typeAware: [service] }),
			),
		).toStrictEqual([service]);
	});
});

describe(collectSkippedVerdicts, () => {
	function skippedTyped(): PassPlan {
		return {
			cacheFile: cacheFileFor(TYPED_PASS.cacheFileBase, resolveCacheKey({})),
			concurrency: "off",
			descriptor: TYPED_PASS,
			dirtyCount: 0,
			heap: undefined,
			replay: undefined,
			shouldRun: false,
			skipReason: undefined,
		};
	}

	it("should give no verdict on a reported file the skipped pass has no cache for", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const service = path.join(directory, "service.ts");
		const readme = path.join(directory, "README.md");

		expect(
			collectSkippedVerdicts(
				[skippedTyped()],
				runContext(directory),
				repositoryFiles({ lintable: [readme, service], typeAware: [service] }),
				[readme, service],
			),
		).toStrictEqual([new Map([[service, undefined]])]);
	});

	it("should read no cache when no file was reported", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const service = path.join(directory, "service.ts");

		expect(
			collectSkippedVerdicts(
				[skippedTyped()],
				runContext(directory),
				repositoryFiles({ lintable: [service], typeAware: [service] }),
				[],
			),
		).toStrictEqual([]);
	});
});

function setMtimeInPast(filePath: string): void {
	const past = Date.now() / 1000 - 60;
	fs.utimesSync(filePath, past, past);
}

function setMtimeInFuture(filePath: string): void {
	const future = Date.now() / 1000 + 60;
	fs.utimesSync(filePath, future, future);
}

/**
 * Link the real typescript into a fixture, so the gate can walk the config's
 * import closure from it.
 *
 * @param directory - The fixture root; its `node_modules` must exist.
 */
function linkTypescript(directory: string): void {
	const typescriptDirectory = path.dirname(
		createRequire(import.meta.url).resolve("typescript/package.json"),
	);
	fs.symlinkSync(
		fs.realpathSync(typescriptDirectory),
		path.join(directory, "node_modules", "typescript"),
		"junction",
	);
}

describe("hybrid status file", () => {
	it("should only write when node_modules exists", ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const directory = temporaryDirectory(onTestFinished);
		writeHybridStatus(directory, true);

		expect(fs.existsSync(hybridStatusPath(directory))).toBe(false);

		fs.mkdirSync(path.join(directory, "node_modules"));
		writeHybridStatus(directory, true);

		expect(readHybridStatus(directory)).toStrictEqual({ oxlint: true });
	});

	it("should refresh the mtime on identical content and rewrite on change", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = temporaryDirectory(onTestFinished);
		fs.mkdirSync(path.join(directory, "node_modules"));
		writeHybridStatus(directory, false);
		setMtimeInPast(hybridStatusPath(directory));
		const before = fs.statSync(hybridStatusPath(directory)).mtimeMs;

		// Identical content: the file is not rewritten, but its mtime is
		// refreshed so the CLI's freshness check keeps passing after a config
		// touch (otherwise the ~3s probe would run on every later lint).
		writeHybridStatus(directory, false);

		expect(fs.statSync(hybridStatusPath(directory)).mtimeMs).toBeGreaterThan(before);
		expect(readHybridStatus(directory)).toStrictEqual({ oxlint: false });

		// Changed content: the file is rewritten.
		writeHybridStatus(directory, true);

		expect(readHybridStatus(directory)).toStrictEqual({ oxlint: true });
	});

	it("should swallow write failures", ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const directory = temporaryDirectory(onTestFinished);
		fs.mkdirSync(path.join(directory, "node_modules"));
		// `.cache` as a file makes creating the isentinel-lint subdir throw.
		fs.writeFileSync(path.join(directory, "node_modules", ".cache"), "");

		expect(() => {
			writeHybridStatus(directory, true);
		}).not.toThrow();
		expect(readHybridStatus(directory)).toBeUndefined();
	});

	it("should ignore factory writes outside an isentinel-lint ESLint child", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		fs.mkdirSync(path.join(directory, "node_modules"));
		writeHybridStatus(directory, true);
		vi.spyOn(process, "cwd").mockReturnValue(directory);
		vi.stubEnv(HYBRID_STATUS_ENV, undefined);
		onTestFinished(() => {
			vi.restoreAllMocks();
			vi.unstubAllEnvs();
		});

		// A test or script that builds a non-hybrid config in the project root
		// must not overwrite the status of the config the lint run uses.
		writeHybridStatusForCwd(false);

		expect(readHybridStatus(directory)).toStrictEqual({ oxlint: true });
	});

	it("should record factory writes inside an isentinel-lint ESLint child", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		fs.mkdirSync(path.join(directory, "node_modules"));
		writeHybridStatus(directory, true);
		vi.spyOn(process, "cwd").mockReturnValue(directory);
		vi.stubEnv(HYBRID_STATUS_ENV, "1");
		onTestFinished(() => {
			vi.restoreAllMocks();
			vi.unstubAllEnvs();
		});

		writeHybridStatusForCwd(false);

		expect(readHybridStatus(directory)).toStrictEqual({ oxlint: false });
	});

	it("should return undefined for malformed status content", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const statusPath = hybridStatusPath(directory);
		fs.mkdirSync(path.dirname(statusPath), { recursive: true });
		fs.writeFileSync(statusPath, "not json");

		expect(readHybridStatus(directory)).toBeUndefined();
	});
});

describe(resolveOxlintRun, () => {
	function freshConfig(directory: string): string {
		const config = path.join(directory, "eslint.config.ts");
		fs.writeFileSync(config, "export default []");
		setMtimeInPast(config);
		return config;
	}

	it("should drop oxlint with a warning when a fresh status is non-hybrid", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = temporaryDirectory(onTestFinished);
		fs.mkdirSync(path.join(directory, "node_modules"));
		linkTypescript(directory);
		const config = freshConfig(directory);
		writeHybridStatus(directory, false);

		let probeCalls = 0;
		function probe(): HybridStatus {
			probeCalls += 1;
			return { oxlint: false };
		}

		const decision = resolveOxlintRun(
			runContext(directory, { mutate: true }),
			{ files: repositoryFiles({ configFiles: [config] }), runEslint: true, runOxlint: true },
			probe,
		);

		expect(decision).toStrictEqual({ reason: NON_HYBRID_WARNING, run: false });
		expect(probeCalls).toBe(0);
	});

	it("should run both engines when a fresh status is hybrid, without probing", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = temporaryDirectory(onTestFinished);
		fs.mkdirSync(path.join(directory, "node_modules"));
		linkTypescript(directory);
		const config = freshConfig(directory);
		writeHybridStatus(directory, true);

		let probeCalls = 0;
		function probe(): HybridStatus {
			probeCalls += 1;
			return { oxlint: false };
		}

		const decision = resolveOxlintRun(
			runContext(directory, { mutate: true }),
			{ files: repositoryFiles({ configFiles: [config] }), runEslint: true, runOxlint: true },
			probe,
		);

		expect(decision).toStrictEqual({ reason: undefined, run: true });
		expect(probeCalls).toBe(0);
	});

	it("should probe when the status is stale and persist the probe result", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = temporaryDirectory(onTestFinished);
		fs.mkdirSync(path.join(directory, "node_modules"));
		// Status first (older), then a newer config makes it stale.
		writeHybridStatus(directory, true);
		const config = path.join(directory, "eslint.config.ts");
		fs.writeFileSync(config, "export default []");
		setMtimeInFuture(config);

		let probeCalls = 0;
		function probe(): HybridStatus {
			probeCalls += 1;
			return { oxlint: false };
		}

		const decision = resolveOxlintRun(
			runContext(directory, { mutate: true }),
			{
				files: repositoryFiles({
					configFiles: [config],
					typeAware: [path.join(directory, "a.ts")],
				}),
				runEslint: true,
				runOxlint: true,
			},
			probe,
		);

		expect(probeCalls).toBe(1);
		expect(decision).toStrictEqual({ reason: NON_HYBRID_WARNING, run: false });
		expect(readHybridStatus(directory)).toStrictEqual({ oxlint: false });
	});

	it("should re-probe when a module the config imports changed after a non-hybrid status", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = temporaryDirectory(onTestFinished);
		fs.mkdirSync(path.join(directory, "node_modules"));
		linkTypescript(directory);

		// Hybrid mode is toggled in a module the config imports, not in the
		// config file itself.
		const config = path.join(directory, "eslint.config.ts");
		const toggle = path.join(directory, "hybrid.ts");
		fs.writeFileSync(config, 'import { oxlint } from "./hybrid";\nexport default [oxlint];\n');
		fs.writeFileSync(toggle, "export const oxlint = false;\n");
		setMtimeInPast(config);
		setMtimeInPast(toggle);
		writeHybridStatus(directory, false);

		// The user turns hybrid mode on. The config file itself is untouched.
		fs.writeFileSync(toggle, "export const oxlint = true;\n");
		setMtimeInFuture(toggle);

		let probeCalls = 0;
		function probe(): HybridStatus {
			probeCalls += 1;
			return { oxlint: true };
		}

		const decision = resolveOxlintRun(
			runContext(directory, { mutate: true }),
			{
				files: repositoryFiles({
					configFiles: [config],
					typeAware: [path.join(directory, "a.ts")],
				}),
				runEslint: true,
				runOxlint: true,
			},
			probe,
		);

		expect(probeCalls).toBe(1);
		expect(decision).toStrictEqual({ reason: undefined, run: true });
		expect(readHybridStatus(directory)).toStrictEqual({ oxlint: true });
	});

	it("should re-probe a fresh status when the config's imports cannot be discovered", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		// No typescript: the gate cannot see what the config imports, so a
		// fresh-looking status may hide a changed import.
		const directory = temporaryDirectory(onTestFinished);
		fs.mkdirSync(path.join(directory, "node_modules"));
		const config = freshConfig(directory);
		writeHybridStatus(directory, false);

		let probeCalls = 0;
		function probe(): HybridStatus {
			probeCalls += 1;
			return { oxlint: true };
		}

		const decision = resolveOxlintRun(
			runContext(directory, { mutate: true }),
			{
				files: repositoryFiles({
					configFiles: [config],
					typeAware: [path.join(directory, "a.ts")],
				}),
				runEslint: true,
				runOxlint: true,
			},
			probe,
		);

		expect(probeCalls).toBe(1);
		expect(decision).toStrictEqual({ reason: undefined, run: true });
	});

	it("should mark --print unverified when the config's imports cannot be discovered", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		fs.mkdirSync(path.join(directory, "node_modules"));
		const config = freshConfig(directory);
		writeHybridStatus(directory, false);

		const decision = resolveOxlintRun(
			runContext(directory, { mutate: false }),
			{ files: repositoryFiles({ configFiles: [config] }), runEslint: true, runOxlint: true },
			() => ({ oxlint: false }),
		);

		expect(decision).toStrictEqual({ reason: HYBRID_UNVERIFIED_NOTICE, run: true });
	});

	it("should fail open when the probe cannot determine the status", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		fs.mkdirSync(path.join(directory, "node_modules"));

		const decision = resolveOxlintRun(
			runContext(directory, { mutate: true }),
			{
				files: repositoryFiles({ typeAware: [path.join(directory, "a.ts")] }),
				runEslint: true,
				runOxlint: true,
			},
			() => {},
		);

		expect(decision).toStrictEqual({ reason: HYBRID_UNKNOWN_WARNING, run: true });
	});

	it("should skip the check for explicit single-tool runs", ({ expect, onTestFinished }) => {
		expect.assertions(3);

		const directory = temporaryDirectory(onTestFinished);
		let probeCalls = 0;
		function probe(): HybridStatus {
			probeCalls += 1;
			return { oxlint: false };
		}

		// --oxlint leaves runEslint false; --eslint leaves runOxlint false.
		const oxlintOnly = resolveOxlintRun(
			runContext(directory, { mutate: true }),
			{ files: repositoryFiles(), runEslint: false, runOxlint: true },
			probe,
		);
		const eslintOnly = resolveOxlintRun(
			runContext(directory, { mutate: true }),
			{ files: repositoryFiles(), runEslint: true, runOxlint: false },
			probe,
		);

		expect(oxlintOnly).toStrictEqual({ reason: undefined, run: true });
		expect(eslintOnly).toStrictEqual({ reason: undefined, run: false });
		expect(probeCalls).toBe(0);
	});

	it("should never probe or write for a read-only (--print) plan", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = temporaryDirectory(onTestFinished);
		fs.mkdirSync(path.join(directory, "node_modules"));
		const config = path.join(directory, "eslint.config.ts");
		fs.writeFileSync(config, "export default []");
		setMtimeInFuture(config);

		let probeCalls = 0;
		function probe(): HybridStatus {
			probeCalls += 1;
			return { oxlint: false };
		}

		const decision = resolveOxlintRun(
			runContext(directory, { mutate: false }),
			{
				files: repositoryFiles({
					configFiles: [config],
					typeAware: [path.join(directory, "a.ts")],
				}),
				runEslint: true,
				runOxlint: true,
			},
			probe,
		);

		// Stale status, but --print never probes: list oxlint, and say it is
		// unverified.
		expect(decision).toStrictEqual({ reason: HYBRID_UNVERIFIED_NOTICE, run: true });
		expect(probeCalls).toBe(0);
		expect(fs.existsSync(hybridStatusPath(directory))).toBe(false);
	});
});

describe("plan hybrid integration", () => {
	it("should drop the oxlint child for a fresh non-hybrid status", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = temporaryDirectory(onTestFinished);
		fs.mkdirSync(path.join(directory, "node_modules"));
		linkTypescript(directory);
		const config = path.join(directory, "eslint.config.ts");
		fs.writeFileSync(config, "export default []");
		fs.writeFileSync(path.join(directory, "a.ts"), "export const x = 1;\n");
		setMtimeInPast(config);
		writeHybridStatus(directory, false);

		const { commands, notice } = composeInDirectory([], directory, { mutate: true });

		expect(commands.some((command) => command.label === "oxc")).toBe(false);
		expect(notice).toContain(NON_HYBRID_WARNING);
	});
});

function captureStream(
	stream: NodeJS.WriteStream,
	onTestFinished: TestContext["onTestFinished"],
): () => string {
	const written: Array<string> = [];
	const spy = vi.spyOn(stream, "write").mockImplementation((chunk: unknown) => {
		written.push(String(chunk));
		return true;
	});
	onTestFinished(() => {
		spy.mockRestore();
	});

	return () => written.join("");
}

/**
 * Capture what the run writes to stdout, keeping it off the test output.
 *
 * @param onTestFinished - Restores stdout after the test.
 * @returns Reads what was written so far.
 */
function captureStdout(onTestFinished: TestContext["onTestFinished"]): () => string {
	return captureStream(process.stdout, onTestFinished);
}

/**
 * Capture what the run writes to stderr, keeping it off the test output.
 *
 * @param onTestFinished - Restores stderr after the test.
 * @returns Reads what was written so far.
 */
function captureStderr(onTestFinished: TestContext["onTestFinished"]): () => string {
	return captureStream(process.stderr, onTestFinished);
}

function writeFakeOxlint(directory: string, body: string): void {
	const name = "oxlint";
	const packageDirectory = path.join(directory, "node_modules", name);
	fs.mkdirSync(packageDirectory, { recursive: true });
	fs.writeFileSync(
		path.join(packageDirectory, "package.json"),
		JSON.stringify({ name, bin: { [name]: "bin.js" }, version: "0.0.0" }),
	);
	fs.writeFileSync(path.join(packageDirectory, "bin.js"), body);
}

describe("runLint type-aware backend check ordering", () => {
	it("should not error without a type-aware backend when the hybrid gate drops oxlint", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-pre-"));
		onTestFinished(() => {
			fs.rmSync(directory, { force: true, recursive: true });
		});
		fs.mkdirSync(path.join(directory, "node_modules"), { recursive: true });
		// A no-op ESLint so a degraded (oxlint-dropped) run completes. Neither
		// tsrs nor oxlint-tsgolint is installed in these temp dirs, so the
		// backend check sees none.
		writeFakeEslint(directory);
		// A fresh non-hybrid status drops oxlint, so no oxlint child carries
		// --type-aware and the check must not fire.
		writeHybridStatus(directory, false);

		const code = await runLint([], { cwd: directory, environment: {} });

		expect(code).toBe(0);
	});

	it("should still error for an explicit --oxlint run without a type-aware backend", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-pre-"));
		onTestFinished(() => {
			fs.rmSync(directory, { force: true, recursive: true });
		});

		await expect(runLint(["--oxlint"], { cwd: directory, environment: {} })).rejects.toThrow(
			/No type-aware oxlint backend is installed/,
		);
	});

	it("should print without erroring when no type-aware backend is installed", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-pre-"));
		const spy = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		onTestFinished(() => {
			spy.mockRestore();
			fs.rmSync(directory, { force: true, recursive: true });
		});
		const code = await runLint(["--print"], { cwd: directory, environment: {} });

		expect(code).toBe(0);

		// --print returns before the check, so it never throws even though
		// the composed oxlint child carries --type-aware.
		const printed = spy.mock.calls.map((call) => String(call[0])).join("");

		expect(printed).toContain(`oxlint ${oxlintThreads()} --type-aware`);
	});

	it("should print the notice when the hybrid gate drops oxlint", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-pre-"));
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		onTestFinished(() => {
			stdout.mockRestore();
			stderr.mockRestore();
			fs.rmSync(directory, { force: true, recursive: true });
		});
		fs.mkdirSync(path.join(directory, "node_modules"), { recursive: true });
		writeHybridStatus(directory, false);

		await runLint(["--print"], { cwd: directory, environment: {} });

		const printed = stdout.mock.calls.map((call) => String(call[0])).join("");
		const warned = stderr.mock.calls.map((call) => String(call[0])).join("");

		// The dropped child must be explained where you look for it.
		expect(printed).not.toContain("oxlint ");
		expect(warned).toContain(NON_HYBRID_WARNING);
	});

	it("should say when --print cannot confirm hybrid mode", async ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-pre-"));
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		onTestFinished(() => {
			stdout.mockRestore();
			stderr.mockRestore();
			fs.rmSync(directory, { force: true, recursive: true });
		});
		// No hybrid status yet: a real run would probe, --print does not.
		fs.mkdirSync(path.join(directory, "node_modules"), { recursive: true });

		await runLint(["--print"], { cwd: directory, environment: {} });

		const printed = stdout.mock.calls.map((call) => String(call[0])).join("");
		const warned = stderr.mock.calls.map((call) => String(call[0])).join("");

		// The oxlint line is a guess, so --print must say so: a real run may
		// drop the child after its probe.
		expect(printed).toContain("oxlint ");
		expect(warned).toMatch(/hybrid mode/);
	});
});

describe("runLint --fix", () => {
	/**
	 * A fixture whose engines are fakes that record what they were asked to
	 * lint, with a warm fast cache reporting a message on one file. The fake
	 * ESLint reports one `check` message on every file a check child lints, and
	 * one `fixed` message on every file the fix child lints.
	 *
	 * @param reported - Fixture-relative paths the cache reports a message on.
	 * @param onTestFinished - Registers the fixture's cleanup.
	 * @returns The fixture root and the log path.
	 */
	function fixFixture(
		reported: Array<string>,
		onTestFinished: TestContext["onTestFinished"],
	): { argvLog: string; directory: string } {
		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-fix-run-"));
		onTestFinished(() => {
			fs.rmSync(directory, { force: true, recursive: true });
		});
		fs.mkdirSync(path.join(directory, "node_modules"), { recursive: true });
		writeHybridStatus(directory, true);

		const argvLog = path.join(directory, "argv.log");
		const body =
			'const fs=require("node:fs");' +
			'const line=process.argv.slice(2).join(" ")+String.fromCharCode(10);' +
			`fs.appendFileSync(${JSON.stringify(argvLog)},line);` +
			"process.exit(0);";
		writeFakeOxlint(directory, body);
		writeFakeEslint(
			directory,
			`const { cacheLocation, concurrency, fix } = options;
			const entry = JSON.stringify({ cacheLocation, concurrency, fix, patterns });
			fs.appendFileSync(${JSON.stringify(argvLog)}, "eslint " + entry + String.fromCharCode(10));
			return patterns.map((filePath) => ({
				errorCount: 0, fatalErrorCount: 0, filePath, fixableErrorCount: 0,
				fixableWarningCount: 0, suppressedMessages: [], usedDeprecatedRules: [],
				warningCount: 1,
				messages: [{ column: 1, line: 1, message: "m", ruleId: fix ? "fixed" : "check", severity: 1 }],
			}));`,
		);

		const cacheFile = path.join(directory, keyedCacheFile(CACHE_FILE_FAST));
		const cache = fileEntryCache.createFromFile(cacheFile);
		for (const relative of reported) {
			const file = path.join(directory, relative);
			fs.writeFileSync(file, "export const value = 1;");
			cache.getFileDescriptor(file).meta.data = {
				results: { messages: [{ ruleId: "no-op" }] },
			};
		}

		cache.reconcile();
		return { argvLog, directory };
	}

	/**
	 * A tool bin that brackets a 200ms lifetime with a line in a shared log, so
	 * a child that overlapped another leaves its `start` inside that one's
	 * `start`/`end` pair.
	 *
	 * @param logPath - The log file every child appends to.
	 * @param name - The name the child logs itself under.
	 * @returns The bin source.
	 */
	function loggingBin(logPath: string, name: string): string {
		const log = JSON.stringify(logPath);
		return (
			'const fs=require("node:fs");' +
			`fs.appendFileSync(${log},"${name}:start\\n");` +
			`setTimeout(()=>{fs.appendFileSync(${log},"${name}:end\\n");process.exit(0);},200);`
		);
	}

	/**
	 * Every child argv line a run produced, in spawn order.
	 *
	 * @param argvLog - The log the fake bins append to.
	 * @returns The recorded argv lines.
	 */
	function spawnedArgv(argvLog: string): Array<string> {
		return fs.existsSync(argvLog)
			? fs.readFileSync(argvLog, "utf8").trim().split("\n").filter(Boolean)
			: [];
	}

	it("should spawn no fix child when the checks reported nothing", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const { argvLog, directory } = fixFixture([], onTestFinished);
		const stdout = captureStdout(onTestFinished);
		const code = await runLint(["--fix", "--no-oxlint-type-aware"], {
			cwd: directory,
			environment: {},
		});

		expect(code).toBe(0);
		// The machine budget may grant oxlint fewer threads than it planned.
		expect(spawnedArgv(argvLog).filter((line) => /--fix|"fix":true/.test(line))).toStrictEqual([
			expect.stringMatching(/^--threads \d+ --fix --no-error-on-unmatched-pattern \.$/),
		]);
		// With no fix child, the run prints the checks' report.
		expect(stdout()).toContain(".:1 check");
	});

	it("should hand the fix child only the files the checks reported", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(4);

		const { argvLog, directory } = fixFixture(["dirty.ts"], onTestFinished);
		const stdout = captureStdout(onTestFinished);
		const code = await runLint(["--fix", "--no-oxlint-type-aware"], {
			cwd: directory,
			environment: {},
		});
		const fixChild = spawnedArgv(argvLog).at(-1)!;

		expect(code).toBe(0);
		expect(JSON.parse(fixChild.slice("eslint ".length))).toStrictEqual({
			cacheLocation: keyedCacheFile(CACHE_FILE_DEFAULT),
			concurrency: "off",
			fix: true,
			patterns: [path.join(directory, "dirty.ts")],
		});
		// The fix child's report is the run's report; the checks' is dropped.
		expect(stdout()).toContain("dirty.ts:1 fixed");
		expect(stdout()).not.toContain(" check");
	});

	it("should fail on what the fix child still reports", async ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const { directory } = fixFixture(["dirty.ts"], onTestFinished);
		const stderr = captureStderr(onTestFinished);
		captureStdout(onTestFinished);
		const code = await runLint(
			["--fix", "--no-oxlint-type-aware", "--eslint-args", "--max-warnings 0"],
			{ cwd: directory, environment: {} },
		);

		expect(code).toBe(1);
		expect(stderr()).toContain("ESLint found too many warnings (maximum: 0).");
	});

	it("should run the oxlint child alone, before the ESLint checks", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-fix-order-"));
		onTestFinished(() => {
			fs.rmSync(directory, { force: true, recursive: true });
		});
		fs.mkdirSync(path.join(directory, "node_modules"), { recursive: true });
		writeHybridStatus(directory, true);

		const logPath = path.join(directory, "children.log");
		writeFakeOxlint(directory, loggingBin(logPath, "oxlint"));
		writeFakeEslint(
			directory,
			`fs.appendFileSync(${JSON.stringify(logPath)}, "eslint:start\\n");
			await new Promise((resolve) => setTimeout(resolve, 200));
			fs.appendFileSync(${JSON.stringify(logPath)}, "eslint:end\\n");`,
		);

		const code = await runLint(["--fix", "--no-oxlint-type-aware"], {
			cwd: directory,
			environment: {},
		});
		const lines = fs.readFileSync(logPath, "utf8").trim().split("\n");

		expect(code).toBe(0);

		// `oxlint --fix` rewrites the files the ESLint children are about to
		// read, so its whole lifetime precedes theirs. The checks that follow
		// are deliberately concurrent, which is why only this boundary is
		// asserted: an ESLint child starting inside oxlint's lifetime lands
		// between these two lines.
		expect(lines.slice(0, 2)).toStrictEqual(["oxlint:start", "oxlint:end"]);
	}, 20_000);
});

describe("target normalization", () => {
	it("should relativize an absolute target under cwd and match its files", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = temporaryDirectory(onTestFinished);
		fs.mkdirSync(path.join(directory, "src"));
		fs.writeFileSync(path.join(directory, "src", "a.ts"), "export const a = 1;\n");
		fs.writeFileSync(path.join(directory, "b.ts"), "export const b = 2;\n");

		const files = collectRepositoryFiles(directory, [path.join(directory, "src")]);

		expect(files.lintable.map((file) => path.basename(file))).toStrictEqual(["a.ts"]);
		expect(files.outsideCwdTargets).toStrictEqual([]);
	});

	it("should flag a relative target that escapes cwd", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		fs.writeFileSync(path.join(directory, "a.ts"), "export const a = 1;\n");

		const files = collectRepositoryFiles(directory, ["../sibling"]);

		expect(files.outsideCwdTargets).toStrictEqual(["../sibling"]);
	});

	it("should flag an absolute target outside cwd", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);
		const outside = temporaryDirectory(onTestFinished);

		const files = collectRepositoryFiles(directory, [outside]);

		expect(files.outsideCwdTargets).toStrictEqual([outside]);
	});

	it("should still treat './' and trailing slashes as match-all in-cwd targets", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(4);

		const directory = temporaryDirectory(onTestFinished);
		fs.mkdirSync(path.join(directory, "src"));
		fs.writeFileSync(path.join(directory, "src", "a.ts"), "export const a = 1;\n");

		const dot = collectRepositoryFiles(directory, ["./"]);
		const trailing = collectRepositoryFiles(directory, ["src/"]);

		expect(dot.lintable).toHaveLength(1);
		expect(dot.outsideCwdTargets).toStrictEqual([]);
		expect(trailing.lintable).toHaveLength(1);
		expect(trailing.outsideCwdTargets).toStrictEqual([]);
	});
});

describe("workspace root", () => {
	it("should return the nearest ancestor bearing a marker", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-ws-"));
		onTestFinished(() => {
			fs.rmSync(root, { force: true, recursive: true });
		});
		fs.writeFileSync(path.join(root, "pnpm-workspace.yaml"), "packages: []\n");
		const app = path.join(root, "packages", "app");
		fs.mkdirSync(app, { recursive: true });

		expect(findWorkspaceRoot(app)).toBe(root);
	});
});

describe("ancestor cache-bust collection", () => {
	it("should fold workspace-root bust files into a sub-package run", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-anc-"));
		onTestFinished(() => {
			fs.rmSync(root, { force: true, recursive: true });
		});
		fs.writeFileSync(path.join(root, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
		fs.writeFileSync(path.join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
		fs.writeFileSync(path.join(root, "tsconfig.json"), "{}");
		const app = path.join(root, "packages", "app");
		fs.mkdirSync(app, { recursive: true });
		fs.writeFileSync(path.join(app, "a.ts"), "export const a = 1;\n");

		const files = collectRepositoryFiles(app, ["."]);

		expect(files.bustFiles).toContain(path.join(root, "pnpm-lock.yaml"));
		expect(files.bustFiles).toContain(path.join(root, "tsconfig.json"));
	});

	it("should collect nothing extra when cwd is itself the workspace root", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const root = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-anc-"));
		onTestFinished(() => {
			fs.rmSync(root, { force: true, recursive: true });
		});
		fs.writeFileSync(path.join(root, "pnpm-workspace.yaml"), "packages: []\n");
		fs.writeFileSync(path.join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");

		const files = collectRepositoryFiles(root, ["."]);

		// The root lockfile comes from the in-cwd scan, not doubled by the
		// ancestor walk.
		const lockfiles = files.bustFiles.filter(
			(file) => path.basename(file) === "pnpm-lock.yaml",
		);

		expect(lockfiles).toHaveLength(1);
	});
});

describe("full-pass env hygiene", () => {
	it("should explicitly clear ESLINT_TYPE_AWARE for the full pass so an inherited value cannot leak", ({
		expect,
	}) => {
		expect.assertions(3);

		const command = composeEslintCommand(
			options({ typeAware: "full" }),
			baseContext({ eslintLabel: "eslint", typeAwareEnv: undefined }),
		);

		expect(Object.hasOwn(command.env, "ESLINT_TYPE_AWARE")).toBe(true);
		expect(command.env["ESLINT_TYPE_AWARE"]).toBeUndefined();

		// Merged over an inherited value, the undefined entry removes the key
		// (Node drops undefined env entries at spawn time).
		const merged: Record<string, string | undefined> = {
			ESLINT_TYPE_AWARE: "only",
			...command.env,
		};

		expect(merged["ESLINT_TYPE_AWARE"]).toBeUndefined();
	});

	it("should keep setting ESLINT_TYPE_AWARE for the fast and typed passes", ({ expect }) => {
		expect.assertions(2);

		expect(
			composeEslintCommand(options(), baseContext({ typeAwareEnv: "off" })).env,
		).toStrictEqual({
			ESLINT_TYPE_AWARE: "off",
			[HYBRID_STATUS_ENV]: "1",
		});
		expect(
			composeEslintCommand(options(), baseContext({ typeAwareEnv: "only" })).env,
		).toStrictEqual({
			ESLINT_TYPE_AWARE: "only",
			[HYBRID_STATUS_ENV]: "1",
		});
	});
});

describe("explicit --type-aware selection in CI", () => {
	it("should keep an explicit --type-aware=only pass in CI with the content cache strategy", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);

		expect(printLines(["--type-aware=only"], directory, { CI: "true" })).toStrictEqual([
			`oxlint ${oxlintThreads(true)} --type-aware --no-error-on-unmatched-pattern .`,
			`ESLINT_TYPE_AWARE=only ISENTINEL_WRITE_HYBRID_STATUS=1 ${TEST_HEAP} eslint --cache --cache-location ${keyedCacheFile(CACHE_FILE_TYPE_AWARE, { CI: "true" })} ` +
				"--no-warn-ignored --concurrency off --cache-strategy content --report-unused-disable-directives-severity warn .",
		]);
	});

	it("should keep an explicit --type-aware=off pass in CI", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = temporaryDirectory(onTestFinished);

		expect(printLines(["--type-aware=off"], directory, { CI: "true" })).toStrictEqual([
			`oxlint ${oxlintThreads(true)} --no-error-on-unmatched-pattern .`,
			`ESLINT_TYPE_AWARE=off ISENTINEL_WRITE_HYBRID_STATUS=1 eslint --cache --cache-location ${keyedCacheFile(CACHE_FILE_FAST, { CI: "true" })} ` +
				"--no-warn-ignored --concurrency off --cache-strategy content --report-unused-disable-directives-severity warn .",
		]);
	});
});

describe("bust-before-size ordering", () => {
	it("should sweep a stale cache before sizing its pass so the pass is not under-provisioned", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = temporaryDirectory(onTestFinished);
		const sources = ["a.ts", "b.ts", "c.ts"].map((name) => path.join(directory, name));
		for (const source of sources) {
			fs.writeFileSync(source, "export const x = 1;\n");
		}

		const configFile = path.join(directory, "eslint.config.ts");
		fs.writeFileSync(configFile, "export default []");

		// The real cache the fast pass reads: keyed, in the state directory.
		// Every source has an up-to-date entry, so read as-is it reports only
		// the uncached config file as dirty.
		const environment = { FAST_FILES_PER_WORKER: "1", LINT_MAX_WORKERS: "8" };
		const fastCache = path.join(directory, keyedCacheFile(CACHE_FILE_FAST, environment));
		seedFileCache(fastCache, sources);

		// The config edit is newer than the cache, so the cache is stale and
		// every file re-lints.
		const now = Date.now() / 1000;
		fs.utimesSync(fastCache, now - 120, now - 120);
		fs.utimesSync(configFile, now - 60, now - 60);

		const { commands } = composeInDirectory([], directory, { environment, mutate: true });

		// The sweep runs before any pass is sized, so the fast pass counts all
		// four lintable files dirty => four workers at one file per worker. A
		// pass sized from the stale cache before the sweep sees one dirty file
		// and sizes to "off".
		expect(concurrencyArgument(commands, "fast")).toBe("4");
		expect(fs.existsSync(fastCache)).toBe(false);
	});
});

describe(parseHybridPrintConfig, () => {
	it("should read the marker through leading log noise", ({ expect }) => {
		expect.assertions(2);

		expect(
			parseHybridPrintConfig('startup log\n{"settings":{"isentinel/oxlint":true}}'),
		).toStrictEqual({ oxlint: true });
		expect(parseHybridPrintConfig('noise {"settings":{}} trailing')).toStrictEqual({
			oxlint: false,
		});
	});

	it("should return undefined when there is no JSON object", ({ expect }) => {
		expect.assertions(2);

		expect(parseHybridPrintConfig("not json at all")).toBeUndefined();
		expect(parseHybridPrintConfig("")).toBeUndefined();
	});
});
