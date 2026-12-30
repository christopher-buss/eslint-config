import { ESLint } from "eslint";
import path from "node:path";
import { describe, it } from "vitest";

import { isRecord } from "../src/guards.ts";
import { isentinel } from "../src/index.ts";

const RULE = "flawless/max-files-per-directory";
const PROJECT_DIRECTORY = path.join(import.meta.dirname, "max-files-per-directory");

async function createEslint(antiSlop: boolean): Promise<ESLint> {
	const composer = await isentinel({
		name: "test/max-files-per-directory",
		antiSlop,
		gitignore: false,
		isInEditor: false,
		pnpm: false,
		spellCheck: false,
	});

	return new ESLint({
		cwd: PROJECT_DIRECTORY,
		overrideConfig: [...composer],
		overrideConfigFile: true,
	});
}

async function resolveRule(eslint: ESLint, ...segments: Array<string>): Promise<unknown> {
	const config: unknown = await eslint.calculateConfigForFile(
		path.join(PROJECT_DIRECTORY, ...segments),
	);

	return isRecord(config) && isRecord(config["rules"]) ? config["rules"][RULE] : undefined;
}

describe("max-files-per-directory", () => {
	it("should limit a directory to 7 source files with anti-slop", async ({ expect }) => {
		expect.assertions(1);

		const eslint = await createEslint(true);

		await expect(resolveRule(eslint, "src", "foo.js")).resolves.toStrictEqual([2, { max: 7 }]);
	});

	it("should not limit root files", async ({ expect }) => {
		expect.assertions(2);

		const eslint = await createEslint(true);

		await expect(resolveRule(eslint, "foo.config.js")).resolves.toStrictEqual([0, { max: 7 }]);
		await expect(
			resolveRule(eslint, "packages", "foo", "bar.config.js"),
		).resolves.toStrictEqual([0, { max: 7 }]);
	});

	it("should not limit a directory without anti-slop", async ({ expect }) => {
		expect.assertions(1);

		const eslint = await createEslint(false);

		await expect(resolveRule(eslint, "src", "foo.js")).resolves.toBeUndefined();
	});
});
