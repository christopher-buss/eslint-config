import tsParser from "@typescript-eslint/parser";

import { ESLint } from "eslint";
import path from "node:path";
import { describe, it } from "vitest";

import { naming } from "../src/eslint/configs/naming.ts";
import type { TypedFlatConfigItem } from "../src/eslint/types.ts";

const RULE_ID = "flawless/naming-convention";
const TSCONFIG = path.join(import.meta.dirname, "..", "tsconfig.json");

/**
 * Lints a snippet with the naming config's own rule entries, so the selectors
 * under test are the ones the preset emits.
 *
 * @param code - The source to lint.
 * @param extension - The file extension, which picks the `.ts` or `.tsx`
 *   entry.
 * @returns The names the rule rejected.
 */
async function lint(code: string, extension: "ts" | "tsx"): Promise<Array<string>> {
	const configs: Array<TypedFlatConfigItem> = [
		...naming({ tsconfigPath: TSCONFIG }),
		{
			files: ["**/*.ts", "**/*.tsx"],
			languageOptions: {
				parser: tsParser,
				parserOptions: {
					ecmaFeatures: { jsx: extension === "tsx" },
					projectService: { allowDefaultProject: ["test/override.ts*"] },
					tsconfigRootDir: path.dirname(TSCONFIG),
				},
			},
		},
	];

	const eslint = new ESLint({
		overrideConfig: configs,
		overrideConfigFile: true,
		warnIgnored: false,
	});
	const results = await eslint.lintText(code, {
		filePath: path.join(import.meta.dirname, `override.${extension}`),
	});

	return results
		.flatMap((result) => result.messages)
		.filter((message) => message.ruleId === RULE_ID)
		.map((message) => message.message);
}

describe.for(["ts", "tsx"] as const)("naming override members (.%s)", (extension) => {
	it("should accept override members the base class names", async ({ expect }) => {
		expect.assertions(1);

		const code = `
			export class Child extends Base {
				protected override _flag = 1;
				protected static override readonly _version = 1;
				constructor(protected override _id: number) {
					super();
				}
				protected override get _size(): number {
					return 1;
				}
				protected override _read(): void {}
				protected override accessor _value = 1;
			}
		`;

		await expect(lint(code, extension)).resolves.toStrictEqual([]);
	});

	it("should still reject a property without override", async ({ expect }) => {
		expect.assertions(1);

		const code = `
			export class Child {
				protected _flag = 1;
			}
		`;

		await expect(lint(code, extension)).resolves.toStrictEqual([
			expect.stringContaining("_flag"),
		]);
	});

	it("should still reject a method without override", async ({ expect }) => {
		expect.assertions(1);

		const code = `
			export class Child {
				protected _read(): void {}
			}
		`;

		await expect(lint(code, extension)).resolves.toStrictEqual([
			expect.stringContaining("_read"),
		]);
	});
});
