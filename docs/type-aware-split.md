# Type-Aware Split

Type-aware rules need a TypeScript program and therefore dominate ESLint wall
time on large projects. Before reaching for a split, try an explicit numeric
`--concurrency` on your existing single config — serial type-aware linting
degrades badly as the run grows, and a fixed worker count (not `auto`, whose
heuristic under-parallelizes type-aware workloads) routinely cuts a cold run by
an order of magnitude.

The `typeAware` factory option additionally splits the config into two
complementary passes, so the non-type-aware majority gives near-instant feedback
without ever building a TypeScript program:

```ts
// eslint.config.ts — the full config; editors and hooks keep using this one.
import isentinel from "@isentinel/eslint-config";

export default isentinel({ type: "game" });
```

```ts
// eslint.fast.config.ts — everything that does not need type information.
import isentinel from "@isentinel/eslint-config";

export default isentinel({ type: "game", typeAware: false });
```

```ts
// eslint.slow.config.ts — only the type-aware rules.
import isentinel from "@isentinel/eslint-config";

export default isentinel({ type: "game", typeAware: "only" });
```

```jsonc
// package.json
{
	"scripts": {
		"lint:fast": "eslint --config eslint.fast.config.ts --cache --cache-location .eslintcache-fast --concurrency 8",
		"lint:slow": "eslint --config eslint.slow.config.ts --cache --cache-location .eslintcache-slow --concurrency 8",
	},
}
```

Use a distinct `--cache-location` per pass — the two passes have different
configs, so sharing one cache file would invalidate it on every run. Use a fixed
`--concurrency` count rather than `auto`: the type-aware pass parallelizes well,
but every worker builds its own TypeScript program, so pick a worker count your
memory can afford.

## What each mode does

- `typeAware: false` drops every rule that requires type information and removes
  the type-aware parser setup (`projectService`), so no TypeScript program is
  ever built and the pass stays fast regardless of cache state.
- `typeAware: "only"` keeps only the type-aware rules plus the parser setup they
  need, and skips the non-JS/TS-language configs (JSON, YAML, TOML, Markdown,
  pnpm, spell checking, formatting) entirely — those files are not linted in
  this pass at all.

For every file, the effective rules of the two passes together equal the full
config exactly (a test enforces this partition). Both modes work for ESLint-only
and hybrid (`oxlint: true`) consumers; in hybrid mode the split applies to the
rules that stay in ESLint after the oxlint hand-off.

## How rules are classified

A rule is type-aware when any of these hold:

- its `meta.docs.requiresTypeChecking` is `true`;
- it is in the preset's manual list of functionally type-aware rules that do not
  declare the flag (the type-aware React rules,
  `flawless/prefer-read-only-props`, ...);
- it is enabled in a config item whose name contains `type-aware` (this covers
  `overridesTypeAware` and the preset's type-aware config blocks).

Classification is per rule, not per config item: every entry of a rule follows
its classification, so the paired base-rule disables inside the type-aware
blocks (for example `dot-notation: "off"` next to `ts/dot-notation`) stay with
the fast pass and effective severities are preserved exactly.

### Where the `requiresTypeChecking` answer comes from

Reading that flag live means walking `plugin.rules` for every registered plugin,
which loads every plugin implementation the preset registers on any run that
sets `typeAware` — the preset registers its plugins lazily precisely to avoid
that. So the flag is snapshotted at build time into
`src/rules/type-aware-generated.ts` (`pnpm gen`), which records both the rule
ids that declare it and the plugin prefixes the snapshot covers. The prefixes
are needed separately: a prefix with no type-aware rules still has to count as
covered, or it would be scanned and loaded after all.

The preset's plugins are pinned dependencies, so the snapshot is the same for
every consumer. `nr check:type-aware` fails when it drifts from the installed
plugins; CI runs it before the build, because `pnpm gen` would otherwise repair
the file in place and hide the drift.

Prefixes outside the snapshot — plugins **you** registered — are still read
live, so their `requiresTypeChecking` flags work exactly as before. Nothing is
loaded that your own config had not already loaded.

## Caveats

- **Custom type-aware rules** must declare `meta.docs.requiresTypeChecking`, be
  enabled in a config whose name contains `type-aware` (for example via
  `overridesTypeAware`), or be listed in the factory's `typeAwareRules` option.
  Otherwise they are sorted into the fast pass, where no type information
  exists, and will crash or silently no-op.
- **Custom rules under a preset-owned prefix** are the one case where declaring
  the flag is not enough. The snapshot answers for its 36 prefixes without
  reading the live objects, so a rule you add under one of them — say a plugin
  of your own registered as `react` on a `react: false` run — is not seen, and
  its flag is ignored. Register such rules under a prefix of your own, or use
  `typeAwareRules` / a `type-aware`-named config, both of which bypass the
  snapshot. For the same reason, resolving a _different version_ of a preset
  plugin than the one shipped gets the snapshot's answer, not that version's.
- **Unused disable directives** are not reported by a split config on its own. A
  directive for a rule that runs in the other pass would be a false "unused"
  report, so both split modes set
  `linterOptions.reportUnusedDisableDirectives: "off"`. `isentinel-lint` turns
  the reports back on in every split pass, and keeps a report only when every
  pass that linted the file makes it, which gives the full config's result. A
  pass that auto-skipped votes with its cached results. A split pass run alone
  (`--type-aware=off|only`) has nothing to merge with, so the runner drops its
  reports.
- **Inline config comments** (`/* eslint some/type-aware-rule: "error" */`) that
  enable a type-aware rule fail in the fast pass — the split only partitions
  config-file rules.
- **Markdown fences**: the handful of syntax-only rules that live inside the
  type-aware config blocks (for example `ts/no-unnecessary-type-constraint`)
  follow the type-aware pass and therefore no longer apply to fenced Markdown
  code blocks (which only the fast pass lints). Type-aware rules never had real
  fence coverage — fences have no type information.
