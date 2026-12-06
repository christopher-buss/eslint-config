import { ESLint } from "eslint";
import { describe, it } from "vitest";

import { isentinel } from "../src/index.ts";

const FILE = "readme.md";

async function createLinter(fix: boolean): Promise<ESLint> {
	return new ESLint({
		fix,
		overrideConfig: [
			...(await isentinel({
				formatters: { markdown: false },
				gitignore: false,
				isInEditor: false,
				oxlint: false,
				pnpm: false,
				roblox: false,
				spellCheck: false,
				type: "package",
				typescript: { typeAware: false },
			})),
		],
		overrideConfigFile: true,
	});
}

async function lint(source: string): Promise<{ messages: Array<string>; output: string }> {
	const linter = await createLinter(false);
	const fixer = await createLinter(true);
	const [result] = await linter.lintText(source, { filePath: FILE });
	const [fixed] = await fixer.lintText(source, { filePath: FILE });
	return {
		messages: (result?.messages ?? []).map(
			(message) => `${message.line}:${message.ruleId ?? "directive"}: ${message.message}`,
		),
		output: fixed?.output ?? source,
	};
}

function markdown(...lines: Array<string>): string {
	return [...lines, ""].join("\n");
}

const H1_DIRECTIVE = "<!-- eslint-disable markdown/no-multiple-h1 -->";
const DEBUGGER_DIRECTIVE = "<!-- eslint-disable no-debugger -->";

describe("markdown directives across passes", () => {
	it("should keep a Markdown directive placed before a code block", async ({ expect }) => {
		expect.assertions(2);

		const source = markdown(
			"# First",
			"",
			H1_DIRECTIVE,
			"",
			"```ts",
			"export const answer = 42;",
			"```",
			"",
			"# Second",
		);
		const { messages, output } = await lint(source);

		expect(messages).toStrictEqual([]);
		expect(output).toContain(H1_DIRECTIVE);
	});

	it("should keep a code directive the code block uses", async ({ expect }) => {
		expect.assertions(2);

		const source = markdown("# Title", "", DEBUGGER_DIRECTIVE, "", "```ts", "debugger;", "```");
		const { messages, output } = await lint(source);

		expect(messages).toStrictEqual([]);
		expect(output).toContain(DEBUGGER_DIRECTIVE);
	});

	it("should report a code directive the code block does not use", async ({ expect }) => {
		expect.assertions(2);

		const source = markdown(
			"# Title",
			"",
			DEBUGGER_DIRECTIVE,
			"",
			"```ts",
			"export const answer = 42;",
			"```",
		);
		const { messages, output } = await lint(source);

		expect(messages).toStrictEqual([
			"3:directive: Unused eslint-disable directive (no problems were reported from 'no-debugger').",
		]);
		expect(output).not.toContain(DEBUGGER_DIRECTIVE);
	});

	it("should report a Markdown directive before a code block that nothing uses", async ({
		expect,
	}) => {
		expect.assertions(2);

		const source = markdown(
			"# Title",
			"",
			H1_DIRECTIVE,
			"",
			"```ts",
			"export const answer = 42;",
			"```",
		);
		const { messages, output } = await lint(source);

		expect(messages).toStrictEqual([
			"3:directive: Unused eslint-disable directive (no problems were reported from 'markdown/no-multiple-h1').",
		]);
		expect(output).not.toContain(H1_DIRECTIVE);
	});

	it("should report a code directive in prose", async ({ expect }) => {
		expect.assertions(1);

		const { messages } = await lint(
			markdown("# Title", "", DEBUGGER_DIRECTIVE, "", "Some text."),
		);

		expect(messages).toStrictEqual([
			"3:directive: Unused eslint-disable directive (no problems were reported from 'no-debugger').",
		]);
	});

	it("should report a code directive inside the fence", async ({ expect }) => {
		expect.assertions(1);

		const { messages } = await lint(
			markdown(
				"# Title",
				"",
				"```ts",
				"/* eslint-disable no-debugger -- Stale. */",
				"export const answer = 42;",
				"```",
			),
		);

		expect(messages).toStrictEqual([
			"4:directive: Unused eslint-disable directive (no problems were reported from 'no-debugger').",
		]);
	});

	it("should keep a directive whose rules each pass uses in part", async ({ expect }) => {
		expect.assertions(2);

		const directive = "<!-- eslint-disable markdown/no-multiple-h1, no-debugger -->";
		const source = markdown(
			"# First",
			"",
			directive,
			"",
			"```ts",
			"debugger;",
			"```",
			"",
			"# Second",
		);
		const { messages, output } = await lint(source);

		expect(messages).toStrictEqual([]);
		expect(output).toContain(directive);
	});

	it("should report only the unused rule of a partly used directive", async ({ expect }) => {
		expect.assertions(2);

		const source = markdown(
			"# Title",
			"",
			"<!-- eslint-disable markdown/no-multiple-h1, no-debugger -->",
			"",
			"```ts",
			"debugger;",
			"```",
		);
		const { messages, output } = await lint(source);

		expect(messages).toStrictEqual([
			"3:directive: Unused eslint-disable directive (no problems were reported from 'markdown/no-multiple-h1').",
		]);
		expect(output).toContain("<!-- eslint-disable no-debugger -->");
	});
});
