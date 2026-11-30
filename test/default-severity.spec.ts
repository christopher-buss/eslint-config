import { describe, it, vi } from "vitest";

import { isentinel } from "../src/index.ts";
import { isentinel as oxlintIsentinel } from "../src/oxlint/index.ts";
import type { OxlintFactoryOptions } from "../src/oxlint/index.ts";

interface Case {
	defaultSeverity?: "error" | "warn";
	isInEditor: boolean;
}

const USER_RULES = { "eqeqeq": "warn", "sonar/todo-tag": "warn" } as const;

/** Severity of every rule in the resolved config, last entry wins. */
type Severities = Record<string, unknown>;

function collect(target: Severities, rules: Record<string, unknown> | undefined): void {
	const entries = Object.entries(rules ?? {});
	for (const [rule, value] of entries) {
		if (value !== undefined) {
			target[rule] = Array.isArray(value) ? (value[0] as unknown) : value;
		}
	}
}

async function eslintSeverities(options: Case): Promise<Severities> {
	const composer = await isentinel(
		{
			name: "test/severity",
			gitignore: false,
			pnpm: false,
			spellCheck: false,
			...options,
		},
		{ name: "test/severity/user", rules: USER_RULES },
	);
	const severities: Severities = {};
	for (const config of [...composer]) {
		collect(severities, config.rules);
	}

	return severities;
}

function oxlintSeverities(options: Case): Severities {
	const base: OxlintFactoryOptions = {
		name: "test/severity",
		formatters: false,
		gitignore: false,
		roblox: false,
		spellCheck: false,
		type: "package",
		...options,
	};
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	try {
		const config = oxlintIsentinel(base, {
			name: "test/severity/user",
			files: ["**/*.ts"],
			rules: USER_RULES,
		});
		const severities: Severities = {};
		collect(severities, config.rules);
		const overrides = config.overrides ?? [];
		for (const override of overrides) {
			collect(severities, override.rules);
		}

		return severities;
	} finally {
		warn.mockRestore();
	}
}

const factories = [
	["eslint", eslintSeverities],
	["oxlint", async (options: Case) => oxlintSeverities(options)],
] as const;

describe.for(factories)("%s default severity", ([, resolve]) => {
	it("keeps warn in the editor", async ({ expect }) => {
		expect.assertions(1);

		const severities = await resolve({ isInEditor: true });

		expect(severities["eqeqeq"]).toBe("warn");
	});

	it("promotes warn to error outside the editor", async ({ expect }) => {
		expect.assertions(1);

		const severities = await resolve({ isInEditor: false });

		expect(severities["eqeqeq"]).toBe("error");
	});

	it("lets an explicit defaultSeverity win outside the editor", async ({ expect }) => {
		expect.assertions(1);

		const severities = await resolve({ defaultSeverity: "warn", isInEditor: false });

		expect(severities["eqeqeq"]).toBe("warn");
	});

	it("leaves sonar/todo-tag out of the promotion", async ({ expect }) => {
		expect.assertions(1);

		const severities = await resolve({ isInEditor: false });

		expect(severities["sonar/todo-tag"]).toBe("warn");
	});

	it("resolves the same config under an agent session", async ({ expect, onTestFinished }) => {
		expect.assertions(1);

		onTestFinished(() => {
			vi.unstubAllEnvs();
		});

		const plain = await resolve({ isInEditor: false });
		vi.stubEnv("CLAUDECODE", "1");
		vi.stubEnv("AI_AGENT", "1");
		const agent = await resolve({ isInEditor: false });

		expect(agent).toStrictEqual(plain);
	});
});
