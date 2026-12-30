import { ESLint } from "eslint";
import { describe, it } from "vitest";

import { isRecord } from "../src/guards.ts";
import type { OptionsConfig } from "../src/index.ts";
import { isentinel } from "../src/index.ts";

type RobloxOptions = NonNullable<OptionsConfig["roblox"]>;

/**
 * The type-aware Roblox rules, which need type information.
 */
const TYPE_AWARE_ROBLOX_RULES = [
	"roblox/lua-truthiness",
	"roblox/no-array-pairs",
	"roblox/size-method",
	"sentinel/explicit-size-check",
];

/**
 * The type-aware Roblox rules ESLint enables for a file.
 *
 * @param roblox - The `roblox` option under test.
 * @param filePath - The file to resolve the config for.
 * @returns The enabled rule ids, sorted.
 */
async function enabledTypeAwareRules(
	roblox: RobloxOptions,
	filePath: string,
): Promise<Array<string>> {
	const configs = await isentinel({
		gitignore: false,
		isInEditor: false,
		pnpm: false,
		roblox,
		spellCheck: false,
	});
	const eslint = new ESLint({
		overrideConfig: configs,
		overrideConfigFile: true,
	});
	const config: unknown = await eslint.calculateConfigForFile(filePath);
	const rules = isRecord(config) && isRecord(config["rules"]) ? config["rules"] : {};

	return TYPE_AWARE_ROBLOX_RULES.filter((rule) => {
		const entry = rules[rule];
		const severity: unknown = Array.isArray(entry) ? entry[0] : entry;
		return severity !== undefined && severity !== "off" && severity !== 0;
	}).toSorted();
}

const enabled = TYPE_AWARE_ROBLOX_RULES.toSorted();

describe("roblox.files scope", () => {
	it("should not apply type-aware Roblox rules outside roblox.files", async ({ expect }) => {
		expect.assertions(2);

		const roblox = { files: ["src/**/*.ts"] };

		expect(await enabledTypeAwareRules(roblox, "scripts/example.ts")).toStrictEqual([]);
		expect(await enabledTypeAwareRules(roblox, "src/example.ts")).toStrictEqual(enabled);
	});

	it("should keep an explicit filesTypeAware when roblox.files is set", async ({ expect }) => {
		expect.assertions(2);

		const roblox = {
			files: ["src/**/*.ts"],
			filesTypeAware: ["scripts/**/*.ts"],
		};

		expect(await enabledTypeAwareRules(roblox, "scripts/example.ts")).toStrictEqual(enabled);
		expect(await enabledTypeAwareRules(roblox, "src/example.ts")).toStrictEqual([]);
	});

	it("should keep the default type-aware scope when roblox.files is not set", async ({
		expect,
	}) => {
		expect.assertions(2);

		expect(await enabledTypeAwareRules({}, "src/example.ts")).toStrictEqual(enabled);
		expect(await enabledTypeAwareRules({}, "example.ts")).toStrictEqual([]);
	});
});
