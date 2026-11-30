import { ESLint } from "eslint";
import path from "node:path";
import { describe, it } from "vitest";

import { isentinel } from "../src/eslint/factory.ts";
import type { OptionsConfig } from "../src/eslint/types.ts";

const RULE = "no-restricted-syntax";

/**
 * Lints a snippet against the full preset and keeps only the
 * `no-restricted-syntax` reports.
 *
 * @param options - Factory options.
 * @param file - The virtual file, relative to this directory.
 * @param code - The source.
 * @returns The reported lines.
 */
async function lint(options: OptionsConfig, file: string, code: string): Promise<Array<number>> {
	const eslint = new ESLint({
		cwd: import.meta.dirname,
		overrideConfig: await isentinel(options),
		overrideConfigFile: true,
	});
	const [result] = await eslint.lintText(code, {
		filePath: path.join(import.meta.dirname, file),
	});

	return (result?.messages ?? [])
		.filter((message) => message.ruleId === RULE)
		.map((message) => message.line);
}

const CODE = "const enum Kind {\n\tA,\n}\n\nexport const kind = Kind.A;\n";

describe("no-restricted-syntax", () => {
	it.for([
		{ file: "restricted.ts", type: "package" },
		{ file: "src/restricted.ts", type: "game" },
	] as const)("reports a const enum in $file ($type)", async ({ file, type }, { expect }) => {
		expect.assertions(1);

		await expect(lint({ type, typeAware: false }, file, CODE)).resolves.toStrictEqual([1]);
	});
});
