import { ESLint } from "eslint";
import path from "node:path";
import { describe, it } from "vitest";

import { isentinel } from "../src/eslint/factory.ts";

describe("vitest typecheck in markdown", () => {
	it("turns typecheck off for code blocks only", async ({ expect }) => {
		expect.assertions(2);

		const eslint = new ESLint({
			cwd: import.meta.dirname,
			overrideConfig: await isentinel({
				roblox: false,
				test: { vitest: { typecheck: true } },
			}),
			overrideConfigFile: true,
		});

		const block: unknown = await eslint.calculateConfigForFile(
			path.join(import.meta.dirname, "__tests__/readme.md/0.ts"),
		);
		const spec: unknown = await eslint.calculateConfigForFile(
			path.join(import.meta.dirname, "example.spec.ts"),
		);

		expect(block).toMatchObject({ settings: { vitest: { typecheck: false } } });
		expect(spec).toMatchObject({ settings: { vitest: { typecheck: true } } });
	});
});
