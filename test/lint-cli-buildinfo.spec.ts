// cspell:words tsbuildinfo tsgate typeaware buildinfo mojibake unparseable
import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { TestContext } from "vitest";
import { describe, it } from "vitest";

import { isRecord, isStringArray } from "../src/guards.ts";

/** The A/B child (see `test/buildinfo-child.ts`). */
const CHILD = fileURLToPath(new URL("./buildinfo-child.ts", import.meta.url));

/**
 * Run the child on a fixture.
 *
 * @param directory - The fixture project root.
 * @param outFile - Where the child writes its answer.
 * @rejects With the child's stderr when it fails.
 */
async function runChild(directory: string, outFile: string): Promise<void> {
	return new Promise((resolve, reject) => {
		execFile(
			process.execPath,
			[CHILD, directory, outFile],
			{ cwd: directory },
			(error, _stdout, stderr) => {
				if (error === null) {
					resolve();
				} else {
					reject(new Error(`buildinfo child failed: ${stderr}`, { cause: error }));
				}
			},
		);
	});
}

/** Where every state file the runner writes lands inside a fixture. */
const STATE_DIRECTORY = "node_modules/.cache/isentinel-lint";

/** An mtime far enough in the past that no write could reproduce it. */
const ANCIENT_SECONDS = 1_000_000_000;

/** The answer the child reports for one builder pass. */
interface ChildResult {
	/** Project-relative posix paths the pass reported affected. */
	affected?: Array<string> | undefined;
	/** Whether the pass established initial state. */
	firstRun?: boolean | undefined;
	/** True when the builder path was skipped entirely. */
	skipped: boolean;
}

/** A fixture's file tree, keyed by project-relative path. */
type Tree = Record<string, string>;

// Every fixture names its lib: the es2020 default pulls in the DOM types,
// which each child would parse again.
const TSCONFIG = JSON.stringify({
	compilerOptions: { lib: ["es2020"], module: "commonjs", strict: true, target: "es2020" },
	include: ["src"],
});

/** The same config widened to a second root directory. */
const WIDE_TSCONFIG = JSON.stringify({
	compilerOptions: { lib: ["es2020"], module: "commonjs", strict: true, target: "es2020" },
	include: ["src", "extra"],
});

/** `src/a.ts` as the chain fixture ships it. */
const ORIGINAL_A = "export function a() { return 1; }\n";

/** An edit to `src/a.ts` that changes its inferred return type. */
const RESHAPED_A = "export function a() { return 'text'; }\n";

/**
 * The chain fixture: `c` imports `b` imports `a`, with inferred return types.
 */
const CHAIN: Tree = {
	"package.json": JSON.stringify({ name: "fixture", version: "0.0.0" }),
	"src/a.ts": ORIGINAL_A,
	"src/b.ts": "import { a } from './a';\nexport function b() { return a(); }\n",
	"src/c.ts": "import { b } from './b';\nexport function c() { return b(); }\n",
	"tsconfig.json": TSCONFIG,
};

/** A workspace whose sibling package is linked from the root. */
const WORKSPACE: Tree = {
	"package.json": JSON.stringify({
		name: "fixture",
		dependencies: { sibling: "workspace:*" },
		version: "0.0.0",
	}),
	"packages/sibling/index.d.ts": "export declare function sibling(): number;\n",
	"packages/sibling/package.json": JSON.stringify({
		name: "sibling",
		types: "index.d.ts",
		version: "1.0.0",
	}),
	"pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
	"pnpm-workspace.yaml": "packages:\n  - packages/*\n",
	"src/a.ts": ORIGINAL_A,
	"tsconfig.json": TSCONFIG,
};

/** A byte-order mark, which `ts.sys.readFile` strips and `fs` does not. */
const BOM = "\u{FEFF}";

/** A fixture whose sources are stored in encodings `fs` would mangle. */
const ENCODED: Tree = {
	"package.json": JSON.stringify({ name: "fixture", version: "0.0.0" }),
	"src/bom.ts": `${BOM}export function bom() { return 1; }\n`,
	"tsconfig.json": TSCONFIG,
};

/** A solution-style entry config whose files all live behind references. */
const SOLUTION: Tree = {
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
	"package.json": JSON.stringify({ name: "fixture", version: "0.0.0" }),
	"src/a.ts": ORIGINAL_A,
	"tsconfig.json": JSON.stringify({
		files: [],
		include: [],
		references: [{ path: "./tsconfig.lib.json" }, { path: "./app" }],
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

/** One A/B scenario: what the tree starts as, and what happens to it. */
interface Scenario {
	/** The scenario's mutation, applied after both sides are warm. */
	mutate: (directory: string) => Promise<void> | void;
	/** Extra setup applied before warming, for content a `Tree` cannot hold. */
	prepare?: (directory: string) => void;
	/** The fixture's files. */
	tree: Tree;
	/** Whether to establish builder state first. Defaults to true. */
	warm?: boolean;
}

/** What one A/B comparison observed. */
interface Comparison {
	/** The answer from the run forced down the builder path. */
	builder: ChildResult;
	/** The answer from the run allowed to take the fast path. */
	fast: ChildResult;
	/** Whether the fast side actually short-circuited. */
	fastPath: boolean;
}

/**
 * Write a file, creating its directory.
 *
 * @param absolute - The absolute file path.
 * @param content - The content to write.
 */
function writeFile(absolute: string, content: string): void {
	fs.mkdirSync(path.dirname(absolute), { recursive: true });
	fs.writeFileSync(absolute, content);
}

/**
 * Write out a fixture project with its own resolvable `typescript`.
 *
 * @param tree - The files to write, keyed by project-relative path.
 * @param onTestFinished - Registers the fixture's cleanup.
 * @returns The absolute project root.
 */
function createFixture(tree: Tree, onTestFinished: TestContext["onTestFinished"]): string {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "buildinfo-fx-"));

	onTestFinished(() => {
		fs.rmSync(directory, { force: true, recursive: true });
	});

	const typescriptDirectory = path.dirname(
		createRequire(import.meta.url).resolve("typescript/package.json"),
	);
	fs.mkdirSync(path.join(directory, "node_modules"), { recursive: true });
	fs.symlinkSync(
		fs.realpathSync(typescriptDirectory),
		path.join(directory, "node_modules", "typescript"),
		"junction",
	);

	for (const [relative, content] of Object.entries(tree)) {
		writeFile(path.join(directory, relative), content);
	}

	return directory;
}

/**
 * Read a JSON file as a record, or an empty one when it holds anything else.
 *
 * @param file - The absolute file path.
 * @returns The parsed object.
 */
function readJson(file: string): Record<string, unknown> {
	const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
	return isRecord(parsed) ? parsed : {};
}

/**
 * Run one builder pass against a fixture, in a process of its own.
 *
 * @param directory - The fixture project root.
 * @returns The pass's answer.
 * @rejects When the child fails.
 */
async function runPass(directory: string): Promise<ChildResult> {
	const outFile = path.join(os.tmpdir(), `buildinfo-ab-${process.pid}-${Math.random()}.json`);
	try {
		await runChild(directory, outFile);

		const { affected, firstRun, skipped } = readJson(outFile);
		return {
			affected: isStringArray(affected) ? affected : undefined,
			firstRun: typeof firstRun === "boolean" ? firstRun : undefined,
			skipped: skipped === true,
		};
	} finally {
		fs.rmSync(outFile, { force: true });
	}
}

/**
 * Every state file of one kind a fixture holds.
 *
 * @param directory - The fixture project root.
 * @param prefix - The state-file name prefix (`tsbuildinfo` or `tsgate`).
 * @returns Absolute paths, empty when the state directory is absent.
 */
function stateFiles(directory: string, prefix: string): Array<string> {
	const stateDirectory = path.join(directory, STATE_DIRECTORY);
	if (!fs.existsSync(stateDirectory)) {
		return [];
	}

	return fs
		.readdirSync(stateDirectory)
		.filter((name) => name.startsWith(`${prefix}-`))
		.map((name) => path.join(stateDirectory, name));
}

/**
 * Backdate every gate file so a later write is detectable by mtime alone. The
 * fast path never writes the gate and the builder path always does, which makes
 * this the one observable that says which path a run took.
 *
 * @param directory - The fixture project root.
 */
function backdateGates(directory: string): void {
	for (const file of stateFiles(directory, "tsgate")) {
		fs.utimesSync(file, ANCIENT_SECONDS, ANCIENT_SECONDS);
	}
}

/**
 * Whether every gate file still carries its backdated mtime — that is, whether
 * the run took the fast path for every project.
 *
 * @param directory - The fixture project root.
 * @returns True when no gate was rewritten.
 */
function tookFastPath(directory: string): boolean {
	const gates = stateFiles(directory, "tsgate");
	return (
		gates.length > 0 &&
		gates.every((file) => Math.round(fs.statSync(file).mtimeMs / 1000) === ANCIENT_SECONDS)
	);
}

/**
 * Compare the fast path against the real builder on the same scenario.
 *
 * Both sides get their own fixture, warmed identically, and the same mutation.
 * The builder side then loses its gate files, which is the one thing that
 * forces `isBuildInfoUnchanged` to decline without perturbing the buildinfo
 * the two sides are being compared over.
 *
 * @param scenario - The tree, its setup and its mutation.
 * @param onTestFinished - Registers the fixtures' cleanup.
 * @returns The two answers plus whether the fast side short-circuited.
 */
async function compare(
	{ mutate, prepare, tree, warm = true }: Scenario,
	onTestFinished: TestContext["onTestFinished"],
): Promise<Comparison> {
	const builderDirectory = createFixture(tree, onTestFinished);
	const fastDirectory = createFixture(tree, onTestFinished);

	// The two fixtures share nothing, so they warm in parallel.
	await Promise.all(
		[builderDirectory, fastDirectory].map(async (directory) => {
			prepare?.(directory);
			if (warm) {
				await runPass(directory);
			}

			await mutate(directory);
		}),
	);

	for (const file of stateFiles(builderDirectory, "tsgate")) {
		fs.rmSync(file, { force: true });
	}

	backdateGates(fastDirectory);
	const [builder, fast] = await Promise.all([runPass(builderDirectory), runPass(fastDirectory)]);

	return { builder, fast, fastPath: tookFastPath(fastDirectory) };
}

/** A mutation that changes nothing. */
function unchanged(): void {
	// The warm-untouched scenario mutates nothing by design.
}

/**
 * Bump a file's mtime without changing its content.
 *
 * @param file - The absolute file path.
 */
function touch(file: string): void {
	const future = Date.now() / 1000 + 60;
	fs.utimesSync(file, future, future);
}

describe.concurrent("buildinfo fast path", () => {
	it("should agree with the builder on a warm, untouched tree", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const { builder, fast, fastPath } = await compare(
			{ mutate: unchanged, tree: CHAIN },
			onTestFinished,
		);

		expect(fast).toStrictEqual(builder);
		expect(fast.affected).toStrictEqual([]);
		expect(fastPath).toBe(true);
	});

	it("should agree with the builder when an mtime moved but the content did not", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const { builder, fast, fastPath } = await compare(
			{
				mutate: (directory) => {
					touch(path.join(directory, "src/a.ts"));
				},
				tree: CHAIN,
			},
			onTestFinished,
		);

		expect(fast).toStrictEqual(builder);
		expect(fast.affected).toStrictEqual([]);
		// Content-addressed, so a pure mtime bump must not cost a builder pass.
		expect(fastPath).toBe(true);
	});

	it("should agree with the builder on a real content change", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const { builder, fast, fastPath } = await compare(
			{
				mutate: (directory) => {
					writeFile(path.join(directory, "src/a.ts"), RESHAPED_A);
				},
				tree: CHAIN,
			},
			onTestFinished,
		);

		expect(fast).toStrictEqual(builder);
		expect(fast.affected).toStrictEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
		expect(fastPath).toBe(false);
	});

	it("should agree with the builder once that change has been persisted", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const { builder, fast, fastPath } = await compare(
			{
				mutate: async (directory) => {
					writeFile(path.join(directory, "src/a.ts"), RESHAPED_A);
					await runPass(directory);
				},
				tree: CHAIN,
			},
			onTestFinished,
		);

		expect(fast).toStrictEqual(builder);
		expect(fast.affected).toStrictEqual([]);
		expect(fastPath).toBe(true);
	});

	it("should agree with the builder when the tree is restored under a moved buildinfo", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		// The buildinfo ends up describing the *edited* text while the tree holds
		// the original: a file that reads as unchanged by mtime and as changed by
		// content, in the direction only the fast path could miss.
		const { builder, fast, fastPath } = await compare(
			{
				mutate: async (directory) => {
					const fileA = path.join(directory, "src/a.ts");
					writeFile(fileA, RESHAPED_A);
					await runPass(directory);
					writeFile(fileA, ORIGINAL_A);
				},
				tree: CHAIN,
			},
			onTestFinished,
		);

		expect(fast).toStrictEqual(builder);
		expect(fast.affected).toStrictEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
		expect(fastPath).toBe(false);
	});

	it("should agree with the builder on a first run", async ({ expect, onTestFinished }) => {
		expect.assertions(3);

		const { builder, fast, fastPath } = await compare(
			{
				mutate: unchanged,
				tree: CHAIN,
				warm: false,
			},
			onTestFinished,
		);

		expect(fast).toStrictEqual(builder);
		expect(fast.firstRun).toBe(true);
		expect(fastPath).toBe(false);
	});

	it("should agree with the builder on a corrupt buildinfo", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(4);

		// Corrupt to a fixed unparseable prefix rather than by slicing the real
		// file: how far into a buildinfo a byte offset lands depends on the path
		// lengths baked into it, which differ per platform (a fixture whose
		// `typescript` resolves onto another drive stores absolute names, not
		// relative ones). A length-derived cut therefore corrupts fatally on one
		// OS and harmlessly on another.
		let corrupted = 0;

		const { builder, fast } = await compare(
			{
				mutate: (directory) => {
					for (const file of stateFiles(directory, "tsbuildinfo")) {
						fs.writeFileSync(file, '{"version":');
						corrupted += 1;
					}
				},
				tree: CHAIN,
			},
			onTestFinished,
		);

		// Both sides must actually have been corrupted; a mutation that silently
		// matched no state file would make the assertions below pass for the
		// wrong reason.
		expect(corrupted).toBe(2);

		// The fast path declines, and the builder recovers: `getBuildInfo` reads
		// an unparseable file as "no prior state" by design, so the run rebuilds
		// and reports every file rather than degrading to a skipped pass. Pinned
		// because a skipped pass silently disables type-aware invalidation, and
		// nothing downstream would notice.
		expect(fast).toStrictEqual(builder);
		expect(fast.skipped).toBe(false);
		expect(fast.affected).toStrictEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
	});

	it("should agree with the builder after a TypeScript version bump", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const { builder, fast, fastPath } = await compare(
			{
				mutate: (directory) => {
					for (const file of stateFiles(directory, "tsbuildinfo")) {
						fs.writeFileSync(
							file,
							JSON.stringify({ ...readJson(file), version: "0.0.0" }),
						);
					}
				},
				tree: CHAIN,
			},
			onTestFinished,
		);

		expect(fast).toStrictEqual(builder);
		expect(fastPath).toBe(false);
	});
});

describe.concurrent("buildinfo fast path root drift", () => {
	it("should agree with the builder when a tsconfig include gains a root", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const { builder, fast, fastPath } = await compare(
			{
				mutate: (directory) => {
					writeFile(path.join(directory, "tsconfig.json"), WIDE_TSCONFIG);
				},
				tree: { ...CHAIN, "extra/d.ts": "export function d() { return 4; }\n" },
			},
			onTestFinished,
		);

		expect(fast).toStrictEqual(builder);
		expect(fast.affected).toStrictEqual(["extra/d.ts"]);
		expect(fastPath).toBe(false);
	});

	it("should agree with the builder when a tsconfig include loses a root", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const { builder, fast, fastPath } = await compare(
			{
				mutate: (directory) => {
					writeFile(path.join(directory, "tsconfig.json"), TSCONFIG);
				},
				tree: {
					...CHAIN,
					"extra/d.ts": "export function d() { return 4; }\n",
					"tsconfig.json": WIDE_TSCONFIG,
				},
			},
			onTestFinished,
		);

		// A root only ever leaving the set is the direction a one-way membership
		// check would pass, which is why the comparison runs both ways.
		expect(fast).toStrictEqual(builder);
		expect(fastPath).toBe(false);
	});

	it("should agree with the builder when a root file is deleted", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const { builder, fast, fastPath } = await compare(
			{
				mutate: (directory) => {
					fs.rmSync(path.join(directory, "src/lonely.ts"));
				},
				tree: {
					"package.json": JSON.stringify({ name: "fixture", version: "0.0.0" }),
					"src/a.ts": ORIGINAL_A,
					"src/lonely.ts": "export function lonely() { return 2; }\n",
					"tsconfig.json": TSCONFIG,
				},
			},
			onTestFinished,
		);

		expect(fast).toStrictEqual(builder);
		expect(fastPath).toBe(false);
	});

	it("should agree with the builder when a node_modules declaration is deleted", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const { builder, fast, fastPath } = await compare(
			{
				mutate: (directory) => {
					fs.rmSync(path.join(directory, "node_modules/dep/index.d.ts"));
				},
				tree: {
					"node_modules/dep/index.d.ts": "export declare function dep(): number;\n",
					"node_modules/dep/package.json": JSON.stringify({
						name: "dep",
						types: "index.d.ts",
						version: "1.0.0",
					}),
					"package.json": JSON.stringify({ name: "fixture", version: "0.0.0" }),
					"src/a.ts":
						"import { dep } from 'dep';\nexport function a() { return dep(); }\n",
					"tsconfig.json": TSCONFIG,
				},
			},
			onTestFinished,
		);

		// A deleted dependency declaration is a mismatch to find, never a throw.
		expect(fast).toStrictEqual(builder);
		expect(fastPath).toBe(false);
	});
});

describe.concurrent("buildinfo fast path resolution gate", () => {
	it("should fall through when only the lockfile moved", async ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const { builder, fast, fastPath } = await compare(
			{
				mutate: (directory) => {
					writeFile(
						path.join(directory, "pnpm-lock.yaml"),
						"lockfileVersion: '9.0'\nimporters:\n  .: {}\n",
					);
				},
				tree: WORKSPACE,
			},
			onTestFinished,
		);

		// Nothing in the tree changed, so both answers are empty — but the fast
		// path must not be the one that says so: a dependency swap leaves every
		// retained store path hashing clean, and only the lockfile records it.
		expect(fast).toStrictEqual(builder);
		expect(fastPath).toBe(false);
	});

	it("should fall through when the package type flips", async ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const { builder, fast, fastPath } = await compare(
			{
				mutate: (directory) => {
					writeFile(
						path.join(directory, "package.json"),
						JSON.stringify({
							name: "fixture",
							dependencies: { sibling: "workspace:*" },
							type: "module",
							version: "0.0.0",
						}),
					);
				},
				tree: WORKSPACE,
			},
			onTestFinished,
		);

		// `type` decides every file's `impliedFormat`, which the builder compares
		// and the fast path cannot see.
		expect(fast).toStrictEqual(builder);
		expect(fastPath).toBe(false);
	});

	it("should fall through when a workspace sibling remaps its exports", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const { builder, fast, fastPath } = await compare(
			{
				mutate: (directory) => {
					writeFile(
						path.join(directory, "packages/sibling/package.json"),
						JSON.stringify({
							name: "sibling",
							exports: { ".": { types: "./other.d.ts" } },
							types: "index.d.ts",
							version: "1.0.0",
						}),
					);
				},
				tree: WORKSPACE,
			},
			onTestFinished,
		);

		// Neither the lockfile nor any source moves for this, and a sibling's
		// manifest is in no cache-bust pattern — the gate is the only thing
		// between it and a stale type-aware cache.
		expect(fast).toStrictEqual(builder);
		expect(fastPath).toBe(false);
	});

	it("should still take the fast path when an unrelated manifest field changes", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const { builder, fast, fastPath } = await compare(
			{
				mutate: (directory) => {
					writeFile(
						path.join(directory, "packages/sibling/package.json"),
						JSON.stringify({
							name: "sibling",
							description: "now documented",
							types: "index.d.ts",
							version: "1.0.0",
						}),
					);
				},
				tree: WORKSPACE,
			},
			onTestFinished,
		);

		expect(fast).toStrictEqual(builder);
		expect(fastPath).toBe(true);
	});
});

describe.concurrent("buildinfo fast path with outFile", () => {
	it("should take the fast path, as the builder drops outFile", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const { builder, fast, fastPath } = await compare(
			{
				mutate: unchanged,
				tree: {
					"package.json": JSON.stringify({ name: "fixture", version: "0.0.0" }),
					"src/a.ts": ORIGINAL_A,
					"tsconfig.json": JSON.stringify({
						compilerOptions: {
							lib: ["es2020"],
							module: "system",
							outFile: "./out.js",
							strict: true,
							target: "es2020",
						},
						include: ["src"],
					}),
				},
			},
			onTestFinished,
		);

		// An outFile buildinfo has no referencedMap, so the builder compiles
		// without outFile and writes the per-file shape this check reads.
		expect(fast).toStrictEqual(builder);
		expect(fastPath).toBe(true);
	});
});

describe.concurrent("buildinfo fast path encodings", () => {
	/**
	 * Write the UTF-16 source, which a `Tree` cannot carry: fixture trees are
	 * written as UTF-8.
	 *
	 * @param directory - The fixture project root.
	 * @param body - The body of its exported function.
	 */
	function writeUtf16(directory: string, body: string): void {
		fs.mkdirSync(path.join(directory, "src"), { recursive: true });
		fs.writeFileSync(
			path.join(directory, "src/wide.ts"),
			Buffer.from(`${BOM}export function wide() { return ${body}; }\n`, "utf16le"),
		);
	}

	it("should take the fast path across BOM and UTF-16 sources", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const { builder, fast, fastPath } = await compare(
			{
				mutate: unchanged,
				prepare: (directory) => {
					writeUtf16(directory, "1");
				},
				tree: ENCODED,
			},
			onTestFinished,
		);

		// Reading these with `fs.readFileSync(file, "utf8")` leaves the BOM in
		// place and turns the UTF-16 file into mojibake, so both hash differently
		// forever and the fast path silently never fires again.
		expect(fast).toStrictEqual(builder);
		expect(fast.affected).toStrictEqual([]);
		expect(fastPath).toBe(true);
	});

	it("should agree with the builder on an edit to a UTF-16 source", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const { builder, fast, fastPath } = await compare(
			{
				mutate: (directory) => {
					writeUtf16(directory, "2");
				},
				prepare: (directory) => {
					writeUtf16(directory, "1");
				},
				tree: ENCODED,
			},
			onTestFinished,
		);

		expect(fast).toStrictEqual(builder);
		expect(fast.affected).toStrictEqual(["src/wide.ts"]);
		expect(fastPath).toBe(false);
	});
});

describe.concurrent("buildinfo fast path across a solution", () => {
	/**
	 * Drop the `app` project's state so it is cold while the library project
	 * stays warm — the mixed shape where one project must take each path.
	 *
	 * Which buildinfo is which is found by reading them, not by sorting names:
	 * each is suffixed with a digest of its tsconfig's (temp-directory) path,
	 * so the ordering differs between the two sides of a comparison.
	 *
	 * @param directory - The fixture project root.
	 */
	function coolAppProject(directory: string): void {
		for (const file of stateFiles(directory, "tsbuildinfo")) {
			const { fileNames } = readJson(file);
			if (
				!isStringArray(fileNames) ||
				fileNames.every((name) => !name.endsWith("app/b.ts"))
			) {
				continue;
			}

			const suffix = path.basename(file).slice("tsbuildinfo".length);
			fs.rmSync(file, { force: true });
			fs.rmSync(path.join(directory, STATE_DIRECTORY, `tsgate${suffix}`), { force: true });
		}
	}

	it("should agree with the builder when one project is cold and one is warm", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const { builder, fast } = await compare(
			{ mutate: coolAppProject, tree: SOLUTION },
			onTestFinished,
		);

		expect(fast).toStrictEqual(builder);
		// One project had prior state, so the run as a whole is not a first run —
		// and the cold project still contributes its own files.
		expect(fast.firstRun).toBe(false);
		expect(fast.affected).toContain("app/b.ts");
	});

	it("should take the fast path for every project once all are warm", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(3);

		const { builder, fast, fastPath } = await compare(
			{ mutate: unchanged, tree: SOLUTION },
			onTestFinished,
		);

		expect(fast).toStrictEqual(builder);
		expect(fast.affected).toStrictEqual([]);
		expect(fastPath).toBe(true);
	});
});

describe.concurrent("persisted buildinfo", () => {
	it("should leave no pending emit or change set behind", async ({ expect, onTestFinished }) => {
		expect.assertions(4);

		// Without this the feature evaporates silently: `persistBuilderState`
		// swallows every output but the buildinfo, and if that ever left emit
		// work recorded as pending, the fast path's first guard would decline
		// forever from the first edit onwards and no other test would notice.
		const directory = createFixture(CHAIN, onTestFinished);
		await runPass(directory);
		writeFile(path.join(directory, "src/a.ts"), RESHAPED_A);
		await runPass(directory);

		const [file = ""] = stateFiles(directory, "tsbuildinfo");
		const info = readJson(file);

		expect(info["affectedFilesPendingEmit"]).toBeUndefined();
		expect(info["changeFileSet"]).toBeUndefined();
		expect(info["pendingEmit"]).toBeUndefined();
		expect(info["checkPending"]).toBeUndefined();
	});

	it("should write no JavaScript or declaration output into the project", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = createFixture(CHAIN, onTestFinished);
		await runPass(directory);

		expect(fs.readdirSync(path.join(directory, "src")).sort()).toStrictEqual([
			"a.ts",
			"b.ts",
			"c.ts",
		]);
	});
});
