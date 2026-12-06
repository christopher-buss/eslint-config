import { describe, it, vi } from "vitest";

import packageJson from "../package.json" with { type: "json" };
import type { OxlintConfig, OxlintFactoryOptions } from "../src/oxlint/index.ts";
import { isentinel } from "../src/oxlint/index.ts";
import { ensurePackages, findWorkspaceRootSync } from "../src/utils.ts";

vi.mock(import("../src/utils.ts"), async (importOriginal) => {
	const original = await importOriginal();
	return {
		...original,
		ensurePackages: vi.fn<typeof ensurePackages>(),
		findWorkspaceRootSync: vi.fn<typeof findWorkspaceRootSync>(original.findWorkspaceRootSync),
	};
});

type Options = Omit<OxlintFactoryOptions, "name">;

// `typescript.erasableOnly` is an explicit opt-in, so the factory does not
// prompt for the plugin it loads (#889).
const NOT_PROMPTED: ReadonlySet<string> = new Set(["eslint-plugin-erasable-syntax-only"]);

const OPTIONAL_PEERS = Object.entries(packageJson.peerDependenciesMeta)
	.filter(([name, meta]) => meta.optional && !NOT_PROMPTED.has(name))
	.map(([name]) => name);

const CASES: Array<[string, Options]> = [
	["roblox game", {}],
	["roblox: false", { roblox: false }],
	["scoped roblox", { roblox: { files: ["src/**"] } }],
	["scoped roblox with test", { roblox: { files: ["src/**"] }, test: true }],
	["test in a game", { test: true }],
	["test in an app", { test: true, type: "app" }],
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
	it.for(CASES)(
		"should ask for exactly the optional peers the config loads: %s",
		async ([, options], { expect }) => {
			expect.assertions(1);

			const { asked, config } = await build(options);

			expect(asked).toStrictEqual(registeredPeers(config));
		},
	);

	it("should wait for ensurePackages before it builds the config", async ({ expect }) => {
		expect.assertions(1);

		const order: Array<string> = [];
		vi.mocked(ensurePackages).mockImplementationOnce(async () => {
			await Promise.resolve();
			order.push("ensurePackages");
		});
		const actual = await vi.importActual<typeof import("../src/utils.ts")>("../src/utils.ts");
		vi.mocked(findWorkspaceRootSync).mockImplementationOnce((...args) => {
			order.push("build");
			return actual.findWorkspaceRootSync(...args);
		});

		await build({ roblox: false });

		expect(order.slice(0, 2)).toStrictEqual(["ensurePackages", "build"]);
	});

	it("should ask for nothing in native-only mode", async ({ expect }) => {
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
