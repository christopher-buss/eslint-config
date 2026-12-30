import type { UserConfig } from "tsdown";
import { defineConfig } from "tsdown";

const sharedOptions = {
	clean: true,
	format: ["esm"],
	outputOptions: {
		codeSplitting: false,
	},
	publint: true,
	shims: true,
} satisfies UserConfig;

const TYPE_FEST = "type-fest";
/** Types-only dependency of type-fest, reached through its types. */
const TAGGED_TAG = "tagged-tag";

/**
 * Every shipped entry, in one place. The unused-dependency check builds all of
 * them together so a dependency used by any single entry counts as used.
 */
const entries = {
	"cli": "src/cli/index.ts",
	"formatter-agents": "src/formatter-agents.ts",
	"index": "src/index.ts",
	"lint-bootstrap": "src/lint-cli/bootstrap.ts",
	"lint-cli": "src/lint-cli/index.ts",
	"lint-eslint-worker": "src/lint-cli/eslint-worker.ts",
	"lint-ignored": "src/lint-cli/ignored-child.ts",
	"oxfmt": "src/oxfmt/index.ts",
	"oxlint": "src/oxlint/index.ts",
	"yaml-plugin": "src/eslint/yaml-plugin.ts",
} satisfies Record<string, string>;

export default defineConfig([
	{
		...sharedOptions,
		deps: {
			alwaysBundle: [
				// Bundled to ship patches/eslint-plugin-yml.patch
				"eslint-plugin-yml",
				TYPE_FEST,
				TAGGED_TAG,
			],
			neverBundle: [
				/^@typescript-eslint\//,
				/^@eslint-react\//,
				/^@eslint-community\//,
				"zod",
				"eslint-visitor-keys",
				"eslint-plugin-erasable-syntax-only",
				"cached-factory",
				"oxlint",
			],
			onlyBundle: [
				"@eslint/compat",
				// eslint-plugin-yml (see alwaysBundle) and its transitive tree
				"eslint-plugin-yml",
				"@eslint/plugin-kit",
				// cspell:disable-next-line
				"@ota-meshi/ast-token-store",
				"diff-sequences",
				"escape-string-regexp",
				// cspell:disable-next-line
				"levn",
				"natural-compare",
				"prelude-ls",
				"type-check",
				TYPE_FEST,
				TAGGED_TAG,
			],
		},
		entry: {
			"index": entries.index,
			"oxlint": entries.oxlint,
			"yaml-plugin": entries["yaml-plugin"],
		},
		outputOptions: { codeSplitting: true },
	},
	{
		...sharedOptions,
		// Source the CLI entry directly from the file that runs the yargs
		// instance. A barrel (`src/cli.ts`) would tree-shake the top-level
		// `void instance.argv` side effect away, emitting an empty
		// `dist/cli.mjs`.
		entry: { cli: entries.cli },
	},
	{
		...sharedOptions,
		// Shipped at dist/formatter-agents.mjs; the isentinel-lint CLI resolves
		// this exact path to pass it to `eslint --format`.
		entry: { "formatter-agents": entries["formatter-agents"] },
	},
	{
		...sharedOptions,
		// The lint runner shells out to the consumer's local eslint/oxlint and
		// resolves them at runtime, so its runtime deps stay external.
		entry: { "lint-cli": entries["lint-cli"] },
	},
	{
		...sharedOptions,
		// Shipped at dist/lint-bootstrap.mjs; the lint runner spawns this exact
		// path for every oxlint and oxfmt child and streams its arguments to it.
		entry: { "lint-bootstrap": entries["lint-bootstrap"] },
	},
	{
		...sharedOptions,
		// Shipped at dist/lint-eslint-worker.mjs; the lint runner spawns this
		// exact path for every ESLint child and sends it its request over IPC.
		entry: { "lint-eslint-worker": entries["lint-eslint-worker"] },
	},
	{
		...sharedOptions,
		// Shipped at dist/lint-ignored.mjs; the lint runner spawns this exact
		// path to ask the consumer's ESLint which targets it ignores.
		entry: { "lint-ignored": entries["lint-ignored"] },
	},
	{
		...sharedOptions,
		// Loaded from the consumer's oxfmt.config.ts, by oxfmt itself and by
		// both factories; keep it small and its runtime deps external.
		deps: {
			alwaysBundle: [TYPE_FEST, TAGGED_TAG],
			neverBundle: true,
		},
		entry: { oxfmt: entries.oxfmt },
	},
	{
		// Dependency-usage check only: unplugin-unused inspects a single
		// rolldown graph, so a dependency imported by only one entry looks
		// unused to every other entry's build. Bundling all entries at once is
		// the only way it sees the whole picture. Nothing here is shipped, so
		// the output goes to a cache dir, declarations are skipped, and no
		// dependency is bundled - the plugin only needs to read our own
		// sources to spot the imports.
		clean: true,
		deps: { neverBundle: true },
		dts: false,
		entry: entries,
		format: ["esm"],
		outDir: "node_modules/.cache/tsdown-unused",
		publint: false,
		// Flawless loads this parser through its optional peer at runtime.
		unused: { ignore: ["oxc-parser"], level: "warning" },
	},
]);
