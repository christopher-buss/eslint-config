// cspell:words tsbuildinfo buildinfo unparseable
import path from "node:path";
import type * as TypeScript from "typescript";

import { isRecord, isStringArray } from "../../../guards.ts";
import { toPosix } from "../paths.ts";
import { readFileIfPresent, readState } from "../state.ts";

/** What {@link isBuildInfoUnchanged} needs to verify one project's state. */
export interface BuildInfoCheck {
	/** The variant's `.tsbuildinfo` file. */
	buildInfoPath: string;
	/** The absolute root file names the builder would compile. */
	fileNames: Array<string>;
	/** The state file holding the gate the builder last persisted under. */
	gatePath: string;
	/** The gate this run computed, or `undefined` when it is unknown. */
	gateValue: string | undefined;
	/** The resolved TypeScript module. */
	ts: typeof TypeScript;
}

/**
 * TypeScript's own source-text version hash — the exact function that produced
 * the `fileInfos[].version` values in the buildinfo. It is on the runtime `ts`
 * object but absent from `typescript.d.ts`, so it is reached through one
 * narrowing here rather than reimplemented: a local copy would have to track
 * the compiler's inline-source-map stripping and hash choice, and would fail
 * silently (never matching, so never taking the fast path) if it ever drifted.
 */
export type HashFromText = (host: TypeScript.System, text: string) => string;

/** The file versions and import edges one buildinfo records. */
export interface BuildInfoGraph {
	/**
	 * The files that reference a file directly: by import, re-export, triple-
	 * slash reference or module augmentation.
	 *
	 * @param file - An absolute path.
	 * @returns The absolute paths of its direct importers.
	 */
	importersOf: (file: string) => ReadonlyArray<string>;
	/**
	 * The source-text hash stored for a file.
	 *
	 * @param file - An absolute path.
	 * @returns The stored hash, or `undefined` when the file is not recorded.
	 */
	versionOf: (file: string) => string | undefined;
}

/**
 * The fields of an incremental `.tsbuildinfo` this check reads. Every one is
 * `unknown`: the file is untrusted input, so the check validates what it needs
 * and treats any surprise as "cannot verify".
 */
interface IncrementalBuildInfo {
	affectedFilesPendingEmit?: unknown;
	changeFileSet?: unknown;
	checkPending?: unknown;
	fileInfos?: unknown;
	fileNames?: unknown;
	options?: unknown;
	pendingEmit?: unknown;
	resolvedRoot?: unknown;
	root?: unknown;
	version?: unknown;
}

/** The parts of a usable incremental buildinfo this check reads. */
interface BuildInfoShape {
	/** The `fileInfos` entries, positionally paired with the names. */
	fileInfos: Array<unknown>;
	/** Every file in the program, relative to the buildinfo's directory. */
	names: Array<string>;
	/** The run-length-encoded root file ids (see {@link rootsMatch}). */
	root: unknown;
}

/**
 * The compiler's version hash, or `undefined` when this TypeScript predates it
 * and the caller must take the builder path.
 *
 * @param ts - The resolved TypeScript module.
 * @returns The hash function (see {@link HashFromText}).
 */
export function resolveHashFromText({
	getSourceFileVersionAsHashFromText,
}: typeof TypeScript): HashFromText | undefined {
	return typeof getSourceFileVersionAsHashFromText === "function"
		? getSourceFileVersionAsHashFromText
		: undefined;
}

/**
 * Whether the program described by an existing `.tsbuildinfo` is exactly the
 * one this run would compile — the question a full builder pass answers by
 * constructing a program, which on a large project costs seconds.
 *
 * TypeScript decides a file changed (`createBuilderProgramState`) when it is
 * absent from the old state, when its source-text `version` hash differs, when
 * its `impliedFormat` differs, when its `referencedMap` entry differs, or when
 * a file it referenced was deleted; plus, an old-state file that has left the
 * program and `affectsGlobalScope` invalidates everything. The
 * semantic-affected iterator is driven solely by that changed set, so nothing
 * else can produce an affected file — compiler-option drift included.
 *
 * This check reproduces the `version` test exactly (using TypeScript's own
 * hash, over text read through `ts.sys` so encodings and BOMs are handled the
 * way the compiler handles them) and the membership test for root files. It is
 * structurally blind to `impliedFormat` drift, `referencedMap` drift and
 * referenced-file deletion, all of which are resolution effects — the caller's
 * gate ({@link BuildInfoCheck.gateValue}, see `computeResolutionGate`) covers
 * those by digesting the manifests and lockfiles that decide resolution, and a
 * mismatching gate bails to the builder.
 *
 * Three residual gaps are accepted rather than covered, because closing them
 * costs the program construction this check exists to avoid:
 *
 * - An in-repo file that is not a root but shadows resolution: an ambient
 *   `.d.ts` added outside `include`, or a new `index.ts` that outranks a
 *   sibling of the same name.
 * - A hand-edited `node_modules` with no lockfile change.
 * - A pnpm store whose old link directories survive an update, so the paths the
 *   buildinfo names keep hashing clean. The lockfile hash in the gate moved,
 *   which is what catches it.
 *
 * Returns false — never throws — for every failure mode: a missing, torn,
 * truncated or foreign-version file, an unreadable source, pending emit work,
 * an `outFile` buildinfo, or symlinked roots.
 *
 * @param check - The buildinfo, its gate, and the roots to compare against.
 * @returns True when nothing the builder would notice has changed.
 */
export function isBuildInfoUnchanged({
	buildInfoPath,
	fileNames,
	gatePath,
	gateValue,
	ts,
}: BuildInfoCheck): boolean {
	try {
		const hashFromText = resolveHashFromText(ts);
		if (
			hashFromText === undefined ||
			gateValue === undefined ||
			readState<string>(gatePath) !== gateValue
		) {
			return false;
		}

		const raw = readFileIfPresent(buildInfoPath);
		if (raw === undefined) {
			return false;
		}

		const parsed: unknown = JSON.parse(raw);
		if (!isRecord(parsed)) {
			return false;
		}

		const info: IncrementalBuildInfo = parsed;
		const shape = readShape(info, ts);
		if (shape === undefined) {
			return false;
		}

		const directory = path.dirname(buildInfoPath);
		return (
			rootsMatch(shape, directory, fileNames, ts) &&
			versionsMatch(shape, directory, ts, hashFromText)
		);
	} catch {
		return false;
	}
}

/**
 * Read the import graph and file versions out of an incremental buildinfo.
 *
 * The graph is TypeScript's `referencedMap`: one entry per file that references
 * other files, holding an index into `fileIdsList`. Both use 1-based ids into
 * `fileNames`.
 *
 * @param buildInfoPath - The `.tsbuildinfo` file.
 * @param ts - The resolved TypeScript module.
 * @returns The graph, or `undefined` when the file is missing or has an
 *   unexpected shape.
 */
export function readBuildInfoGraph(
	buildInfoPath: string,
	ts: typeof TypeScript,
): BuildInfoGraph | undefined {
	try {
		const raw = readFileIfPresent(buildInfoPath);
		if (raw === undefined) {
			return undefined;
		}

		const parsed: unknown = JSON.parse(raw);
		if (!isRecord(parsed)) {
			return undefined;
		}

		const { fileIdsList, fileInfos, fileNames, referencedMap } = parsed;
		if (
			!isStringArray(fileNames) ||
			!Array.isArray(fileInfos) ||
			fileNames.length !== fileInfos.length
		) {
			return undefined;
		}

		const directory = path.dirname(buildInfoPath);
		const absolute = fileNames.map((name) => path.resolve(directory, name));
		const versions = new Map<string, string>();
		for (const [index, name] of absolute.entries()) {
			const version = storedVersion(fileInfos[index]);
			if (version !== undefined) {
				versions.set(canonical(name, ts), version);
			}
		}

		const importers = readImporters(absolute, referencedMap, fileIdsList, ts);
		if (importers === undefined) {
			return undefined;
		}

		return {
			importersOf: (file) => importers.get(canonical(file, ts)) ?? [],
			versionOf: (file) => versions.get(canonical(file, ts)),
		};
	} catch {
		return undefined;
	}
}

/**
 * Whether a buildinfo list field carries entries. TypeScript omits these fields
 * entirely when they are empty, so anything present and non-empty is real
 * pending work.
 *
 * @param value - The field's value.
 * @returns True when the field holds at least one entry.
 */
function isNonEmpty(value: unknown): boolean {
	return Array.isArray(value) ? value.length > 0 : value !== undefined;
}

/**
 * Validate the buildinfo's envelope and return its two parallel arrays, or
 * `undefined` when anything about it disqualifies the fast path: a foreign
 * compiler version, a non-incremental or `outFile` shape, pending emit or check
 * work, symlinked roots, or arrays that do not line up.
 *
 * Pending work is fatal rather than merely informative: the builder would drain
 * it and re-persist, so a buildinfo carrying any is not the description of a
 * settled program.
 *
 * @param info - The parsed buildinfo.
 * @param ts - The resolved TypeScript module.
 * @returns The file names and file infos, or `undefined` when unusable.
 */
function readShape(info: IncrementalBuildInfo, ts: typeof TypeScript): BuildInfoShape | undefined {
	if (
		info.version !== ts.version ||
		isNonEmpty(info.changeFileSet) ||
		isNonEmpty(info.affectedFilesPendingEmit) ||
		info.pendingEmit !== undefined ||
		info.checkPending !== undefined ||
		// A root whose path differs from its resolved path (a symlink) is
		// stored under the resolved one, so `root` no longer lines up with the
		// config's file names and the membership comparison below would be
		// meaningless.
		info.resolvedRoot !== undefined
	) {
		return undefined;
	}

	// The `outFile` buildinfo is a different shape entirely: no `referencedMap`,
	// a `fileInfos` list built from every file rather than the roots, and emit
	// semantics this check does not model.
	if (isRecord(info.options) && info.options["outFile"] !== undefined) {
		return undefined;
	}

	const { fileInfos, fileNames } = info;
	if (
		!Array.isArray(fileNames) ||
		!Array.isArray(fileInfos) ||
		!Array.isArray(info.root) ||
		fileNames.length !== fileInfos.length ||
		fileNames.some((name) => typeof name !== "string")
	) {
		return undefined;
	}

	return { fileInfos, names: fileNames, root: info.root };
}

/**
 * Expand a run-length-encoded file-id list into individual 1-based ids, or
 * `undefined` when the encoding is not one this understands.
 *
 * @param root - The buildinfo's `root` field.
 * @returns The ids it encodes.
 */
function expandRootIds(root: unknown): Array<number> | undefined {
	if (!Array.isArray(root)) {
		return undefined;
	}

	const ids: Array<number> = [];
	for (const entry of root) {
		if (typeof entry === "number") {
			ids.push(entry);
			continue;
		}

		if (!Array.isArray(entry)) {
			return undefined;
		}

		const [start, end] = entry as Array<unknown>;
		if (typeof start !== "number" || typeof end !== "number") {
			return undefined;
		}

		for (let id = start; id <= end; id += 1) {
			ids.push(id);
		}
	}

	return ids;
}

/**
 * Reduce a path to the form both sides of the root comparison are keyed by:
 * forward slashes, and case-folded only where the filesystem is
 * case-insensitive.
 *
 * @param filePath - The absolute path to canonicalize.
 * @param ts - The resolved TypeScript module.
 * @returns The canonical form.
 */
function canonical(filePath: string, ts: typeof TypeScript): string {
	const posix = toPosix(filePath);
	return ts.sys.useCaseSensitiveFileNames ? posix : posix.toLowerCase();
}

/**
 * Whether the buildinfo's root set is exactly the set of files the config
 * resolves now.
 *
 * The comparison uses `root` and not `fileNames`: `fileNames` is every file in
 * the program — lib files, `node_modules` declarations, transitively imported
 * sources — so it never equals the config's root list and would reject every
 * run. `root` stores 1-based ids into `fileNames`, run-length encoded as either
 * a bare id or a `[start, end]` pair.
 *
 * @param shape - The buildinfo's root ids and file names.
 * @param directory - The directory relative names resolve against.
 * @param fileNames - The absolute root file names the config resolves.
 * @param ts - The resolved TypeScript module.
 * @returns True when both sides hold the same roots.
 */
function rootsMatch(
	{ names, root }: BuildInfoShape,
	directory: string,
	fileNames: Array<string>,
	ts: typeof TypeScript,
): boolean {
	const ids = expandRootIds(root);
	if (ids === undefined) {
		return false;
	}

	const stored = new Set<string>();
	for (const id of ids) {
		const name = names[id - 1];
		if (name === undefined) {
			return false;
		}

		stored.add(canonical(path.resolve(directory, name), ts));
	}

	// Both directions: a size check alone would pass a swap of one root for
	// another, and every root the config lists must be present.
	if (stored.size !== fileNames.length) {
		return false;
	}

	return fileNames.every((name) => stored.has(canonical(path.resolve(name), ts)));
}

/**
 * The source-text hash one `fileInfos` entry stores. A file whose version
 * equals its signature and carries nothing else is serialized as a bare
 * string; every other file becomes an object holding both.
 *
 * @param info - One `fileInfos` entry.
 * @returns The stored version hash, or `undefined` when the entry is not one.
 */
function storedVersion(info: unknown): string | undefined {
	if (typeof info === "string") {
		return info;
	}

	if (!isRecord(info)) {
		return undefined;
	}

	const { version } = info;
	return typeof version === "string" ? version : undefined;
}

/**
 * Whether every file the buildinfo describes still hashes to the version stored
 * for it. A file that has gone missing counts as a mismatch, not an error: the
 * builder would have reported its dependents affected.
 *
 * @param shape - The buildinfo's file names and file infos.
 * @param directory - The directory relative names resolve against.
 * @param ts - The resolved TypeScript module.
 * @param hashFromText - The compiler's own version hash.
 * @returns True when every stored version still matches the file on disk.
 */
function versionsMatch(
	{ fileInfos, names }: BuildInfoShape,
	directory: string,
	ts: typeof TypeScript,
	hashFromText: HashFromText,
): boolean {
	for (const [index, name] of names.entries()) {
		const version = storedVersion(fileInfos[index]);
		if (version === undefined) {
			return false;
		}

		// `ts.sys.readFile` and not `fs.readFileSync`: it strips a UTF-8 BOM and
		// decodes UTF-16 exactly as the compiler does when it computes the hash
		// this is compared against. Reading the bytes any other way makes every
		// such file mismatch forever — a silent, permanent fallthrough that
		// nothing else would report.
		const text = ts.sys.readFile(path.resolve(directory, name));
		if (text === undefined || hashFromText(ts.sys, text) !== version) {
			return false;
		}
	}

	return true;
}

/**
 * Invert a buildinfo's `referencedMap` into direct importers per file.
 *
 * @param names - The absolute file names, indexed by id minus one.
 * @param referencedMap - The buildinfo's `referencedMap` field.
 * @param fileIdsList - The buildinfo's `fileIdsList` field.
 * @param ts - The resolved TypeScript module.
 * @returns Direct importers keyed by canonical path, or `undefined` when the
 *   fields do not have the expected shape.
 */
function readImporters(
	names: Array<string>,
	referencedMap: unknown,
	fileIdsList: unknown,
	ts: typeof TypeScript,
): Map<string, Array<string>> | undefined {
	const importers = new Map<string, Array<string>>();
	// TypeScript omits both fields when no file references another.
	if (referencedMap === undefined) {
		return importers;
	}

	if (!Array.isArray(referencedMap) || !Array.isArray(fileIdsList)) {
		return undefined;
	}

	for (const entry of referencedMap) {
		if (!Array.isArray(entry)) {
			return undefined;
		}

		const [fileId, listId] = entry as Array<unknown>;
		const from = typeof fileId === "number" ? names[fileId - 1] : undefined;
		const list: unknown = typeof listId === "number" ? fileIdsList[listId - 1] : undefined;
		if (from === undefined || !Array.isArray(list)) {
			return undefined;
		}

		for (const id of list) {
			const to = typeof id === "number" ? names[id - 1] : undefined;
			if (to === undefined) {
				return undefined;
			}

			const key = canonical(to, ts);
			const existing = importers.get(key);
			if (existing === undefined) {
				importers.set(key, [from]);
			} else {
				existing.push(from);
			}
		}
	}

	return importers;
}
