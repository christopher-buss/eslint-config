import {
	folderStructureRules,
	PROJECT_STRUCTURE_FILES,
	PROJECT_STRUCTURE_IGNORES,
} from "../../rules/project-structure.ts";
import { ensurePackages } from "../../utils.ts";
import { explainablePlugin } from "../explain.ts";
import type { ProjectStructureConfig, TypedFlatConfigItem } from "../types.ts";

export async function projectStructure(
	options: ProjectStructureConfig = {},
): Promise<Array<TypedFlatConfigItem>> {
	const {
		files = PROJECT_STRUCTURE_FILES,
		ignores = PROJECT_STRUCTURE_IGNORES,
		overrides = {},
	} = options;

	await ensurePackages(["eslint-plugin-project-structure"]);

	const projectStructurePlugin = await explainablePlugin("project-structure", async () => {
		const module = await import("eslint-plugin-project-structure");
		return module.projectStructurePlugin;
	});

	return [
		{
			name: "isentinel/project-structure/setup",
			plugins: {
				"project-structure": projectStructurePlugin,
			},
		},
		{
			name: "isentinel/project-structure/rules",
			files,
			ignores,
			rules: {
				...folderStructureRules(options),

				...overrides,
			},
		},
	];
}
