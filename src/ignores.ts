/**
 * User ignore patterns: an array is appended to the preset's patterns, and a
 * function gets the preset's patterns and returns the final list (so it can
 * remove a preset pattern).
 */
export type IgnoresOption = ((originals: Array<string>) => Array<string>) | Array<string>;

/**
 * Merge user ignore patterns with the preset's.
 *
 * @param preset - The preset's patterns. A function gets a fresh copy.
 * @param user - The user's patterns, or a function that maps the preset's.
 * @returns The final list of patterns.
 */
export function resolveIgnores(
	preset: ReadonlyArray<string>,
	user: IgnoresOption | undefined,
): Array<string> {
	return typeof user === "function" ? user([...preset]) : [...preset, ...(user ?? [])];
}
