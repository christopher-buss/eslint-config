import { ESLint } from "eslint";
import fs from "node:fs/promises";
import path from "node:path";
import type { TestContext } from "vitest";
import { describe, it } from "vitest";

import { isentinel as eslintIsentinel } from "../src/index.ts";
import { isentinel as oxlintIsentinel } from "../src/oxlint/index.ts";
import type { OptionsJest } from "../src/types.ts";
import { OXLINT_FIXTURES_TEMP, OXLINT_TIMEOUT, runOxlint } from "./oxlint-run.ts";

const SETUP = path.join("test", "helpers", "setup.ts");
const SPEC = path.join("test", "world.spec.ts");
const SOURCE_HELPER = path.join("src", "world.ts");
const SOURCE_SPEC = path.join("src", "world.spec.ts");

const OVERRIDES = {
	"jest/no-restricted-jest-methods": ["error", { mock: "Inject the dependency." }],
} satisfies OptionsJest["overrides"];

/** Every construct here fits a shared file, but not a spec file. */
const SETUP_CODE = `import { afterEach, beforeEach, expect, it, jest } from "@rbxts/jest-globals";

jest.mock("../../src/network");

prepareWorld();

afterEach(() => {});

beforeEach(() => {});

export const assertions = {
	expectEmpty(size: number): void {
		expect(size).toBe(0);
	},
};

export function itShouldBeEmpty(size: number): void {
	it("should be empty", () => {
		expect(size).toBe(0);
	});
}
`;

const SPEC_ONLY_RULES = [
	"consistent-test-it",
	"no-export",
	"no-standalone-expect",
	"prefer-hooks-in-order",
	"require-hook",
	"require-top-level-describe",
];

type OnTestFinished = TestContext["onTestFinished"];

/**
 * Write the shared code to a project, as a helper and as a spec file.
 *
 * @param onTestFinished - Registers the removal of the project.
 * @returns The project directory.
 */
async function createProject(onTestFinished: OnTestFinished): Promise<string> {
	await fs.mkdir(OXLINT_FIXTURES_TEMP, { recursive: true });
	const directory = await fs.mkdtemp(path.join(OXLINT_FIXTURES_TEMP, "jest-test-folder-"));
	onTestFinished(async () => {
		await fs.rm(directory, { force: true, recursive: true });
	});

	await fs.mkdir(path.join(directory, "test", "helpers"), { recursive: true });
	await fs.mkdir(path.join(directory, "src"));
	for (const file of [SETUP, SPEC, SOURCE_HELPER, SOURCE_SPEC]) {
		await fs.writeFile(path.join(directory, file), SETUP_CODE);
	}

	await fs.writeFile(
		path.join(directory, "tsconfig.json"),
		JSON.stringify({ compilerOptions: { strict: true }, include: ["src", "test"] }),
	);

	return directory;
}

async function createEslint(directory: string, jest: OptionsJest): Promise<ESLint> {
	const composer = await eslintIsentinel({
		name: "test/jest-test-folder",
		gitignore: false,
		isInEditor: false,
		pnpm: false,
		spellCheck: false,
		test: { jest },
		typescript: { tsconfigPath: path.join(directory, "tsconfig.json") },
	});

	return new ESLint({
		cwd: directory,
		overrideConfig: [...composer],
		overrideConfigFile: true,
	});
}

/**
 * Lint one file with ESLint.
 *
 * @param directory - The project directory.
 * @param jest - The Jest options.
 * @param file - The file to lint, relative to the project.
 * @returns The names of the reported Jest rules, without the prefix.
 */
async function runEslint(
	directory: string,
	jest: OptionsJest,
	file: string,
): Promise<Array<string>> {
	const eslint = await createEslint(directory, jest);
	const [result] = await eslint.lintFiles([file]);

	return result!.messages
		.map(({ ruleId }) => ruleId ?? "fatal")
		.filter((rule) => rule === "fatal" || rule.startsWith("jest/"))
		.map((rule) => rule.replace("jest/", ""));
}

/**
 * Lint the project with oxlint.
 *
 * @param directory - The project directory.
 * @param jest - The Jest options.
 * @returns The reported Jest rules of a file, without the prefix.
 */
async function runOxlintJest(
	directory: string,
	jest: OptionsJest,
): Promise<(file: string) => Array<string>> {
	const config = await oxlintIsentinel({
		name: "test/jest-test-folder",
		isInEditor: false,
		spellCheck: false,
		test: { jest },
	});
	await fs.writeFile(path.join(directory, ".oxlintrc.json"), JSON.stringify(config));
	const diagnostics = runOxlint(directory);

	return (file) => {
		return diagnostics
			.filter((line) => line.startsWith(`${file.replaceAll("\\", "/")}:`))
			.flatMap((line) => /jest-js\(([^)]+)\)/u.exec(line)?.[1] ?? []);
	};
}

describe("jest in the test folder", () => {
	it("should lint a helper under ESLint", async ({ expect, onTestFinished }) => {
		expect.assertions(4);

		const directory = await createProject(onTestFinished);
		const helper = await runEslint(directory, { overrides: OVERRIDES }, SETUP);
		const spec = await runEslint(directory, { overrides: OVERRIDES }, SPEC);

		expect(helper).toContain("no-restricted-jest-methods");
		expect(helper).toContain("no-hooks");
		expect(helper.filter((rule) => SPEC_ONLY_RULES.includes(rule))).toStrictEqual([]);
		expect(spec).toStrictEqual(expect.arrayContaining(SPEC_ONLY_RULES));
	});

	it(
		"should lint a helper under oxlint",
		{ timeout: OXLINT_TIMEOUT },
		async ({ expect, onTestFinished }) => {
			expect.assertions(4);

			const directory = await createProject(onTestFinished);
			const reported = await runOxlintJest(directory, { overrides: OVERRIDES });
			const helper = reported(SETUP);

			expect(helper).toContain("no-restricted-jest-methods");
			expect(helper).toContain("no-hooks");
			expect(helper.filter((rule) => SPEC_ONLY_RULES.includes(rule))).toStrictEqual([]);
			expect(reported(SPEC)).toStrictEqual(expect.arrayContaining(SPEC_ONLY_RULES));
		},
	);

	it("should lint a JS helper that has no type information", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = await createProject(onTestFinished);
		const file = path.join("test", "helpers", "setup.js");
		await fs.writeFile(
			path.join(directory, file),
			'import { jest } from "@rbxts/jest-globals";\n\njest.mock("./network");\n',
		);

		await expect(runEslint(directory, { overrides: OVERRIDES }, file)).resolves.toContain(
			"no-restricted-jest-methods",
		);
	});

	it("should let an override turn a helper rule back on", async ({ expect, onTestFinished }) => {
		expect.assertions(1);

		const directory = await createProject(onTestFinished);

		await expect(
			runEslint(directory, { overrides: { "jest/no-export": "error" } }, SETUP),
		).resolves.toContain("no-export");
	});

	it("should keep the full rules for a spec that jest.ignores includes again", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = await createProject(onTestFinished);
		const ignores = ["**/test/**", "!**/test/*.spec.ts"];

		await expect(runEslint(directory, { ignores }, SPEC)).resolves.toStrictEqual(
			expect.arrayContaining(SPEC_ONLY_RULES),
		);
	});

	it("should lint the files of jest.helpers under ESLint", async ({ expect, onTestFinished }) => {
		expect.assertions(4);

		const directory = await createProject(onTestFinished);
		const jest = { helpers: ["src/**/*.ts"], overrides: OVERRIDES };
		const helper = await runEslint(directory, jest, SOURCE_HELPER);

		expect(helper).toStrictEqual(
			expect.arrayContaining(["no-hooks", "no-restricted-jest-methods"]),
		);
		expect(helper.filter((rule) => SPEC_ONLY_RULES.includes(rule))).toStrictEqual([]);
		await expect(runEslint(directory, jest, SOURCE_SPEC)).resolves.toStrictEqual(
			expect.arrayContaining(SPEC_ONLY_RULES),
		);
		await expect(runEslint(directory, jest, SETUP)).resolves.toStrictEqual([]);
	});

	it(
		"should lint the files of jest.helpers under oxlint",
		{ timeout: OXLINT_TIMEOUT },
		async ({ expect, onTestFinished }) => {
			expect.assertions(4);

			const directory = await createProject(onTestFinished);
			const reported = await runOxlintJest(directory, {
				helpers: ["src/**/*.ts"],
				overrides: OVERRIDES,
			});
			const helper = reported(SOURCE_HELPER);

			expect(helper).toStrictEqual(
				expect.arrayContaining(["no-hooks", "no-restricted-jest-methods"]),
			);
			expect(helper.filter((rule) => SPEC_ONLY_RULES.includes(rule))).toStrictEqual([]);
			expect(reported(SOURCE_SPEC)).toStrictEqual(expect.arrayContaining(SPEC_ONLY_RULES));
			expect(reported(SETUP)).toStrictEqual([]);
		},
	);

	it("should use jest.helpers together with jest.files", async ({ expect, onTestFinished }) => {
		expect.assertions(3);

		const directory = await createProject(onTestFinished);
		const jest = { files: ["test/helpers/**"], helpers: ["src/**/*.ts", "test/**/*.ts"] };
		const helper = await runEslint(directory, jest, SOURCE_SPEC);

		expect(helper).toContain("no-hooks");
		expect(helper.filter((rule) => SPEC_ONLY_RULES.includes(rule))).toStrictEqual([]);
		await expect(runEslint(directory, jest, SETUP)).resolves.toStrictEqual(
			expect.arrayContaining(SPEC_ONLY_RULES),
		);
	});

	it("should skip a helper outside jest.files under ESLint", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const directory = await createProject(onTestFinished);
		const jest = { files: ["**/*.spec.ts"], overrides: OVERRIDES };

		await expect(runEslint(directory, jest, SETUP)).resolves.toStrictEqual([]);
		await expect(runEslint(directory, jest, SPEC)).resolves.toContain(
			"no-restricted-jest-methods",
		);
	});

	it("should give a helper in jest.files every rule under ESLint", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(1);

		const directory = await createProject(onTestFinished);

		await expect(
			runEslint(directory, { files: ["test/helpers/**"] }, SETUP),
		).resolves.toStrictEqual(expect.arrayContaining(SPEC_ONLY_RULES));
	});

	it(
		"should skip a helper outside jest.files under oxlint",
		{ timeout: OXLINT_TIMEOUT },
		async ({ expect, onTestFinished }) => {
			expect.assertions(2);

			const directory = await createProject(onTestFinished);
			const reported = await runOxlintJest(directory, {
				files: ["**/*.spec.ts"],
				overrides: OVERRIDES,
			});

			expect(reported(SETUP)).toStrictEqual([]);
			expect(reported(SPEC)).toContain("no-restricted-jest-methods");
		},
	);
});
