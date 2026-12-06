import { ESLint } from "eslint";
import assert from "node:assert/strict";
import { describe, it } from "vitest";

import { isRecord } from "../src/guards.ts";
import { isentinel } from "../src/index.ts";

const HOST = "src/example.ts";
const MARKDOWN_BLOCK = "src/readme.md/0.ts";
const EXAMPLE_BLOCK = `${HOST}/0_isentinel-jsdoc-example.md/example.ts`;

const example = [
	"/**",
	" * Logs a value.",
	" *",
	" * @example",
	" * ```ts",
	" * var value = 1;",
	" * console.log(value);",
	" * ```",
	" */",
	'export const label = "Value";',
	"",
].join("\n");

async function createLinter({
	examples = true,
	fix = false,
	formatMarkdown = true,
	markdown = true,
	oxlint = false,
	stylistic = true,
}: {
	examples?: boolean;
	fix?: boolean;
	formatMarkdown?: boolean;
	markdown?: boolean;
	oxlint?: boolean;
	stylistic?: boolean;
} = {}): Promise<ESLint> {
	return new ESLint({
		fix,
		overrideConfig: [
			...(await isentinel({
				formatters: { markdown: formatMarkdown },
				gitignore: false,
				isInEditor: false,
				...(examples ? {} : { jsdoc: { examples: false } }),
				markdown,
				oxlint,
				pnpm: false,
				roblox: false,
				spellCheck: false,
				stylistic,
				type: "package",
				typescript: { typeAware: false },
			})),
		],
		overrideConfigFile: true,
	});
}

async function resolvedConfig(eslint: ESLint, file: string): Promise<Record<string, unknown>> {
	const config: unknown = await eslint.calculateConfigForFile(file);
	assert(isRecord(config));
	return config;
}

async function resolvedFence(eslint: ESLint, file: string): Promise<Record<string, unknown>> {
	const { languageOptions, processor, rules } = await resolvedConfig(eslint, file);
	assert(isRecord(languageOptions));
	return { parserOptions: languageOptions["parserOptions"], processor, rules };
}

describe("jsdoc TypeScript examples", () => {
	it("should preserve CRLF and support the typescript fence alias", async ({ expect }) => {
		expect.assertions(2);

		const eslint = await createLinter({ fix: true, stylistic: false });
		const source = example.replace("```ts", "```typescript").replaceAll("\n", "\r\n");
		const [result] = await eslint.lintText(source, { filePath: HOST });

		expect(result!.messages).toStrictEqual([]);
		expect(result!.output).toBe(source.replace("var value", "const value"));
	});

	it.for([false, true])(
		"should share Markdown fence rules with oxlint=%s",
		async (oxlint, { expect }) => {
			expect.assertions(3);

			const eslint = await createLinter({ oxlint });
			const fenceConfig = await resolvedFence(eslint, MARKDOWN_BLOCK);
			const exampleConfig = await resolvedFence(eslint, EXAMPLE_BLOCK);
			const [result] = await eslint.lintText(example, { filePath: HOST });

			expect(exampleConfig).toStrictEqual(fenceConfig);
			expect(exampleConfig["processor"]).toBeUndefined();
			expect(result!.messages).toContainEqual(
				expect.objectContaining({ line: 6, ruleId: "no-var" }),
			);
		},
	);

	it("should fix code and formatting inside the fence", async ({ expect }) => {
		expect.assertions(2);

		const eslint = await createLinter({ fix: true, oxlint: true });
		const [result] = await eslint.lintText(example.replace("value = 1", "value=1"), {
			filePath: HOST,
		});

		expect(result!.messages).toStrictEqual([]);
		expect(result!.output).toBe(example.replace("var value", "const value"));
	});

	it("should fix multiple TypeScript fences with prose and another language between them", async ({
		expect,
	}) => {
		expect.assertions(4);

		const eslint = await createLinter({ fix: true, stylistic: false });
		const source = [
			"/**",
			" * Logs two values.",
			" *",
			" * @example Start with one value.",
			" * ```ts",
			" * ```",
			" *",
			" * ```ts",
			" * var value = 1;",
			" * console.log(value);",
			" * ```",
			" *",
			" * Run the script.",
			" * ```sh",
			" * echo ready",
			" * ```",
			" *",
			" * Then log another value.",
			" * ```typescript",
			" * var otherValue = 2;",
			" * console.log(otherValue);",
			" * ```",
			" */",
			'export const label = "Value";',
			"",
		].join("\n");
		const shellFirst = source.replace(
			"@example Start with one value.",
			"@example\n * ```sh\n * echo setup\n * ```",
		);
		const [result] = await eslint.lintText(source, { filePath: HOST });
		const [shellFirstResult] = await eslint.lintText(shellFirst, { filePath: HOST });

		expect(result!.messages).toStrictEqual([]);
		expect(result!.output).toBe(source.replaceAll("* var ", "* const "));
		expect(shellFirstResult!.messages).toStrictEqual([]);
		expect(shellFirstResult!.output).toBe(shellFirst.replaceAll("* var ", "* const "));
	});

	it("should keep example formatting active when Markdown formatting is disabled", async ({
		expect,
	}) => {
		expect.assertions(3);

		const eslint = await createLinter({ fix: true, formatMarkdown: false });
		const source = example.replace("var value = 1", "const value=1");
		const markdown = ["# Example", "", "```ts", "const value=1;", "```", ""].join("\n");
		const [result] = await eslint.lintText(source, { filePath: HOST });
		const [markdownResult] = await eslint.lintText(markdown, { filePath: "src/readme.md" });

		expect(result!.messages).toStrictEqual([]);
		expect(result!.output).toBe(example.replace("var value", "const value"));
		expect(markdownResult!.output).toBeUndefined();
	});

	it("should share root file exemptions with Markdown fences", async ({ expect }) => {
		expect.assertions(1);

		const eslint = await createLinter();
		const markdownConfig = await resolvedFence(eslint, "README.md/0.ts");
		const exampleConfig = await resolvedFence(
			eslint,
			"eslint.config.ts/0_isentinel-jsdoc-example.md/example.ts",
		);

		expect(exampleConfig).toStrictEqual(markdownConfig);
	});

	it.for([false, true])(
		"should still apply the fence rules when markdown is disabled with oxlint=%s",
		async (oxlint, { expect }) => {
			expect.assertions(4);

			const withMarkdown = await createLinter({ oxlint });
			const withoutMarkdown = await createLinter({ fix: true, markdown: false, oxlint });
			const [result] = await withoutMarkdown.lintText(example, { filePath: HOST });
			const exampleConfig = await resolvedFence(withoutMarkdown, EXAMPLE_BLOCK);
			const fenceConfig = await resolvedFence(withMarkdown, MARKDOWN_BLOCK);
			const markdownConfig = await resolvedConfig(withoutMarkdown, "src/readme.md");

			expect(exampleConfig).toStrictEqual(fenceConfig);
			expect(markdownConfig["processor"]).toBeUndefined();
			expect(result!.messages).toStrictEqual([]);
			expect(result!.output).toBe(example.replace("var value", "const value"));
		},
	);

	it("should fix an example in a source file containing JSX", async ({ expect }) => {
		expect.assertions(2);

		const eslint = await createLinter({ fix: true, stylistic: false });
		const source = example.replace('"Value"', "<span>Value</span>");
		const [result] = await eslint.lintText(source, { filePath: "src/example.tsx" });

		expect(result!.messages).toStrictEqual([]);
		expect(result!.output).toBe(source.replace("var value", "const value"));
	});

	it("should allow disabling just the example processor", async ({ expect }) => {
		expect.assertions(3);

		const eslint = await createLinter({ examples: false });
		const [result] = await eslint.lintText(example, { filePath: HOST });
		const config = await resolvedConfig(eslint, HOST);
		const markdownConfig = await resolvedConfig(eslint, "src/readme.md");

		expect(result!.messages).toStrictEqual([]);
		expect(config["processor"]).toBeUndefined();
		expect(markdownConfig["processor"]).toBeDefined();
	});
});
