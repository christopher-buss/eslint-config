/**
 * Shared option sets for the config snapshot suites. Both the ESLint
 * (`eslint-snapshot.spec.ts`) and oxlint (`oxlint.spec.ts`) suites iterate this
 * list so the two factories are exercised against identical inputs and their
 * coverage stays in step; each suite supplies its own `name` and serializer.
 *
 * `gitignore` and `pnpm` are disabled so the snapshots capture rule wiring
 * rather than environment-dependent ignore files. Spell checking stays enabled;
 * the serializers redact its machine-specific dictionary paths
 * (`redactMachinePaths`).
 *
 * Outside the editor every `warn` is promoted to `error`, so the other
 * fixtures cannot show a rule's authored severity. `package-editor` builds the
 * `package` options in editor mode, where nothing is promoted: a source change
 * from `warn` to `error` shows there (with the editor-only rule tweaks).
 */

export interface SnapshotFixture {
	name: string;
	options: Record<string, unknown>;
}

const base = {
	gitignore: false,
	isInEditor: false,
	pnpm: false,
} as const;

const packageOptions = {
	...base,
	antiSlop: true,
	roblox: false,
	test: { jest: true },
	type: "package",
} as const;

export const snapshotFixtures: Array<SnapshotFixture> = [
	{
		name: "roblox-game",
		options: { ...base },
	},
	{
		name: "package",
		options: packageOptions,
	},
	{
		name: "package-editor",
		options: { ...packageOptions, isInEditor: true },
	},
	{
		name: "scoped-roblox",
		options: {
			...base,
			antiSlop: true,
			roblox: { files: ["src/**"], filesTypeAware: ["src/**"] },
		},
	},
	{
		name: "minimal",
		options: { ...base, formatters: false, stylistic: false },
	},
];
