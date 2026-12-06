// cspell:words unconfigured lintable
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "vitest";
import { describe, it } from "vitest";

import { normalizePath } from "../src/lint-cli/lib/cache/entries.ts";
import type { RunContext } from "../src/lint-cli/lib/context.ts";
import type { IgnoredPayload } from "../src/lint-cli/lib/files/ignored-predicate.ts";
import {
	ignoredStatePath,
	resolveIgnoredFiles,
	resolveIgnoredFilesExact,
} from "../src/lint-cli/lib/files/ignored.ts";
import { readState } from "../src/lint-cli/lib/state.ts";

/** The config-variant key these fixtures store their ignore set under. */
const KEY = "ignored-test";

/** The config hash these fixtures memoise against; its value never matters. */
const HASH = "config-hash";

/**
 * A config whose ignore patterns are plain globs, so the helper can hand the
 * runner the patterns themselves. `.mjs` so ESLint loads it without a
 * TypeScript loader in the fixture's bare `node_modules`.
 *
 * The third entry is the one that has to survive serialization intact:
 * `ignores` beside another key only excludes files from *that* config, so
 * `src/b.ts` is still linted. Carrying it over as a bare `{ignores}` would
 * silently promote it into a global ignore.
 */
const GLOB_CONFIG =
	'export default [{ files: ["**/*.{ts,mjs}"], rules: {} }, { ignores: ["generated/**"] }, ' +
	'{ ignores: ["src/b.ts"], rules: {} }];\n';

/**
 * The same config with a *function* matcher, which cannot cross a process
 * boundary — the case that has to degrade to per-target answers.
 */
const FUNCTION_CONFIG =
	'export default [{ files: ["**/*.{ts,mjs}"], rules: {} }, ' +
	"{ ignores: [filePath => filePath.endsWith('.generated.ts')] }];\n";

function createFixture(config: string, onTestFinished: TestContext["onTestFinished"]): string {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lint-cli-ignored-"));

	onTestFinished(() => {
		fs.rmSync(directory, { force: true, recursive: true });
	});

	fs.writeFileSync(path.join(directory, "eslint.config.mjs"), config);
	fs.mkdirSync(path.join(directory, "src"));
	fs.writeFileSync(path.join(directory, "src/a.ts"), "export const a = 1;\n");

	return fs.realpathSync(directory);
}

/**
 * A run against a fixture, pinned to {@link KEY}. Built literally rather than
 * through `resolveRunContext` so the variant key stays a fixed, readable name
 * instead of an environment-derived digest.
 *
 * @param directory - The fixture project root.
 * @param mutate - Whether the run may spawn the helper and write state.
 * @returns The run context.
 */
function runFor(directory: string, mutate: boolean): RunContext {
	return { key: KEY, ci: false, cwd: directory, environment: {}, mutate };
}

function resolve(directory: string, targets: Array<string>, mutate: boolean): ReadonlySet<string> {
	return resolveIgnoredFiles(
		runFor(directory, mutate),
		HASH,
		targets.map((target) => path.join(directory, target)),
	);
}

/**
 * Resolve the way a real run does: the helper may spawn, state may be written.
 *
 * @param directory - The fixture project root.
 * @param targets - Fixture-relative target paths.
 * @returns The ignored set.
 */
function resolveAndStore(directory: string, targets: Array<string>): ReadonlySet<string> {
	return resolve(directory, targets, true);
}

/**
 * Resolve the way `--print` does. This never spawns the helper and never
 * writes, so anything it classifies came from what is already stored.
 *
 * @param directory - The fixture project root.
 * @param targets - Fixture-relative target paths.
 * @returns The ignored set.
 */
function resolveReadOnly(directory: string, targets: Array<string>): ReadonlySet<string> {
	return resolve(directory, targets, false);
}

function has(ignored: ReadonlySet<string>, directory: string, relative: string): boolean {
	return ignored.has(normalizePath(path.join(directory, relative)));
}

function storedMode(directory: string): string | undefined {
	return readState<{ payload: IgnoredPayload }>(ignoredStatePath(runFor(directory, false)))
		?.payload.mode;
}

describe("resolveIgnoredFiles", () => {
	it("should classify files added after the set was stored, without re-spawning", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(4);

		const directory = createFixture(GLOB_CONFIG, onTestFinished);

		expect(has(resolveAndStore(directory, ["src/a.ts"]), directory, "src/a.ts")).toBe(false);
		expect(storedMode(directory)).toBe("predicate");

		const second = resolveReadOnly(directory, ["src/a.ts", "generated/b.ts"]);

		expect(has(second, directory, "generated/b.ts")).toBe(true);
		expect(has(second, directory, "src/a.ts")).toBe(false);
	});

	it("should keep a config's own ignores from becoming a global ignore", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = createFixture(GLOB_CONFIG, onTestFinished);
		// `src/b.ts` is ignored *by one config*, which only excludes it from
		// that config's rules. ESLint still lints it.
		const ignored = resolveAndStore(directory, ["src/a.ts", "src/b.ts"]);

		expect(has(ignored, directory, "src/b.ts")).toBe(false);
	});

	it("should treat a file no config matches as ignored", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = createFixture(GLOB_CONFIG, onTestFinished);
		// `getConfigStatus` calls this "unconfigured" rather than "ignored",
		// but ESLint declines to lint it either way, so it must not count as
		// dirty.
		const ignored = resolveAndStore(directory, ["src/a.ts", "notes.txt"]);

		expect(has(ignored, directory, "notes.txt")).toBe(true);
	});

	it("should fall back to per-target answers when a matcher is a function", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(4);

		const directory = createFixture(FUNCTION_CONFIG, onTestFinished);
		const ignored = resolveAndStore(directory, ["src/a.ts", "src/b.generated.ts"]);

		expect(storedMode(directory)).toBe("answers");
		expect(has(ignored, directory, "src/b.generated.ts")).toBe(true);
		expect(has(ignored, directory, "src/a.ts")).toBe(false);

		// The residual the answers payload keeps: a file it was never asked
		// about reads as not-ignored rather than being matched.
		const later = resolveReadOnly(directory, ["src/c.generated.ts"]);

		expect(has(later, directory, "src/c.generated.ts")).toBe(false);
	});

	it("should report nothing when the stored hash does not match and the run may not mutate", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = createFixture(GLOB_CONFIG, onTestFinished);
		const ignored = resolveReadOnly(directory, ["generated/b.ts"]);

		expect(ignored.size).toBe(0);
		expect(storedMode(directory)).toBeUndefined();
	});
});

/**
 * Every config ignored: what a re-spawned helper would answer once swapped in.
 */
const IGNORE_ALL_CONFIG = 'export default [{ ignores: ["**/*"] }];\n';

function touch(directory: string, relatives: Array<string>): void {
	for (const relative of relatives) {
		const file = path.join(directory, relative);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, "export {};\n");
	}
}

function resolveExact(
	directory: string,
	targets: Array<string>,
	{ cache = true, mutate = true }: { cache?: boolean; mutate?: boolean } = {},
): ReadonlySet<string> | undefined {
	return resolveIgnoredFilesExact(
		runFor(directory, mutate),
		cache ? HASH : undefined,
		targets.map((target) => path.join(directory, target)),
	);
}

function storedCount(directory: string): number | undefined {
	const stored = readState<{ classified: { ignored: Array<string>; linted: Array<string> } }>(
		ignoredStatePath(runFor(directory, false)),
	);
	return stored === undefined
		? undefined
		: stored.classified.ignored.length + stored.classified.linted.length;
}

/**
 * Swap the config for one that ignores everything. The memo key stays the
 * same, so any answer that changes after this came from a re-spawned helper.
 *
 * @param directory - The fixture project root.
 */
function poisonConfig(directory: string): void {
	fs.writeFileSync(path.join(directory, "eslint.config.mjs"), IGNORE_ALL_CONFIG);
}

describe("resolveIgnoredFilesExact", () => {
	it("should re-ask when a stored answers payload does not cover the targets", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const directory = createFixture(FUNCTION_CONFIG, onTestFinished);
		touch(directory, ["src/c.generated.ts"]);
		resolveAndStore(directory, ["src/a.ts"]);

		expect(storedMode(directory)).toBe("answers");

		// A non-exact run guesses the unknown file is linted; the guess must
		// not be stored as an answer.
		resolveAndStore(directory, ["src/a.ts", "src/c.generated.ts"]);
		const exact = resolveExact(directory, ["src/a.ts", "src/c.generated.ts"]);

		expect(has(exact!, directory, "src/c.generated.ts")).toBe(true);
		expect(has(exact!, directory, "src/a.ts")).toBe(false);
	});

	it("should store its answer when the run may mutate", ({ expect, onTestFinished }) => {
		expect.assertions(3);

		const directory = createFixture(GLOB_CONFIG, onTestFinished);
		touch(directory, ["generated/b.ts"]);
		const ignored = resolveExact(directory, ["src/a.ts", "generated/b.ts"]);

		expect(has(ignored!, directory, "generated/b.ts")).toBe(true);
		expect(storedMode(directory)).toBe("predicate");
		expect(storedCount(directory)).toBe(2);
	});

	it("should answer without storing when the run may not mutate", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = createFixture(GLOB_CONFIG, onTestFinished);
		touch(directory, ["generated/b.ts"]);
		const ignored = resolveExact(directory, ["src/a.ts", "generated/b.ts"], {
			mutate: false,
		});

		expect(has(ignored!, directory, "generated/b.ts")).toBe(true);
		expect(storedMode(directory)).toBeUndefined();
	});

	it("should answer without a config hash (--no-cache) and store nothing", ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = createFixture(GLOB_CONFIG, onTestFinished);
		touch(directory, ["generated/b.ts"]);
		const ignored = resolveExact(directory, ["src/a.ts", "generated/b.ts"], {
			cache: false,
		});

		expect(has(ignored!, directory, "generated/b.ts")).toBe(true);
		expect(storedMode(directory)).toBeUndefined();
	});

	it.for([
		["patterns", GLOB_CONFIG],
		["answers", FUNCTION_CONFIG],
	] as const)(
		"should keep the whole-tree classification across a lintable-only run (%s)",
		([, config], { expect, onTestFinished }) => {
			expect.assertions(3);

			const directory = createFixture(config, onTestFinished);
			const whole = ["src/a.ts", "src/b.generated.ts", "README.md", "styles.css"];
			touch(directory, whole.slice(1));
			const first = resolveExact(directory, whole);

			// Lintable-only and partial runs see fewer targets.
			resolveAndStore(directory, ["src/a.ts"]);
			resolveExact(directory, ["src/a.ts", "README.md"]);

			expect(storedCount(directory)).toBe(whole.length);

			poisonConfig(directory);
			const again = resolveExact(directory, whole);

			// The same answer, so no helper re-spawned against the new config.
			expect([...again!].toSorted()).toStrictEqual([...first!].toSorted());
			expect(has(again!, directory, "src/a.ts")).toBe(false);
		},
	);

	it("should prune entries for deleted files when it stores", ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = createFixture(GLOB_CONFIG, onTestFinished);
		touch(directory, ["src/gone.ts"]);
		resolveExact(directory, ["src/a.ts", "src/gone.ts"]);
		fs.rmSync(path.join(directory, "src/gone.ts"));
		touch(directory, ["src/new.ts"]);
		resolveExact(directory, ["src/a.ts", "src/new.ts"]);

		expect(storedCount(directory)).toBe(2);
	});
});
