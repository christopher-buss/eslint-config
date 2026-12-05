import { GLOB_EXCLUDE } from "../../globs.ts";
import type { IgnoresOption } from "../../ignore-patterns.ts";
import { resolveIgnores } from "../../ignore-patterns.ts";
import type { TypedFlatConfigItem } from "../types.ts";

export function ignores(userIgnores?: IgnoresOption): Array<TypedFlatConfigItem> {
	return [
		{
			name: "isentinel/ignores",
			ignores: resolveIgnores(GLOB_EXCLUDE, userIgnores),
		},
	];
}
