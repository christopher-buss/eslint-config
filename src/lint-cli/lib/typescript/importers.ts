// cspell:words buildinfo
import type * as TypeScript from "typescript";

import type { BuildInfoGraph } from "./buildinfo.ts";
import { resolveHashFromText } from "./buildinfo.ts";

/** What {@link findShapeSeeds} reads. */
export interface ShapeSeedInput {
	/** The host the builder resolved modules with. */
	host: TypeScript.ModuleResolutionHost;
	/** The options the builder compiled with. */
	options: TypeScript.CompilerOptions;
	/**
	 * The graph of the buildinfo the builder started from, or `undefined` when
	 * it could not be read.
	 */
	prior: BuildInfoGraph | undefined;
	/** The source files the builder reported affected. */
	sources: ReadonlyArray<TypeScript.SourceFile>;
	/** The resolved TypeScript module. */
	ts: typeof TypeScript;
}

/**
 * Find the files whose importers can have new types, though the builder did
 * not report those importers.
 *
 * The builder walks from each changed file to its importers, and stops at an
 * importer whose own declaration output did not change. That stop is not safe
 * for lint results: a file that re-exports a changed type, or that only uses
 * it, keeps the same declaration output, but every file that imports it now
 * sees a different type. So a file the builder reached without a change to its
 * own text is a seed: its importers, transitively, can have new types.
 *
 * A changed file that augments another module (`declare module "./a"`) is the
 * other case. The augmented module does not import the augmentation, so no
 * walk from the changed file finds it. Its resolved target is a seed, and goes
 * into the affected set itself.
 *
 * @param input - The affected files and the state they are compared against.
 * @returns Absolute paths of the seed files.
 */
export function findShapeSeeds({
	host,
	options,
	prior,
	sources,
	ts,
}: ShapeSeedInput): Array<string> {
	const hashFromText = resolveHashFromText(ts);
	const seeds: Array<string> = [];
	for (const source of sources) {
		const version = prior?.versionOf(source.fileName);
		const changed =
			version === undefined ||
			hashFromText === undefined ||
			hashFromText(ts.sys, source.text) !== version;
		if (!changed) {
			seeds.push(source.fileName);
			continue;
		}

		// With no way to tell a changed file from a reached one, treat every
		// affected file as reached: this over-invalidates, it never misses.
		if (prior === undefined || hashFromText === undefined) {
			seeds.push(source.fileName);
		}

		seeds.push(...augmentedModules(ts, source, options, host));
	}

	return seeds;
}

/**
 * Every file that imports a seed, directly or through other importers. The
 * seeds themselves are included.
 *
 * @param seeds - Absolute paths to start from.
 * @param graph - The import graph of the program the builder just compiled.
 * @returns Absolute paths of the seeds and all their transitive importers.
 */
export function importerClosure(seeds: ReadonlyArray<string>, graph: BuildInfoGraph): Set<string> {
	const found = new Set<string>(seeds);
	const queue = [...seeds];
	for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
		for (const importer of graph.importersOf(file)) {
			if (found.has(importer)) {
				continue;
			}

			found.add(importer);
			queue.push(importer);
		}
	}

	return found;
}

/**
 * The resolved files a module augments. Only a module (a file with an import
 * or export) holds augmentations: in a script, `declare module "x"` declares
 * an ambient module, which the builder already treats as global.
 *
 * @param ts - The resolved TypeScript module.
 * @param source - The changed source file.
 * @param options - The options the builder compiled with.
 * @param host - The host the builder resolved modules with.
 * @returns Absolute paths of the augmented modules that resolve.
 */
function augmentedModules(
	ts: typeof TypeScript,
	source: TypeScript.SourceFile,
	options: TypeScript.CompilerOptions,
	host: TypeScript.ModuleResolutionHost,
): Array<string> {
	if (!ts.isExternalModule(source)) {
		return [];
	}

	const targets: Array<string> = [];
	for (const statement of source.statements) {
		if (!ts.isModuleDeclaration(statement) || !ts.isStringLiteral(statement.name)) {
			continue;
		}

		const resolved = ts.resolveModuleName(statement.name.text, source.fileName, options, host)
			.resolvedModule?.resolvedFileName;
		if (resolved !== undefined) {
			targets.push(resolved);
		}
	}

	return targets;
}
