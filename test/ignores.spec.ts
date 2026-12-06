import { ESLint } from "eslint";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { describe, it, vi } from "vitest";

import type { IgnoresOption } from "../src/index.ts";
import { GLOB_EXCLUDE, isentinel } from "../src/index.ts";
import { toPosix } from "../src/lint-cli/lib/paths.ts";
import { isentinel as oxlintIsentinel } from "../src/oxlint/index.ts";

/**
 * Build a temporary project containing a `.claude` directory, and an ESLint
 * instance configured with the preset's ignores.
 *
 * @returns The project directory and an ESLint instance rooted at it.
 */
async function prepare(): Promise<{ eslint: ESLint; projectDirectory: string }> {
	const projectDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "isentinel-ignores-"));

	await fs.mkdir(path.join(projectDirectory, ".claude", "commands"), { recursive: true });
	await fs.writeFile(path.join(projectDirectory, ".claude", "settings.json"), '{ "a": 1 }\n');
	await fs.writeFile(path.join(projectDirectory, ".claude", "other.json"), '{ "a": 1 }\n');
	await fs.writeFile(
		path.join(projectDirectory, ".claude", "commands", "settings.json"),
		'{ "a": 1 }\n',
	);

	const composer = await isentinel({
		name: "test/ignores",
		gitignore: false,
		isInEditor: false,
		pnpm: false,
		spellCheck: false,
	});

	const eslint = new ESLint({
		cwd: projectDirectory,
		overrideConfig: [...composer],
		overrideConfigFile: true,
	});

	return { eslint, projectDirectory };
}

describe("ignores", () => {
	it("should not ignore .claude/settings.json", async ({ expect }) => {
		expect.assertions(1);

		const { eslint, projectDirectory } = await prepare();

		await expect(
			eslint.isPathIgnored(path.join(projectDirectory, ".claude", "settings.json")),
		).resolves.toBe(false);
	});

	it("should still ignore other .claude files", async ({ expect }) => {
		expect.assertions(2);

		const { eslint, projectDirectory } = await prepare();

		await expect(
			eslint.isPathIgnored(path.join(projectDirectory, ".claude", "other.json")),
		).resolves.toBe(true);
		await expect(
			eslint.isPathIgnored(
				path.join(projectDirectory, ".claude", "commands", "settings.json"),
			),
		).resolves.toBe(true);
	});

	it("should lint .claude/settings.json when linting the directory", async ({ expect }) => {
		expect.assertions(1);

		const { eslint, projectDirectory } = await prepare();
		const results = await eslint.lintFiles(".");
		const linted = results
			.map((result) => toPosix(path.relative(projectDirectory, result.filePath)))
			.filter((file) => file.startsWith(".claude/"));

		expect(linted).toStrictEqual([".claude/settings.json"]);
	});
});

describe("ignores option", () => {
	const baseOptions = {
		name: "test/ignores-option",
		gitignore: false,
		isInEditor: false,
		pnpm: false,
		spellCheck: false,
	} as const;

	async function eslintIgnores(ignores: IgnoresOption): Promise<Array<string> | undefined> {
		const configs = await isentinel({ ...baseOptions, ignores });
		return configs.find((config) => config.name === "isentinel/ignores")?.ignores;
	}

	it("should append an array to the preset's ESLint ignores", async ({ expect }) => {
		expect.assertions(1);

		await expect(eslintIgnores(["generated/**"])).resolves.toStrictEqual([
			...GLOB_EXCLUDE,
			"generated/**",
		]);
	});

	it("should pass the preset's ESLint ignores to a function", async ({ expect }) => {
		expect.assertions(3);

		let received: Array<string> = [];
		const result = await eslintIgnores((originals) => {
			received = originals;
			return [...originals.filter((pattern) => pattern !== "**/coverage"), "extra/**"];
		});

		expect(received).toContain("**/coverage");
		expect(received).toStrictEqual([...GLOB_EXCLUDE]);
		expect(result).toStrictEqual([
			...GLOB_EXCLUDE.filter((pattern) => pattern !== "**/coverage"),
			"extra/**",
		]);
	});

	it("should append an array to the preset's oxlint ignorePatterns", async ({ expect }) => {
		expect.assertions(1);

		const config = await oxlintIsentinel({ ...baseOptions, ignores: ["generated/**"] });

		expect(config.ignorePatterns).toStrictEqual([...GLOB_EXCLUDE, "generated/**"]);
	});

	it("should pass the preset's oxlint ignorePatterns to a function", async ({ expect }) => {
		expect.assertions(3);

		let received: Array<string> = [];
		const config = await oxlintIsentinel({
			...baseOptions,
			ignores: (originals) => {
				received = originals;
				return [...originals.filter((pattern) => pattern !== "**/coverage"), "extra/**"];
			},
		});

		expect(received).toContain("**/coverage");
		expect(received).toStrictEqual([...GLOB_EXCLUDE]);
		expect(config.ignorePatterns).toStrictEqual([
			...GLOB_EXCLUDE.filter((pattern) => pattern !== "**/coverage"),
			"extra/**",
		]);
	});

	it("should pass GLOB_EXCLUDE then the gitignore patterns to an oxlint function", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const root = fsSync.mkdtempSync(path.join(os.tmpdir(), "isentinel-ignores-gitignore-"));
		onTestFinished(() => {
			vi.restoreAllMocks();
			fsSync.rmSync(root, { force: true, recursive: true });
		});
		fsSync.mkdirSync(path.join(root, ".git"));
		fsSync.writeFileSync(path.join(root, ".gitignore"), "*.log\n");
		vi.spyOn(process, "cwd").mockReturnValue(root);

		let received: Array<string> = [];
		await oxlintIsentinel({
			...baseOptions,
			gitignore: true,
			ignores: (originals) => {
				received = originals;
				return originals;
			},
		});

		expect(received).toStrictEqual([...GLOB_EXCLUDE, "*.log"]);
	});
});
