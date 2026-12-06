import type { SpawnSyncReturns } from "node:child_process";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import type { TestContext } from "vitest";
import { describe, it, vi } from "vitest";

import { isSubdirectory } from "../src/anchors.ts";
import type { OxlintConfig, OxlintFactoryOptions } from "../src/oxlint/index.ts";
import { isentinel } from "../src/oxlint/index.ts";
import { hasExplicitOxlintConfig } from "../src/oxlint/utils.ts";
import { OXLINT_FIXTURES_TEMP, OXLINT_TIMEOUT, oxlintBinary } from "./oxlint-run.ts";

const isWindows = os.platform() === "win32";

const OXLINT_ENTRY = pathToFileURL(
	path.resolve(import.meta.dirname, "../src/oxlint/index.ts"),
).href;

const baseOptions = {
	name: "test",
	gitignore: false,
	isInEditor: false,
} as const;

interface Workspace {
	packageDirectory: string;
	root: string;
}

/**
 * Creates a pnpm workspace with one package, removed when the test ends.
 *
 * @param parent - The folder to create the workspace in.
 * @param onTestFinished - The test's cleanup hook.
 * @returns The workspace and package folders.
 */
function createWorkspace(parent: string, onTestFinished: TestContext["onTestFinished"]): Workspace {
	fs.mkdirSync(parent, { recursive: true });
	const root = fs.realpathSync(fs.mkdtempSync(path.join(parent, "isentinel-nested-config-")));
	onTestFinished(() => {
		fs.rmSync(root, { force: true, recursive: true });
	});

	const packageDirectory = path.join(root, "packages", "ui");
	fs.mkdirSync(packageDirectory, { recursive: true });
	fs.writeFileSync(path.join(root, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
	return { packageDirectory, root };
}

async function build(
	cwd: string,
	options: OxlintFactoryOptions,
	argv: Array<string> = process.argv,
): Promise<OxlintConfig> {
	const spy = vi.spyOn(process, "cwd").mockReturnValue(cwd);
	const originalArgv = process.argv;
	process.argv = argv;
	try {
		return await isentinel(options);
	} finally {
		process.argv = originalArgv;
		spy.mockRestore();
	}
}

function writeConfig(directory: string, extra: string): void {
	fs.writeFileSync(
		path.join(directory, "oxlint.config.ts"),
		`import { isentinel } from ${JSON.stringify(OXLINT_ENTRY)};\n\n` +
			"export default isentinel({ configDirectory: import.meta.dirname, " +
			`gitignore: false, isInEditor: false${extra} });\n`,
	);
}

function createOxlintWorkspace(onTestFinished: TestContext["onTestFinished"]): Workspace {
	const workspace = createWorkspace(OXLINT_FIXTURES_TEMP, onTestFinished);
	fs.writeFileSync(
		path.join(workspace.root, "package.json"),
		'{ "name": "ws", "type": "module" }',
	);
	fs.writeFileSync(
		path.join(workspace.packageDirectory, "package.json"),
		'{ "name": "ui", "type": "module" }',
	);
	fs.writeFileSync(
		path.join(workspace.packageDirectory, "index.ts"),
		"export const value = 1;\n",
	);
	writeConfig(workspace.root, ", options: { typeAware: false }");
	return workspace;
}

function runOxlint(cwd: string): SpawnSyncReturns<string> {
	return spawnSync(oxlintBinary(), ["-f", "json", "."], {
		cwd,
		encoding: "utf8",
		shell: isWindows,
	});
}

describe(isSubdirectory, () => {
	it("should be false for the same folder", ({ expect }) => {
		expect.assertions(1);

		expect(isSubdirectory(path.resolve("/a/pkg"), path.resolve("/a/pkg"))).toBe(false);
	});

	it("should be true for a subfolder", ({ expect }) => {
		expect.assertions(2);

		expect(isSubdirectory(path.resolve("/a/pkg/ui"), path.resolve("/a/pkg"))).toBe(true);
		expect(isSubdirectory(path.resolve("/a/pkg/..foo"), path.resolve("/a/pkg"))).toBe(true);
	});

	it("should be false for a parent", ({ expect }) => {
		expect.assertions(1);

		expect(isSubdirectory(path.resolve("/a"), path.resolve("/a/pkg"))).toBe(false);
	});

	it("should be false for a sibling that shares a prefix", ({ expect }) => {
		expect.assertions(1);

		expect(isSubdirectory(path.resolve("/a/pkg-b"), path.resolve("/a/pkg"))).toBe(false);
	});

	it("should be false for a folder on another drive", ({ expect }) => {
		expect.assertions(2);

		expect(isSubdirectory("D:\\repo\\pkg", "C:\\repo", path.win32)).toBe(false);
		expect(isSubdirectory("C:\\repo\\pkg", "C:\\repo", path.win32)).toBe(true);
	});
});

describe(hasExplicitOxlintConfig, () => {
	const bin = path.join("node_modules", "oxlint", "bin", "oxlint");

	it("should be true for -c, --config and --config= in an oxlint process", ({ expect }) => {
		expect.assertions(3);

		expect(hasExplicitOxlintConfig(["node", bin, "-c", "a.ts"])).toBe(true);
		expect(hasExplicitOxlintConfig(["node", bin, "--config", "a.ts"])).toBe(true);
		expect(hasExplicitOxlintConfig(["node", bin, "--config=a.ts"])).toBe(true);
	});

	it("should be false without a config flag or outside oxlint", ({ expect }) => {
		expect.assertions(2);

		expect(hasExplicitOxlintConfig(["node", bin, "--fix", "."])).toBe(false);
		expect(hasExplicitOxlintConfig(["node", "vitest.mjs", "-c", "vitest.config.ts"])).toBe(
			false,
		);
	});
});

describe("oxlint nested config", () => {
	it("should omit options in a config below the run directory", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const { packageDirectory, root } = createWorkspace(os.tmpdir(), onTestFinished);
		const config = await build(root, { ...baseOptions, configDirectory: packageDirectory });

		expect(config).not.toHaveProperty("options");
	});

	it("should emit options in a package config passed to oxlint with -c", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const { packageDirectory, root } = createWorkspace(os.tmpdir(), onTestFinished);
		const config = await build(root, { ...baseOptions, configDirectory: packageDirectory }, [
			"node",
			path.join(root, "node_modules", "oxlint", "bin", "oxlint"),
			"-c",
			"packages/ui/oxlint.config.ts",
		]);

		expect(config).toHaveProperty("options");
	});

	it("should select the same rules as the same config run as root", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const { packageDirectory, root } = createWorkspace(os.tmpdir(), onTestFinished);
		const options = { ...baseOptions, configDirectory: packageDirectory };
		const nested = await build(root, options);
		const asRoot = await build(packageDirectory, options);

		expect(asRoot).toHaveProperty("options");
		expect({ ...nested, options: undefined }).toStrictEqual({
			...asRoot,
			options: undefined,
		});
	});

	it("should throw when a package config sets options", async ({ expect, onTestFinished }) => {
		expect.assertions(2);

		const { packageDirectory, root } = createWorkspace(os.tmpdir(), onTestFinished);
		const options = { ...baseOptions, configDirectory: packageDirectory, options: {} };

		await expect(build(root, options)).rejects.toThrow(
			"`options` is set in the config in `packages/ui`",
		);
		await expect(build(packageDirectory, options)).rejects.toThrow("below the workspace root");
	});

	it("should emit options in the workspace-root config", async ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const { root } = createWorkspace(os.tmpdir(), onTestFinished);
		const config = await build(root, {
			...baseOptions,
			configDirectory: root,
			options: { maxWarnings: 3, typeAware: false },
		});

		expect(config.options).toStrictEqual({ maxWarnings: 3, typeAware: false });
	});

	it("should emit options without configDirectory", async ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const { packageDirectory } = createWorkspace(os.tmpdir(), onTestFinished);
		const config = await build(packageDirectory, {
			...baseOptions,
			options: { maxWarnings: 3, typeAware: false },
		});

		expect(config.options).toStrictEqual({ maxWarnings: 3, typeAware: false });
	});
});

describe("oxlint nested config end to end", () => {
	it(
		"should run a root and a package config together without a config error",
		({ expect, onTestFinished }) => {
			expect.assertions(3);

			const { packageDirectory, root } = createOxlintWorkspace(onTestFinished);
			writeConfig(packageDirectory, "");
			const result = runOxlint(root);
			const output = `${result.stdout}\n${result.stderr}`;

			// Oxlint exits 1 on both a config error and diagnostics, so check
			// the output: no nested-config error, and a JSON report.
			expect(output).not.toContain("only supported in the root config");
			expect(output).not.toContain("Failed to");
			expect(() => JSON.parse(result.stdout) as unknown, output).not.toThrow();
		},
		OXLINT_TIMEOUT,
	);

	it(
		"should report options in a package config",
		({ expect, onTestFinished }) => {
			expect.assertions(2);

			const { packageDirectory, root } = createOxlintWorkspace(onTestFinished);
			writeConfig(packageDirectory, ", options: { typeAware: false }");
			const result = runOxlint(root);
			const output = `${result.stdout}\n${result.stderr}`;

			// Oxlint exits 1 on a config error, as it does on diagnostics.
			expect(output).toContain("Failed to load config");
			expect(output).toContain("`options` is set in the config in `packages/ui`");
		},
		OXLINT_TIMEOUT,
	);
});
