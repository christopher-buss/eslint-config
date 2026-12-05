/**
 * Records one change intent for every published dependency that moved since
 * the last release, so dependency updates ship without a per-PR intent.
 *
 * The release workflow runs this before it asks `pnpm version -r` for a plan.
 * It compares each published manifest's `dependencies`, `optionalDependencies`
 * and `peerDependencies` (with `catalog:` specifiers resolved through
 * `pnpm-workspace.yaml`) against the `v<version>` tag of the current version.
 * Any difference writes `.changeset/dependency-updates.md` with a `patch` bump.
 * Development dependencies never reach consumers, so they are left out.
 *
 * When the current version has no tag yet, the commit is a merged Version PR
 * waiting to be tagged and published, so there is nothing to compare against
 * and the script writes nothing.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parsePnpmWorkspaceYaml } from "pnpm-workspace-yaml";

import { isRecord } from "../src/guards.ts";

/** One dependency whose resolved specifier differs between two snapshots. */
export interface DependencyChange {
	name: string;
	after: string | undefined;
	before: string | undefined;
	field: Field;
}

type Field = (typeof FIELDS)[number];

type Catalogs = Record<string, Record<string, string>>;

type Specifiers = Partial<Record<Field, Record<string, string>>>;

/** The manifests `pnpm publish -r` ships, relative to the repository root. */
const MANIFESTS = ["package.json", "pnpm-plugin/package.json"] as const;

const FIELDS = ["dependencies", "optionalDependencies", "peerDependencies"] as const;

const INTENT_FILE = ".changeset/dependency-updates.md";

const collator = new Intl.Collator();

/**
 * Resolves a `catalog:` specifier to the range it stands for. Other specifiers
 * are returned unchanged.
 *
 * @param name - The dependency name.
 * @param specifier - The specifier from the manifest.
 * @param catalogs - The workspace catalogs, the default one under `default`.
 * @returns The resolved specifier.
 */
export function resolveSpecifier(name: string, specifier: string, catalogs: Catalogs): string {
	if (!specifier.startsWith("catalog:")) {
		return specifier;
	}

	const catalog = specifier.slice("catalog:".length) || "default";
	const resolved = catalogs[catalog]?.[name];
	if (resolved === undefined) {
		throw new Error(`${name} is not in the "${catalog}" catalog`);
	}

	return resolved;
}

/**
 * Lists the dependencies whose resolved specifier was added, removed or
 * changed, by field and then by name.
 *
 * @param before - The resolved specifiers at the last release.
 * @param after - The resolved specifiers now.
 * @returns The changes.
 */
export function diffDependencies(before: Specifiers, after: Specifiers): Array<DependencyChange> {
	return FIELDS.flatMap((field) => {
		const old = before[field] ?? {};
		const now = after[field] ?? {};
		return [...new Set([...Object.keys(old), ...Object.keys(now)])]
			.filter((name) => old[name] !== now[name])
			.sort((a, b) => collator.compare(a, b))
			.map((name) => {
				return { name, after: now[name], before: old[name], field };
			});
	});
}

/**
 * Renders the intent file for the given changes.
 *
 * @param packages - The packages whose dependencies changed.
 * @param changes - Every change, across those packages.
 * @returns The intent file contents.
 */
export function renderIntent(
	packages: ReadonlyArray<string>,
	changes: ReadonlyArray<DependencyChange>,
): string {
	const frontmatter = packages.map((name) => `"${name}": patch`);
	const lines = changes.map(({ name, after, before, field }) => {
		const label = field === "peerDependencies" ? `peer dependency \`${name}\`` : `\`${name}\``;
		if (before === undefined) {
			return `- Add ${label} at \`${after}\``;
		}

		if (after === undefined) {
			return `- Remove ${label}`;
		}

		return `- Update ${label} from \`${before}\` to \`${after}\``;
	});

	return ["---", ...frontmatter, "---", "", "Update dependencies:", "", ...lines, ""].join("\n");
}

function readCatalogs(source: string): Catalogs {
	const yaml = parsePnpmWorkspaceYaml(source).toJSON();
	return { default: yaml.catalog ?? {}, ...yaml.catalogs };
}

function readManifest(
	source: string,
	catalogs: Catalogs,
): { name: string; specifiers: Specifiers } {
	const manifest: unknown = JSON.parse(source);
	if (!isRecord(manifest) || typeof manifest["name"] !== "string") {
		throw new Error("Manifest has no name");
	}

	const specifiers: Specifiers = {};
	for (const field of FIELDS) {
		const entries = manifest[field];
		if (!isRecord(entries)) {
			continue;
		}

		const resolved: Record<string, string> = {};
		for (const [name, specifier] of Object.entries(entries)) {
			if (typeof specifier === "string") {
				resolved[name] = resolveSpecifier(name, specifier, catalogs);
			}
		}

		specifiers[field] = resolved;
	}

	return { name: manifest["name"], specifiers };
}

function git(...args: Array<string>): string {
	return execFileSync("git", args, { encoding: "utf8" });
}

function hasTag(tag: string): boolean {
	try {
		git("rev-parse", "--quiet", "--verify", `refs/tags/${tag}`);
		return true;
	} catch {
		return false;
	}
}

/**
 * Compares every published manifest with its state at the given tag.
 *
 * @param tag - The tag of the last release.
 * @returns The packages whose dependencies changed, and every change.
 */
function collectChanges(tag: string): {
	changes: Array<DependencyChange>;
	packages: Array<string>;
} {
	const catalogsBefore = readCatalogs(git("show", `${tag}:pnpm-workspace.yaml`));
	const catalogsAfter = readCatalogs(fs.readFileSync("pnpm-workspace.yaml", "utf8"));

	const packages: Array<string> = [];
	const changes: Array<DependencyChange> = [];
	for (const manifest of MANIFESTS) {
		const before = readManifest(git("show", `${tag}:${manifest}`), catalogsBefore);
		const after = readManifest(fs.readFileSync(manifest, "utf8"), catalogsAfter);
		const diff = diffDependencies(before.specifiers, after.specifiers);
		if (diff.length === 0) {
			continue;
		}

		packages.push(after.name);
		changes.push(...diff);
	}

	return { changes, packages };
}

function main(): void {
	if (fs.existsSync(INTENT_FILE)) {
		throw new Error(`${INTENT_FILE} is reserved for the release workflow; rename it`);
	}

	const root: unknown = JSON.parse(fs.readFileSync("package.json", "utf8"));
	if (!isRecord(root) || typeof root["version"] !== "string") {
		throw new Error("package.json has no version");
	}

	const tag = `v${root["version"]}`;
	if (!hasTag(tag)) {
		console.log(`${tag} is not tagged yet; nothing to compare against.`);
		return;
	}

	const { changes, packages } = collectChanges(tag);
	if (changes.length === 0) {
		console.log(`No published dependency changed since ${tag}.`);
		return;
	}

	fs.mkdirSync(".changeset", { recursive: true });
	fs.writeFileSync(INTENT_FILE, renderIntent(packages, changes));
	console.log(`Wrote ${INTENT_FILE} for ${changes.length} change(s) since ${tag}.`);
}

if (
	process.argv[1] !== undefined &&
	path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	main();
}
