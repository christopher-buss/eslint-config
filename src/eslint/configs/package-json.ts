import { GLOB_PACKAGE_JSON, GLOB_PACKAGE_JSON_ROOT } from "../../globs.ts";
import { findWorkspaceRoot, interopDefault } from "../../utils.ts";
import { deferInExplainMode } from "../explain.ts";
import { lazyPlugin } from "../lazy-plugin.ts";
import type {
	OptionsHasRoblox,
	OptionsPackageJson,
	OptionsProjectType,
	OptionsStylistic,
	TypedFlatConfigItem,
} from "../types.ts";

export async function packageJson({
	allowedScopes,
	roblox = true,
	scope,
	stylistic = true,
	type = "game",
}: OptionsHasRoblox & OptionsPackageJson & OptionsProjectType & OptionsStylistic = {}): Promise<
	Array<TypedFlatConfigItem>
> {
	const pluginPackageJson = lazyPlugin("eslint-plugin-package-json");
	const [jsoncEslintParser, rootDirectory] = await Promise.all([
		deferInExplainMode("jsonc-eslint-parser", async () => {
			return interopDefault(import("jsonc-eslint-parser"));
		}),
		findWorkspaceRoot(),
	]);

	const rootOverride: TypedFlatConfigItem = {
		name: "isentinel/package-json/root",
		files: [GLOB_PACKAGE_JSON_ROOT],
		languageOptions: {
			parser: jsoncEslintParser,
		},
		rules: {
			"package-json/require-devEngines": ["error", { ignorePrivate: false }],
		},
	};

	return [
		{
			name: "isentinel/package-json/setup",
			plugins: {
				"package-json": pluginPackageJson,
			},
		},
		{
			name: "isentinel/package-json",
			files: [GLOB_PACKAGE_JSON],
			languageOptions: {
				parser: jsoncEslintParser,
			},
			rules: {
				"package-json/consistent-package-manager-declaration": [
					"error",
					{ prefer: "devEngines" },
				],
				"package-json/consistent-property-aliases": "error",
				"package-json/no-empty-fields": "error",
				"package-json/no-local-dependencies": ["error", { ignorePrivate: false }],
				"package-json/no-redundant-files": "error",
				"package-json/no-redundant-publishConfig": "error",
				"package-json/prefer-rolling-workspace-spec": "error",
				"package-json/repository-shorthand": "error",
				"package-json/require-type": "error",
				"package-json/restrict-private-properties": "error",
				"package-json/restrict-top-level-properties": [
					"error",
					{
						ban: [
							{
								message: "Configure pnpm options in pnpm-workspace.yaml.",
								property: "pnpm",
							},
							{
								message: "Configure prettier options in eslint config",
								property: "prettier",
							},
							{
								message: "Configure commitlint in a dedicated config file.",
								property: "commitlint",
							},
							{
								message: "Configure ESLint in a dedicated config file.",
								property: "eslintConfig",
							},
							{
								message: "Configure Jest in a dedicated config file.",
								property: "jest",
							},
							{
								message: "Configure lint-staged in a dedicated config file.",
								property: "lint-staged",
							},
							{
								message: "Configure Renovate in a renovate config file.",
								property: "renovate",
							},
							{
								message: "Configure nx in the nx.json file.",
								property: "nx",
							},
							{
								message:
									"Configure simple-git-hooks in simple-git-hooks config file.",
								property: "simple-git-hooks",
							},
							{
								message: "Configure release-it in a dedicated config file.",
								property: "release-it",
							},
							{
								message: "Configure Stylelint in a dedicated config file.",
								property: "stylelint",
							},
							{
								message: "Configure TypeDoc in a dedicated config file.",
								property: "typedoc",
							},
						],
					},
				],
				"package-json/specify-peers-locally": "error",
				"package-json/unique-dependencies": "error",
				"package-json/valid-author": "off",
				"package-json/valid-bin": "error",
				"package-json/valid-browser": "error",
				"package-json/valid-bugs": "error",
				"package-json/valid-bundleDependencies": "error",
				"package-json/valid-config": "error",
				"package-json/valid-contributors": "error",
				"package-json/valid-cpu": "error",
				"package-json/valid-dependencies": "error",
				"package-json/valid-description": "error",
				"package-json/valid-devDependencies": "error",
				"package-json/valid-devEngines": "error",
				"package-json/valid-directories": "error",
				"package-json/valid-engines": "error",
				"package-json/valid-exports": "error",
				"package-json/valid-files": "error",
				"package-json/valid-funding": "error",
				"package-json/valid-gypfile": "error",
				"package-json/valid-homepage": "error",
				"package-json/valid-keywords": "error",
				"package-json/valid-libc": "error",
				"package-json/valid-license": "error",
				"package-json/valid-main": "error",
				"package-json/valid-man": "error",
				"package-json/valid-module": "error",
				"package-json/valid-name": "error",
				"package-json/valid-optionalDependencies": "error",
				"package-json/valid-os": "error",
				"package-json/valid-packageManager": "error",
				"package-json/valid-peerDependencies": "error",
				"package-json/valid-peerDependenciesMeta": "error",
				"package-json/valid-peerDependenciesMeta-relationship": "error",
				"package-json/valid-private": "error",
				"package-json/valid-publishConfig": "error",
				"package-json/valid-repository": "error",
				"package-json/valid-repository-directory": "error",
				"package-json/valid-scripts": "error",
				"package-json/valid-sideEffects": "error",
				"package-json/valid-type": "error",
				"package-json/valid-version": "error",
				"package-json/valid-workspaces": "error",

				...(stylistic !== false
					? {
							"package-json/bin-name-casing": "error",
							"package-json/exports-subpaths-style": [
								"error",
								{ prefer: "explicit" },
							],
							"package-json/order-properties": "error",
							"package-json/scripts-name-casing": "error",
							"package-json/sort-collections": "error",
						}
					: {}),

				...(type === "package"
					? {
							"package-json/require-attribution": ["error", { ignorePrivate: true }],
							"package-json/require-bugs": ["error", { ignorePrivate: true }],
							"package-json/require-description": "error",
							"package-json/require-exports": ["error", { ignorePrivate: true }],
							"package-json/require-files": ["error", { ignorePrivate: true }],
							"package-json/require-homepage": ["error", { ignorePrivate: true }],
							"package-json/require-keywords": ["error", { ignorePrivate: true }],
							"package-json/require-license": ["error", { ignorePrivate: true }],
							"package-json/require-name": "error",
							"package-json/require-package-json-export": "error",
							"package-json/require-repository": ["error", { ignorePrivate: true }],
							"package-json/require-types": ["error", { ignorePrivate: true }],
							"package-json/require-version": "error",
						}
					: {}),

				...(type === "package" && !roblox
					? {
							"package-json/require-engines": "error",
							"package-json/require-sideEffects": ["error", { ignorePrivate: true }],
						}
					: {}),

				...(scope !== undefined || allowedScopes !== undefined
					? {
							"package-json/prefer-scoped-name": [
								"error",
								{
									...(allowedScopes !== undefined
										? { allowed: allowedScopes }
										: {}),
									...(scope !== undefined ? { preferred: scope } : {}),
								},
							],
						}
					: {}),
			},
		},
		{ ...rootOverride, basePath: rootDirectory },
	];
}
