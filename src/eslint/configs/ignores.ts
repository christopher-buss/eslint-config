import { GLOB_EXCLUDE } from "../../globs.ts";
import type { IgnoresOption } from "../../ignores.ts";
import { resolveIgnores } from "../../ignores.ts";
import type { TypedFlatConfigItem } from "../types.ts";

export function ignores(userIgnores: IgnoresOption = []): Array<TypedFlatConfigItem> {
	return [
		{
			name: "isentinel/ignores",
			ignores: resolveIgnores(GLOB_EXCLUDE, userIgnores),
		},
	];
}
