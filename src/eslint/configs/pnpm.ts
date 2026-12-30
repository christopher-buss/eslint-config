import { findUp } from "find-up-simple";
import fs from "node:fs/promises";

import { GLOB_PACKAGE_JSON } from "../../globs.ts";
import { ensurePackages, interopDefault } from "../../utils.ts";
import { deferInExplainMode } from "../explain.ts";
import { lazyPlugin } from "../lazy-plugin.ts";
import type { OptionsIsInEditor, OptionsPnpm, TypedFlatConfigItem } from "../types.ts";

export async function pnpm(
	options: OptionsPnpm & Required<OptionsIsInEditor>,
): Promise<Array<TypedFlatConfigItem>> {
	await ensurePackages(["eslint-plugin-pnpm"]);

	const pluginPnpm = lazyPlugin("eslint-plugin-pnpm");
	const [yamlParser, jsoncParser] = await Promise.all([
		deferInExplainMode("yaml-eslint-parser", async () => {
			return interopDefault(import("yaml-eslint-parser"));
		}),
		deferInExplainMode("jsonc-eslint-parser", async () => {
			return interopDefault(import("jsonc-eslint-parser"));
		}),
	]);

	const { catalogs = await detectCatalogUsage(), isInEditor } = options;

	return [
		{
			name: "isentinel/pnpm/setup",
			plugins: {
				pnpm: pluginPnpm,
			},
		},
		{
			name: "isentinel/pnpm/package-json",
			files: [GLOB_PACKAGE_JSON],
			languageOptions: {
				parser: jsoncParser,
			},
			rules: {
				...(catalogs
					? {
							"pnpm/json-enforce-catalog": ["error", { autofix: !isInEditor }],
						}
					: {}),
				"pnpm/json-prefer-workspace-settings": ["error", { autofix: !isInEditor }],
				"pnpm/json-valid-catalog": ["error", { autofix: !isInEditor }],
			},
			settings: {
				pnpm: {
					ensureWorkspaceFile: true,
				},
			},
		},
		{
			name: "isentinel/pnpm/pnpm-workspace-yaml",
			files: ["pnpm-workspace.yaml"],
			languageOptions: {
				parser: yamlParser,
			},
			plugins: {
				pnpm: pluginPnpm,
			},
			rules: {
				"pnpm/yaml-enforce-settings": [
					"error",
					{
						settings: {
							catalogMode: "prefer",
							cleanupUnusedCatalogs: true,
							minimumReleaseAgeExcludePrune: true,
							shellEmulator: true,
							trustPolicy: "no-downgrade",
							trustPolicyIgnoreAfter: 10080,
						},
					},
				],
				"pnpm/yaml-no-anonymous-catalog": ["error"],
				"pnpm/yaml-no-duplicate-catalog-item": "error",
				"pnpm/yaml-no-unused-catalog-item": "error",
			},
		},
	];
}

async function detectCatalogUsage(): Promise<boolean> {
	const workspaceFile = await findUp("pnpm-workspace.yaml");
	if (workspaceFile === undefined) {
		return false;
	}

	const yaml = await fs.readFile(workspaceFile, "utf-8");
	return yaml.includes("catalog:") || yaml.includes("catalogs:");
}
