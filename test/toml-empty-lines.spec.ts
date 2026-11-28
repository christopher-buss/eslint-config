import stylistic from "@stylistic/eslint-plugin";

import { ESLint } from "eslint";
import path from "node:path";
import { describe, it } from "vitest";

import { toml } from "../src/eslint/configs/toml.ts";
import type { OptionsStylistic } from "../src/eslint/types.ts";

const VIRTUAL_FILE = path.join(import.meta.dirname, "empty-lines.toml");

const RULES = new Set(["style/eol-last", "style/no-multiple-empty-lines"]);

/**
 * Lints a TOML snippet against the preset's TOML configs.
 *
 * @param code - The TOML source.
 * @param options - The options passed to the TOML config factory.
 * @returns The rule and line of each blank-line or final-newline report.
 */
async function lint(
	code: string,
	options: OptionsStylistic & { formatted?: boolean } = {},
): Promise<Array<string>> {
	const eslint = new ESLint({
		overrideConfig: [{ plugins: { style: stylistic } }, ...(await toml(options))],
		overrideConfigFile: true,
	});
	const [result] = await eslint.lintText(code, { filePath: VIRTUAL_FILE });

	return (result?.messages ?? [])
		.filter((message) => message.ruleId !== null && RULES.has(message.ruleId))
		.map((message) => `${message.ruleId}:${message.line}`);
}

describe("toml empty lines", () => {
	it("should accept a file with single blank lines and one final newline", async ({ expect }) => {
		expect.assertions(1);

		await expect(lint('a = "1"\n\n[b]\nc = "2"\n')).resolves.toStrictEqual([]);
	});

	it("should reject a blank line at the start of the file", async ({ expect }) => {
		expect.assertions(1);

		await expect(lint('\na = "1"\n')).resolves.toStrictEqual([
			"style/no-multiple-empty-lines:1",
		]);
	});

	it("should reject more than one blank line in a row", async ({ expect }) => {
		expect.assertions(1);

		await expect(lint('a = "1"\n\n\n[b]\nc = "2"\n')).resolves.toStrictEqual([
			"style/no-multiple-empty-lines:3",
		]);
	});

	it("should reject a blank line at the end of the file", async ({ expect }) => {
		expect.assertions(1);

		await expect(lint('a = "1"\n\n')).resolves.toStrictEqual([
			"style/no-multiple-empty-lines:2",
		]);
	});

	it("should require a final newline", async ({ expect }) => {
		expect.assertions(1);

		await expect(lint('a = "1"')).resolves.toStrictEqual(["style/eol-last:1"]);
	});

	it("should check blank lines but leave the final newline to oxfmt", async ({ expect }) => {
		expect.assertions(2);

		await expect(lint('\na = "1"', { formatted: true })).resolves.toStrictEqual([
			"style/no-multiple-empty-lines:1",
		]);
		await expect(lint('a = "1"\n\n\nb = "2"\n', { formatted: true })).resolves.toStrictEqual([
			"style/no-multiple-empty-lines:3",
		]);
	});

	it("should not check blank lines without stylistic rules", async ({ expect }) => {
		expect.assertions(1);

		await expect(lint('\na = "1"\n\n\nb = "2"', { stylistic: false })).resolves.toStrictEqual(
			[],
		);
	});
});
