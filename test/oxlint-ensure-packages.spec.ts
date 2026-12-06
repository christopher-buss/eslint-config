import { describe, it, vi } from "vitest";

import packageJson from "../package.json" with { type: "json" };
import type { OxlintConfig, OxlintFactoryOptions } from "../src/oxlint/index.ts";
import { isentinel } from "../src/oxlint/index.ts";
import { ensurePackages } from "../src/utils.ts";

vi.mock(import("../src/utils.ts"), async (importOriginal) => {
	return { ...(await importOriginal()), ensurePackages: vi.fn<typeof ensurePackages>() };
});

type Options = Omit<OxlintFactoryOptions, "name">;

const OPTIONAL_PEERS = Object.entries(packageJson.peerDependenciesMeta)
	.filter(([, meta]) => meta.optional)
	.map(([name]) => name);

const CASES: Array<[string, Options]> = [
	["roblox game", {}],
	["roblox: false", { roblox: false }],
	["scoped roblox", { roblox: { files: ["src/**"] } }],
	["test in a game", { test: true }],
	["jest extended", { test: { jest: { extended: true } } }],
	["test in a package", { roblox: false, test: true, type: "package" }],
	["vitest extended", { roblox: false, test: { vitest: { extended: true } }, type: "package" }],
	["react", { react: true }],
	["react without stylistic", { react: true, stylistic: false }],
	["react testing", { react: { testing: true } }],
	["eslintPlugin", { eslintPlugin: true }],
	["projectStructure", { projectStructure: true }],
	["erasableOnly", { typescript: { erasableOnly: true } }],
];

/**
 * Build a config with a fresh `ensurePackages` mock.
 *
 * @param options - The factory options.
 * @returns The config and the packages the factory asked for.
 */
async function build(options: Options): Promise<{ asked: Array<string>; config: OxlintConfig }> {
	vi.mocked(ensurePackages).mockClear();
	const config = await isentinel({
		name: "test/ensure-packages",
		isInEditor: false,
		spellCheck: false,
		...options,
	});
	const asked = vi
		.mocked(ensurePackages)
		.mock.calls.flatMap(([packages]) => packages)
		.filter((name) => name !== undefined)
		.sort();

	return { asked, config };
}

/**
 * The optional peers whose jsPlugin the config registers.
 *
 * @param config - The generated config.
 * @returns The package names, sorted.
 */
function registeredPeers(config: OxlintConfig): Array<string> {
	const specifiers = (config.jsPlugins ?? []).map((entry) => {
		return typeof entry === "string" ? entry : entry.specifier;
	});

	return OPTIONAL_PEERS.filter((name) => {
		return specifiers.some((specifier) => specifier.includes(`/node_modules/${name}/`));
	}).sort();
}

describe("oxlint ensurePackages", () => {
	it("asks for eslint-plugin-n when node rules run", async ({ expect }) => {
		expect.assertions(1);

		const { asked } = await build({ roblox: false });

		expect(asked).toStrictEqual(["eslint-plugin-n"]);
	});

	it.for(CASES)(
		"asks for exactly the optional peers the config loads: %s",
		async ([, options], { expect }) => {
			expect.assertions(1);

			const { asked, config } = await build(options);

			expect(asked).toStrictEqual(registeredPeers(config));
		},
	);

	it("asks for nothing in native-only mode", async ({ expect }) => {
		expect.assertions(1);

		await build({
			eslintPlugin: true,
			jsPlugins: false,
			projectStructure: true,
			react: { testing: true },
			roblox: false,
			test: { jest: { extended: true }, vitest: { extended: true } },
			typescript: { erasableOnly: true },
		});

		expect(ensurePackages).not.toHaveBeenCalled();
	});
});
