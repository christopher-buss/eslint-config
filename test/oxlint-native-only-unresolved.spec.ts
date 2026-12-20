import { describe, it, vi } from "vitest";

import { isentinel } from "../src/oxlint/index.ts";

vi.mock(import("../src/oxlint/adapters.ts"), async (importOriginal) => {
	const actual = await importOriginal();
	return {
		...actual,
		oxlintJsPlugins: {
			...actual.oxlintJsPlugins,
			"jest-js": "eslint-plugin-isentinel-missing-jest",
			"landmines": "eslint-plugin-isentinel-missing-landmines",
			"vitest-js": "eslint-plugin-isentinel-missing-vitest",
		},
	};
});

describe("native-only mode", () => {
	it("should build when the test jsPlugin packages are not installed", async ({ expect }) => {
		expect.assertions(1);

		await expect(
			isentinel({
				name: "test/native-only-unresolved",
				gitignore: false,
				isInEditor: false,
				jsPlugins: false,
				test: { jest: true, vitest: true },
			}),
		).resolves.toBeDefined();
	});
});
