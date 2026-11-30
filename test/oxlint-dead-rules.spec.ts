import { describe, it, vi } from "vitest";

import type { OptionsConfig, TypedFlatConfigItem } from "../src/eslint/types.ts";
import { isentinel } from "../src/index.ts";

const baseOptions = {
	gitignore: false,
	isAgent: false,
	isInEditor: false,
	pnpm: false,
	spellCheck: false,
} as const;

const warnOptions = { ...baseOptions, oxlintDeadRules: "warn" } as const;

const deadConsole: TypedFlatConfigItem = {
	name: "user/console",
	rules: { "no-console": "off" },
};

const DEAD_HEADER = "oxlint owns in hybrid mode";

async function collectDeadWarnings(
	options: Record<string, unknown>,
	...userConfigs: Array<TypedFlatConfigItem>
): Promise<Array<string>> {
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

	let messages: Array<string>;
	try {
		const composer = await isentinel(
			options as OptionsConfig & TypedFlatConfigItem & { namedConfigs?: false },
			...userConfigs,
		);
		void [...composer];
		messages = warn.mock.calls.map((call) => String(call[0]));
	} finally {
		warn.mockRestore();
	}

	return messages.filter((message) => message.includes(DEAD_HEADER));
}

describe("oxlint hybrid dead-rule warnings", () => {
	it("should warn when a trailing user config references a mapped rule", async ({ expect }) => {
		expect.assertions(3);

		const warnings = await collectDeadWarnings(
			{ ...warnOptions, oxlint: true },
			{
				name: "user/console",
				rules: { "no-console": "off" },
			},
		);

		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("no-console");
		expect(warnings[0]).toContain("user/console");
	});

	it("should warn for options-level rules as an unnamed config", async ({ expect }) => {
		expect.assertions(3);

		const warnings = await collectDeadWarnings({
			...warnOptions,
			oxlint: true,
			rules: { "no-console": "off" },
		});

		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("no-console");
		expect(warnings[0]).toContain("an unnamed config");
	});

	it("should warn for the oxfmt formatting rule", async ({ expect }) => {
		expect.assertions(2);

		const warnings = await collectDeadWarnings(
			{ ...warnOptions, oxlint: true },
			{
				name: "user/format",
				rules: { "oxfmt/oxfmt": "off" },
			},
		);

		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("oxfmt/oxfmt");
	});

	it("should not warn for Markdown-scoped user configs", async ({ expect }) => {
		expect.assertions(1);

		const warnings = await collectDeadWarnings(
			{ ...warnOptions, oxlint: true },
			{
				name: "user/markdown",
				files: ["**/*.md/**"],
				rules: { "no-console": "error" },
			},
		);

		expect(warnings).toStrictEqual([]);
	});

	it("should not warn for rules that stay in ESLint", async ({ expect }) => {
		expect.assertions(1);

		const warnings = await collectDeadWarnings(
			{ ...warnOptions, oxlint: true },
			{
				name: "user/stays",
				// oxlint-disable-next-line typescript/no-deprecated -- Used to test that ESLint rules don't warn in hybrid mode
				rules: { "eslint-comments/no-unused-disable": "off" },
			},
		);

		expect(warnings).toStrictEqual([]);
	});

	it("should not warn when oxlint hybrid mode is disabled", async ({ expect }) => {
		expect.assertions(1);

		const warnings = await collectDeadWarnings(
			{ ...warnOptions, oxlint: false },
			{
				name: "user/console",
				rules: { "no-console": "off" },
			},
		);

		expect(warnings).toStrictEqual([]);
	});

	it("should be suppressible via oxlintDeadRules", async ({ expect }) => {
		expect.assertions(1);

		const warnings = await collectDeadWarnings(
			{ ...baseOptions, oxlint: true, oxlintDeadRules: "off" },
			deadConsole,
		);

		expect(warnings).toStrictEqual([]);
	});

	it("should be suppressible via the deprecated oxlintWarnDeadRules", async ({ expect }) => {
		expect.assertions(1);

		const warnings = await collectDeadWarnings(
			{ ...baseOptions, oxlint: true, oxlintWarnDeadRules: false },
			deadConsole,
		);

		expect(warnings).toStrictEqual([]);
	});
});

describe("oxlint hybrid dead-rule severity", () => {
	it("should throw by default outside an editor", async ({ expect }) => {
		expect.assertions(1);

		await expect(
			collectDeadWarnings({ ...baseOptions, oxlint: true }, deadConsole),
		).rejects.toThrow(
			/oxlint owns in hybrid mode[\s\S]*"no-console" in config "user\/console"/,
		);
	});

	it("should only warn by default in an editor", async ({ expect }) => {
		expect.assertions(2);

		const warnings = await collectDeadWarnings(
			{ ...baseOptions, isInEditor: true, oxlint: true },
			deadConsole,
		);

		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("no-console");
	});

	it("should throw in an editor when oxlintDeadRules is error", async ({ expect }) => {
		expect.assertions(1);

		await expect(
			collectDeadWarnings(
				{ ...baseOptions, isInEditor: true, oxlint: true, oxlintDeadRules: "error" },
				deadConsole,
			),
		).rejects.toThrow(DEAD_HEADER);
	});

	it("should only warn outside an editor when oxlintDeadRules is warn", async ({ expect }) => {
		expect.assertions(1);

		const warnings = await collectDeadWarnings(
			{ ...baseOptions, oxlint: true, oxlintDeadRules: "warn" },
			deadConsole,
		);

		expect(warnings).toHaveLength(1);
	});

	it("should prefer oxlintDeadRules over the deprecated option", async ({ expect }) => {
		expect.assertions(1);

		await expect(
			collectDeadWarnings(
				{
					...baseOptions,
					oxlint: true,
					oxlintDeadRules: "error",
					oxlintWarnDeadRules: false,
				},
				deadConsole,
			),
		).rejects.toThrow(DEAD_HEADER);
	});

	it("should not throw when no entry is dead", async ({ expect }) => {
		expect.assertions(1);

		await expect(collectDeadWarnings({ ...baseOptions, oxlint: true })).resolves.toStrictEqual(
			[],
		);
	});
});
