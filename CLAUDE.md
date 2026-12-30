## Project Overview

This is `@isentinel/eslint-config`, an opinionated ESLint flat config preset
designed primarily for roblox-ts projects. It's inspired by antfu/eslint-config
and provides a comprehensive set of linting rules with automatic plugin
renaming, spell checking (CSpell), and formatting via oxfmt.

## Environment

Read the required versions from `package.json` rather than duplicating them
here:

- Node.js — the `engines.node` range
- pnpm — the `devEngines.packageManager` field (installed by mise; keep the
  `pnpm` version in `mise.toml` the same)

## Commands

```bash
pnpm build      # Build (runs typegen first)
pnpm lint       # Run oxlint and ESLint concurrently
pnpm test       # Run tests (runs typegen first)
pnpm test:watch # Tests in watch mode
pnpm typecheck  # Type checking
pnpm gen        # Generate types + version constants (see Type Generation)
pnpm watch      # Watch mode
pnpm dev        # View rules in browser inspector
pnpm change     # Record a change intent (see Releasing)
```

## Workflow

- **After modifying configs**: Always run `pnpm gen` to update type definitions
- **Pre-commit hooks** (via hk, see `hk.pkl`): Runs guards, eslint, typecheck
  and tests. Run `hk install --mise` once after `mise install` to activate them
- **Conventional commits**: Use `feat:`, `fix:`, `chore:`, etc.
- **Stay on the branch you were started on.** Do not create or switch branches
  unless asked.
  - In a worktree or on a feature branch: commit and push to that branch without
    asking (this overrides the default "commit only when asked"). Commit each
    finished slice. Never push to `main` from there.
  - In the `main` checkout: commit directly to `main`.

## Releasing

This is a two-package workspace: the preset, and
`@isentinel/pnpm-plugin-eslint-config` in `pnpm-plugin/` (see
`pnpm-plugin/extensions.mjs`).

Releases use pnpm's native versioning (see `.changeset/README.md`). A PR that
changes a shipped file records a change intent with `pnpm change`;
`.github/workflows/changeset-check.yaml` enforces it. Renovate PRs are exempt:
on each push to `main`, `scripts/dependency-intent.ts` records one `patch`
intent for every published dependency that moved since the last `v*` tag.

Renovate is self-hosted (`.github/workflows/renovate.yaml`, global config in
`.github/renovate-global.json`) and runs as the `isentinel-renovate` GitHub App.
Its `postUpgradeTasks` run `pnpm gen` on every npm update branch, so Renovate
PRs carry their regenerated files. A new command there must also be added to
`allowedCommands` in the global config.

`.github/workflows/release.yaml` then applies `pnpm version -r` and opens the
`chore: release v<x.y.z>` Version PR. Merging it tags `v<x.y.z>` and publishes
with `pnpm -r publish --access public`. The preset builds through its own
`prepack`; the plugin ships its `.mjs` files as they are. Never bump versions by
hand.

The two packages form one `fixed` group (`versioning` in `pnpm-workspace.yaml`),
so both always get the same version. The `-r` matters too: `pnpm publish` skips
any package whose version is already on the registry, so bumping only the root
would publish the preset, silently skip the plugin, and leave consumers on the
old table.

Consumers pin the plugin as a config dependency at an exact version plus an
integrity hash, so they pick up a new table by running
`pnpm add --config @isentinel/pnpm-plugin-eslint-config@<version>`. The version
bump is the only signal they get: the lockfile's `pnpmfileChecksum` covers
`pnpmfile.mjs` alone, which never changes.

## Architecture

### Entry Point & Factory Pattern

The main export is `isentinel()` in `src/eslint/factory.ts` - a factory function
that composes ESLint flat configs based on options. `src/oxlint/factory.ts` is
its counterpart for oxlint. Both are async and first prompt to install missing
optional peers (`ensurePackages`):

```ts
export default isentinel({
	react: false, // Requires peer deps
	roblox: true, // Enable roblox-ts rules (default: true)
	test: false, // Jest/Vitest support, requires peer deps
	type: "game", // "game" | "package" - affects rule strictness
});
```

The factory uses `eslint-flat-config-utils`'s `FlatConfigComposer` to merge
configs and supports automatic plugin renaming (e.g., `@typescript-eslint/*` →
`ts/*`).

### Config Modules (`src/eslint/configs/`)

Each file exports a function returning `TypedFlatConfigItem[]`. Key configs:

- `roblox.ts` - roblox-ts specific rules (macro patterns, no-array-methods,
  etc.)
- `typescript.ts` - TypeScript rules with type-aware linting
- `oxfmt.ts` - Formatting via `eslint-plugin-oxfmt` (always last in pipeline)
- `spelling.ts` - CSpell with Roblox dictionaries

### Type Generation

Everything a generator writes lives in `src/generated/` (plus the two `.d.ts`
files that have to sit next to the code they augment, and
`src/cli/constants-generated.ts`). Nothing in `src/generated/` is hand-edited,
and both root lint configs ignore it.

`pnpm gen` runs seven generators in `scripts/`: `typegen.ts`
(`src/typegen.d.ts` - ESLint rule types and config names), `typegen-oxlint.ts`
(`src/oxlint/typegen.d.ts`, plus `src/generated/oxlint-native.ts` and
`src/generated/oxlint-capabilities.ts` - the native and jsPlugin capability sets
the oxlint resolver reads), `versiongen.ts` (`src/cli/constants-generated.ts`),
`stylistic-gen.ts` (`src/generated/stylistic.ts` - `@stylistic` rule names),
`type-aware-gen.ts` (`src/generated/type-aware.ts` - the `requiresTypeChecking`
snapshot the type-aware split reads), `roblox-allowed-words-gen.ts`
(`src/generated/roblox-allowed-words.ts` - the Roblox names
`naming: { allowedWords: true }` hands to `flawless/naming-convention`, scraped
from `@rbxts/types`) and `gen-package-extensions.ts` (the `packageExtensions`
block of `pnpm-workspace.yaml`). Run it after modifying configs.

`typegen-oxlint.ts` boots the real ESLint factory to learn which rules the
preset actually enables, so it must stay deterministic: pass explicit values for
anything the factory would otherwise sniff from the host (see `nodeMajor`), or
the committed output changes depending on who ran it.

`typegen.ts` and `type-aware-gen.ts` share one list of config modules
(`scripts/config-factories.ts`); add new modules there or they escape both
generators. `gen-package-extensions.ts`, `type-aware-gen.ts`,
`roblox-allowed-words-gen.ts` and `versiongen.ts` all take `--check`
(`nr check:extensions`, `nr check:type-aware`, `nr check:roblox-words`,
`nr check:versions`), which CI runs _before_ the build - `pnpm gen` would
otherwise repair a stale file in place and the drift would never be reported.
The pre-commit and `check` hooks run the same four checks when their inputs are
staged.

### CLI Tools

Two bins:

- `eslint-config` (`src/cli/`) - setup wizard (`npx @isentinel/eslint-config`)
  for project initialization/migration.
- `isentinel-lint` (`src/lint-cli/`) - the hybrid lint runner. It sequences an
  oxlint child and one or two ESLint children, splitting ESLint into a syntactic
  "fast" pass and a type-aware "typed" pass (`passes.ts`, `ESLINT_TYPE_AWARE`),
  each with its own cache keyed by config variant. `--fix` adds one further
  full-config child over just the files those passes reported messages on, read
  back out of their caches (`plan/fix.ts`). Each ESLint child is a Node API
  worker (`eslint-worker.ts`, built to `dist/lint-eslint-worker.mjs`) that gets
  its request and returns its results over IPC (`report/protocol.ts`); the
  runner combines them per file, formats one report and owns the exit code
  (`report/`). `--eslint-args` is a typed set (`cli/eslint-args.ts`). oxlint and
  oxfmt stay CLI children behind `bootstrap.ts`. When the project has an
  `oxfmt.config.*` file it also runs `oxfmt --check` with the checks, or
  `oxfmt --write` last with `--fix` (`--no-oxfmt` turns it off). Oxfmt gets only
  the files ESLint would lint (`FormatPlan` in `plan/plan.ts`). Worker counts
  are sized from a git-derived dirty count (`files.ts`, `concurrency.ts`) that
  is corrected for ESLint-ignored files (`ignored.ts`) and busted on config
  drift (`config-hash.ts`); `run.ts` is the entry point.

## Plugin Renaming Map

The config renames plugins for consistency:

- `@typescript-eslint/*` → `ts/*`
- `@stylistic/*` → `style/*`
- `yml/*` → `yaml/*`
- `n/*` → `node/*`

When adding rules, use the renamed prefixes.

## Editor Mode

The config auto-detects editor environments and adjusts rules (e.g., downgrades
unused import errors to warnings). Override with `ESLINT_IN_EDITOR=true|false`
or `isInEditor` option. Outside the editor (CLI, hooks, CI, agents) the default
severity is `error`, so warnings fail the run; an explicit `defaultSeverity`
wins. CI and git hooks are never editor mode. `isentinel-lint` sets
`ESLINT_IN_EDITOR=false` on its children unless the user set it, so every run it
makes shares one config and one cache.

## Explain Mode

`ESLINT_EXPLAIN=1` makes both factories build a config that runs only the rules
in the `explain` option (`src/explain-mode.ts`). The ESLint factory forces the
non-type-aware split and then filters the resolved configs
(`src/eslint/explain.ts`); the oxlint factory filters its finished config
(`src/oxlint/explain.ts`). A config module that imports a plugin eagerly loads
it through `explainablePlugin` (or `deferInExplainMode` when the plugin provides
a language or is a parser), so explain mode loads only the plugins of the listed
rules; `test/explain-mode.spec.ts` checks that in a child process. Both
factories read the formatter configuration only when a listed rule has a prefix
in `FORMATTER_PREFIXES`; the same spec fails when a rule outside that list gets
an option from the formatter configuration.

## Agent Sessions

Agent detection (`isInAgentSession`) never changes the config; it only picks the
`isentinel-lint --agents` output default. Fix suppression is opt-in via
`ESLINT_AGENT_NO_AUTOFIX=1`, for wrappers that fix without anyone reading the
diff (edit hooks, fix-on-save).

## Key Dependencies

- Uses pnpm catalogs for dependency versioning (see `pnpm-workspace.yaml`)
- Many eslint plugins are peer dependencies (react, jest, vitest, node,
  eslint-plugin-eslint-plugin)
- Formatting via `eslint-plugin-oxfmt`; `eslint-config-prettier` still turns off
  conflicting stylistic rules, and `prettier` remains only for its `Options`
  type (`prettierOptions` is mapped onto oxfmt settings). No
  `prettier-plugin-jsdoc` — see #509

## Gotchas

- **Forgetting `pnpm gen`**: Causes type errors after config changes
- **Peer deps**: Don't add rules for react/jest/vitest/node without checking
  availability
- **Plugin prefixes**: Always use renamed prefixes (`ts/*` not
  `@typescript-eslint/*`)
