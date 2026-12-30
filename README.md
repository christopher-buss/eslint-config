# @isentinel/eslint-config

## Usage

### Starter Wizard

We provided a CLI tool to help you set up your project, or migrate from the
legacy config to the new flat config with one command.

### Example Usage

For an existing template that already has this config setup, please refer to the
[roblox-ts template](https://github.com/christopher-buss/roblox-ts-project-template)
repository. This includes all necessarily files and configurations to get you up
and running.

```bash
npx @isentinel/eslint-config@latest
```

### Manual Install

If you prefer to set up manually:

```bash
pnpm i -D eslint @isentinel/eslint-config
```

### Create config file

With [`"type": "module"`](https://nodejs.org/api/packages.html#type) in
`package.json` (recommended):

```ts
// eslint.config.ts
import isentinel from "@isentinel/eslint-config";

export default isentinel();
```

`@isentinel/eslint-config/eslint` is an explicit alias of the root export, for
symmetry with `@isentinel/eslint-config/oxlint`:

```ts
// eslint.config.ts
import { isentinel } from "@isentinel/eslint-config/eslint";

export default isentinel();
```

#### Optional: TypeScript Config Support

If you want to use `eslint.config.ts` instead of `.js`, install `jiti` v2.0.0 or
greater:

```bash
pnpm i -D jiti@^2.0.0
```

See
[ESLint's TypeScript configuration documentation](https://eslint.org/docs/latest/use/configure/configuration-files#typescript-configuration-files)
for more details.

<details>
<summary>
Combined with legacy config:
</summary>

If you still use some configs from the legacy eslintrc format, you can use the
[`@eslint/eslintrc`](https://www.npmjs.com/package/@eslint/eslintrc) package to
convert them to the flat config.

```ts
// eslint.config.ts
import { FlatCompat } from "@eslint/eslintrc";
import isentinel from "@isentinel/eslint-config";

const compat = new FlatCompat();

export default isentinel(
	{
		ignores: [],
	},

	// Legacy config
	...compat.config({
		extends: [
			"eslint:recommended",
			// Other extends...
		],
	}),

	// Other flat configs...
);
```

> Note that `.eslintignore` no longer works in Flat config. Use the `ignores`
> option instead, see [customization](#customization) for more details.

</details>

### Add script for package.json

The package ships an `isentinel-lint` bin that runs oxlint and ESLint together.
The starter wizard adds these for you; to wire them up manually:

```json
{
	"scripts": {
		"lint": "isentinel-lint",
		"lint:fix": "isentinel-lint --fix"
	}
}
```

See [`isentinel-lint`](#isentinel-lint) for what it does and every flag.

## Recommended Settings

### TSConfig

Many of the rules in this config are designed to work with the following options
set:

```json
{
	"noUncheckedIndexedAccess": true,
	"noImplicitReturns": true,
	"noFallthroughCasesInSwitch": true
}
```

Alternatively, you can install `@isentinel/tsconfig` from pnpm:

```bash
pnpm install --save-dev @isentinel/tsconfig
```

And use it in your `tsconfig.json`:

```json
{
	"extends": "@isentinel/tsconfig/roblox"
}
```

### ESLint

The `ts/no-non-null-assertion` rule is enabled by default, which will warn you
when you use the `!` operator to assert that a value is not `undefined`. The
caveat is that this rule will not always play nicely with
`noUncheckedIndexedAccess`, and will often require you to disable it in certain
places. I believe that this is a good trade-off, as it will help you catch
potential bugs in your code, but you can disable it if you find it too
restrictive.

```json
{
	"rules": {
		"ts/no-non-null-assertion": "off"
	}
}
```

## VS Code support (auto fix)

Install
[VS Code ESLint extension](https://marketplace.visualstudio.com/items?itemName=dbaeumer.vscode-eslint)

Add the following settings to your `.vscode/settings.json`:

```json
{
	"editor.formatOnSave": false,

	// Auto fix
	"editor.codeActionsOnSave": {
		"source.fixAll.eslint": "always",
		"source.organizeImports": "never"
	},

	// Silent the stylistic rules in you IDE, but still auto fix them
	"eslint.rules.customizations": [
		{ "rule": "style/*", "severity": "off", "fixable": true },
		{ "rule": "format/*", "severity": "off", "fixable": true },
		{ "rule": "*fmt/*", "severity": "off", "fixable": true },
		{ "rule": "*-indent", "severity": "off", "fixable": true },
		{ "rule": "*-spacing", "severity": "off", "fixable": true },
		{ "rule": "*-spaces", "severity": "off", "fixable": true },
		{ "rule": "*-order", "severity": "off", "fixable": true },
		{ "rule": "*-dangle", "severity": "off", "fixable": true },
		{ "rule": "*-newline", "severity": "off", "fixable": true },
		{ "rule": "*quotes", "severity": "off", "fixable": true },
		{ "rule": "*semi", "severity": "off", "fixable": true }
	],

	// Enable eslint for all supported languages
	"eslint.validate": [
		"typescript",
		"typescriptreact",
		"markdown",
		"json",
		"jsonc",
		"yaml",
		"toml"
	]
}
```

## isentinel-lint

The package ships a second bin, `isentinel-lint`, a hybrid runner that drives
[oxlint](https://oxc.rs/docs/guide/usage/linter/) and ESLint together. Point
your `lint` script at it and forget the wiring (the starter wizard does this for
you):

```json
{
	"scripts": {
		"lint": "isentinel-lint",
		"lint:fix": "isentinel-lint --fix"
	}
}
```

It resolves the `eslint` package and the `oxlint` binary from your project's
`node_modules`, so both must be installed locally.

### What it does

By default (a local run, no `--type-aware`, no `--fix`) it runs **three**
children concurrently via
[`concurrently`](https://www.npmjs.com/package/concurrently)'s core (no shell),
grouping their output:

- **oxlint** — the full oxlint pass (including its type-aware rules).
- **fast pass** — ESLint with only the syntactic (non-type-aware) rules, over
  every lintable file (TS/JS, JSON, YAML, TOML, Markdown, Lua). This is where
  non-TS files are linted.
- **type-aware pass** — ESLint with only the type-aware rules, over the TS/JS
  family. The preset's config splits exactly in two, so `fast ∪ type-aware`
  reproduces the full config rule-for-rule.

The type-aware pass is the expensive one (it builds a TypeScript program), so
the runner **skips it entirely when nothing type-relevant changed** since the
last run — it uses the TypeScript builder to find the files whose type-aware
results could have changed (every transitive importer of a changed type, and the
module a changed `declare module` augments), and if that set is empty it prints
a short note to stderr and does not start the pass. The fast pass skips the same
way when none of its files changed. A skipped pass adds the results its cache
holds to the run's ESLint report, as ESLint would on a cache hit, so an error
among them fails the run and `--format`, `--quiet`, `--max-warnings` and
`--output-file` apply to them. The type-aware pass skips in the default mode and
under `--type-aware only`; the fast pass only in the default mode. No pass skips
with `--rule`, `--no-inline-config` or `--flag` in `--eslint-args`, with an
`eslint-suppressions.json`, or with a target that matches no file (a glob).
oxlint always runs.

Other behaviours:

- Sizes each ESLint pass's `concurrency` from how many files it will actually
  re-lint (its own dirty count), rather than eagerly spinning up a worker per
  CPU. The fast pass is cheap per file, so it packs far more files per worker
  (see `FAST_FILES_PER_WORKER`) than the type-aware pass.
- Sizes the heap of every ESLint child that builds a TypeScript program (the
  type-aware pass, the full pass and the fix child). Each worker holds its own
  program, so the limit that matters is workers × heap. By default the runner
  splits half the machine's memory (or its cgroup limit, when lower) across
  those workers, and raises Node's heap limit when the share is larger. When the
  budget cannot give each worker twice Node's default heap, it runs fewer
  workers: every worker loads the program of nearly every project, so fewer,
  larger workers need far less memory in total than more, smaller ones. The flag
  goes in the child's `NODE_OPTIONS`, which every ESLint worker inherits; oxlint
  and the fast pass never get it. `--print` shows the chosen workers, files per
  worker and heap on stderr. If a child still runs out of memory, the runner
  prints a hint that names `LINT_TYPED_HEAP_MB`. A size set in
  `LINT_TYPED_HEAP_MB` also caps the workers at budget ÷ size. An explicit
  `LINT_MAX_WORKERS` or `--concurrency` is never reduced. A
  `--max-old-space-size` already in `NODE_OPTIONS` wins over all of this: the
  runner adds nothing and keeps the worker count.
- Takes its workers from the machine budget
  ([`@isentinel/machine-budget`](https://www.npmjs.com/package/@isentinel/machine-budget)),
  which every tool that uses it on the machine shares. Just before it starts
  oxlint or an ESLint pass, the runner leases the planned workers (one at least)
  and starts the child with the workers it got: ESLint's `concurrency` option,
  or oxlint's `--threads`. When other runs hold the machine, the lease waits and
  prints why on stderr. When an ESLint child exits, the runner gives the lease
  back with the child's peak memory, so the budget learns what one worker of
  each pass costs. A pass that builds a TypeScript program learns one cost for
  each size (up to 50, up to 300, and over 300 files per worker), because its
  workers grow with their files; until then, each file over 300 adds 1.5 MB to
  the 2 GB estimate. oxlint's lease learns nothing, because its memory does not
  grow with its threads. `MACHINE_BUDGET=off` and CI grant every lease in full
  at once. A `--threads` in `--oxlint-args` is left alone and that child leases
  nothing; to fix ESLint's workers, use the runner's own `--concurrency`. Each
  child starts as soon as it has its lease, before the next child asks for one,
  and Ctrl+C stops a lease that is still waiting.
- Keeps a separate ESLint cache per pass so they never invalidate one another:
  `.eslintcache-fast-<key>` (fast pass), `.eslintcache-typeaware-<key>`
  (type-aware pass), and `.eslintcache-<key>` (the full config, used by CI,
  `--type-aware=full` and the fix child below). They live in
  `node_modules/.cache/isentinel-lint/`, next to the TypeScript builder state,
  so the two are always removed together. To keep the caches between CI runs,
  cache that directory. A change to an ESLint/oxlint/Prettier/tsconfig file or a
  lockfile clears each cache that is actually older than that change; a change
  to the root `package.json` resolution surface (`exports`, `imports`, `main`,
  `module`, `types`, `typesVersions`, `dependencies`, `devDependencies`,
  `peerDependencies`) clears only the type-aware caches (a syntactic lint cannot
  be affected by resolution).
- Splits every cache by **config variant**. ESLint stores a config hash per
  cache entry, so two runs that resolve even slightly different configs wipe
  each other's entries when they share one cache file. The `<key>` above is an
  8-character hash of the inputs that make this preset resolve a different
  config: `ESLINT_AGENT_NO_AUTOFIX`, CI, and an explicit `ESLINT_IN_EDITOR` that
  turns editor mode on. Each variant gets its own cache (and its own builder /
  `package.json`-hash state), so nothing is invalidated; the variants simply
  stop overwriting each other. Unless you set `ESLINT_IN_EDITOR`, the runner
  sets it to `false` on its children, and agent detection never changes the
  config, so manual, agent and git-hook runs share one cache.

  If your own `eslint.config.*` branches on something the runner cannot see —
  your own agent/editor check, a feature flag, or an explicit `isInEditor` or
  `defaultSeverity` option — set `ISENTINEL_LINT_CACHE_KEY` to a value naming
  that branch. It is folded into the key, giving those configs separate caches
  too.

- Treats `--fix` as a check followed by a fix, in three steps. `oxlint --fix`
  goes first and alone, since it rewrites the files the ESLint children are
  about to read. The run's ESLint passes then run as ordinary **checks** —
  concurrent, own caches, no writes. By default those are the fast and
  type-aware passes — the single full pass in CI; an explicit `--type-aware`
  checks whichever passes that mode selects instead (`full` the single full
  pass, `only` the type-aware pass alone, `off` the fast pass alone). Finally
  **one** ESLint child applies fixes to **only the files those checks had
  messages about**, using the full config (a superset of every pass, so it can
  fix anything any of them found).

  When the checks report nothing, which is the common case, that last child
  never spawns and `--fix` costs what a check run costs. Being the run's only
  ESLint writer, it also cannot race anything.

  The file list comes from the check passes' own caches: ESLint stores each
  file's result beside its cache entry and replays it on a cache hit, so a warm
  cache is that pass's whole-tree verdict — including for a pass that
  auto-skipped, whose verdict stands precisely because nothing it cares about
  changed. `--no-cache` leaves no verdict to read, so the fix child falls back
  to linting everything it was given. A target outside the working directory is
  invisible to the listing the verdict is read against, so it is handed to the
  fix child as it stands, alongside the reported files; that child runs without
  the cache, since a stale entry for a file no verdict covers would let ESLint
  skip it.

- Lets every child run to completion and returns non-zero if any failed — an
  ordinary lint error in one tool no longer kills the others mid-run.

- Prints **one ESLint report** for the run. Each ESLint child sends its results
  back to the runner, which joins the messages of every pass for each file and
  formats them once, after the checks finish. `--max-warnings` counts the
  warnings of all passes together, and the runner sets the ESLint exit code: 2
  when a child failed (ESLint's own error text is printed), else 1 for an error
  or too many warnings, else 0. With `--fix`, when the fix child runs, its
  report is the only ESLint report printed.

> **Unused eslint-disable directives.** The default two-pass mode reports unused
> `eslint-disable` directives, as the full config does. Each pass reports the
> directives it did not use, so a directive for a rule of the _other_ pass looks
> unused to it. The runner merges the two reports: a directive (or one rule of
> it) is unused only when every pass that linted the file reports it unused. A
> pass that auto-skips votes with the results its cache holds, the same ones it
> replays, so the merged report is the one two passes that ran would give. A
> file it would lint but has no cached result for keeps no report. A file only
> the fast pass lints (JSON, YAML, Markdown and so on) keeps the fast pass's
> report. `--max-warnings` and the exit code count the merged reports.
> `--type-aware=off` and `--type-aware=only` run one split pass alone, so they
> do not report unused directives.
>
> `--fix` removes them: the fix child runs the full config over every file a
> check pass reported an unused directive in. It removes a whole comment that no
> pass uses, or only the unused rule of a comment that a pass uses in part.
>
> ESLint does not see the rules that oxlint runs in hybrid mode, so an
> `eslint-disable` directive for such a rule (for example `no-debugger`) is
> always reported as unused, by the full config too, and `--fix` removes it.
> `eslint-disable` is not supported for oxlint rules: use `oxlint-disable`.

### Hybrid detection

Running both engines only makes sense when the ESLint config is in **hybrid
mode** (`oxlint: true`), which drops every oxlint-covered rule from the ESLint
side so the two engines never overlap. A config that omits `oxlint: true` runs
every mapped rule in _both_ engines — duplicate diagnostics, and under `--fix` a
tug-of-war as each rewrites toward its own option resolution. So whenever both
engines would run (default mode or `--fix`), the runner checks whether the
resolved config is hybrid; if it is not, it **runs ESLint only, skips oxlint,
and prints one stderr warning** (enable hybrid mode, or pass `--oxlint` to run
oxlint explicitly). The check is cheap: the factory records the hybrid status in
`node_modules/.cache/isentinel-lint/` whenever the runner's ESLint children
evaluate the config (other evaluations, such as tests or scripts that build a
different config, do not write it), and the runner trusts that cache unless your
ESLint config, or a local module it imports, is newer, in which case it probes
`eslint --print-config` once and caches the result. If it cannot find all those
imports (no `typescript` installed), it does not trust the cache and probes on
every run. If the status cannot be determined it fails open and runs both
engines as before. `--print` never probes: without a current cache it lists
oxlint and says so on stderr. Explicit `--eslint` / `--oxlint` runs skip the
check entirely.

Any trailing positional arguments are treated as paths to lint (default `.`).

### Large file selections

A git hook that hands the runner thousands of files should not put them on a
command line: `cmd.exe` stops at 8,191 characters and `CreateProcessW` at
32,767, so tools end up splitting the list into batches that each start another
lint stack. Pass the list as data instead:

```bash
git diff --cached --name-only -z --relative --diff-filter=ACMR | isentinel-lint --files0-from -
```

`--files0-from <file|->` reads NUL-terminated UTF-8 paths from a file, or from
stdin for `-` (the `git -z` / `find -print0` shape). Relative entries resolve
against the working directory, exactly like positional paths (hence `--relative`
above when running from a sub-package). The paths go through the same planning,
caching and type-aware skip as positional ones, in one run. An empty list lints
nothing and exits 0 — it never falls back to `.`. A list that is not valid UTF-8
or holds an empty entry is refused, as is combining the flag with positional
paths.

The runner never puts paths on a command line itself either. Every oxlint and
oxfmt child is launched as `node <bootstrap> <engine bin>` with no shell, and
its full argument list is streamed to it over stdin. Every ESLint child is a
Node worker that runs ESLint through its Node API; the runner sends it the
options and paths over IPC, and it sends the results back the same way. As a
consequence ESLint's own `--stdin` / `--stdin-filename` cannot be passed (see
[ESLint arguments](#eslint-arguments)).

### Flags

| Flag                           | Description                                                                                                                        |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `--eslint`                     | Run only ESLint.                                                                                                                   |
| `--oxlint`                     | Run only oxlint.                                                                                                                   |
| `--fix`                        | Check as usual, then fix only the files the checks reported (one child).                                                           |
| `--agents`, `--no-agents`      | Force agent-friendly output from both linters on or off (default: on in an agent session).                                         |
| `--type-aware=off\|only\|full` | Force a single ESLint pass: `off` fast-only, `only` type-aware-only, `full` the whole config in one pass. Cannot mix with `--fix`. |
| `--no-oxlint-type-aware`       | Skip oxlint's type-aware rules (no `tsrs` or `oxlint-tsgolint` needed).                                                            |
| `--no-cache`                   | Disable ESLint's on-disk cache.                                                                                                    |
| `--concurrency <n\|off>`       | Override the concurrency heuristic with a fixed worker count.                                                                      |
| `--eslint-args "<args>"`       | Extra arguments for ESLint, from a fixed set (see [ESLint arguments](#eslint-arguments)).                                          |
| `--oxlint-args "<args>"`       | Extra arguments forwarded verbatim to oxlint.                                                                                      |
| `--files0-from <file\|->`      | Read the paths to lint from a NUL-delimited UTF-8 list (`-` for stdin); an empty list exits 0.                                     |
| `--print`                      | Print the composed commands without running them.                                                                                  |
| `--no-oxfmt`                   | Skip the oxfmt pass that runs when the project has an `oxfmt.config.*` file (see [Standalone oxfmt](#standalone-oxfmt)).           |
| `-- <args>`                    | Forward args to the single selected tool (needs `--eslint`/`--oxlint`).                                                            |
| `-h`, `--help`                 | Show help.                                                                                                                         |
| `-v`, `--version`              | Show the version.                                                                                                                  |

### ESLint arguments

ESLint runs through its Node API, not its CLI, so `--eslint-args` (and `--` with
`--eslint`) accepts only these arguments. A long one that takes a value accepts
`--x value` or `--x=value`; `-f` and `-o` take theirs as the next argument. Any
other argument is refused with an error that names it.

| Argument                               | Effect                                                                     |
| -------------------------------------- | -------------------------------------------------------------------------- |
| `--max-warnings <n>`                   | Exit 1 when the whole run has more than `n` warnings (`-1` turns it off).  |
| `--quiet`                              | Hide warnings, skip their fixes; `--max-warnings` still counts them.       |
| `-f`, `--format <name\|path>`          | Format the report with this ESLint formatter.                              |
| `-o`, `--output-file <path>`           | Write the report to this file instead of stdout.                           |
| `--rule <json>`                        | Add rules on top of the config, as a JSON object. Repeat to add more.      |
| `--flag <name>`                        | Turn on an ESLint feature flag. Repeat to add more.                        |
| `--fix-type <types>`                   | Fix only these types (comma list). Needs `--fix`.                          |
| `--cache-strategy <metadata\|content>` | How the cache detects changed files (CI uses `content` unless you set it). |
| `--no-inline-config`                   | Ignore configuration comments in the files.                                |

`--concurrency` is refused: use the runner's own `--concurrency <n|off>`.
`--print` shows each ESLint child as the `eslint` command line that would do the
same work.

### Environment

| Variable                | Effect                                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `FILES_PER_WORKER`      | Target files a single type-aware ESLint worker handles before adding another (default `350`).                        |
| `FAST_FILES_PER_WORKER` | Same, for the fast (syntactic) pass, which packs far more files per worker (default `800`).                          |
| `LINT_MAX_WORKERS`      | Upper bound on ESLint workers (default a quarter of available CPUs).                                                 |
| `LINT_TYPED_HEAP_MB`    | Heap per worker for the program-building ESLint children: `auto` (default), a size in MB, or `off` (Node's default). |
| `ESLINT_TYPE_AWARE`     | `off` or `only`; the type-aware mode `--type-aware` sets for the ESLint child (`false` is a legacy alias for `off`). |
| `CI`                    | When set, the runner uses the single full pass with `--cache-strategy content` (see below).                          |
| `MACHINE_BUDGET`        | `off` starts every child with its planned workers, without waiting for the machine budget.                           |

### Type-aware oxlint backends

By default the runner passes `--type-aware` to oxlint, which needs a type-aware
backend: [`tsrs`](https://www.npmjs.com/package/tsrs) (oxlint 1.93+) or
[`oxlint-tsgolint`](https://www.npmjs.com/package/oxlint-tsgolint). Oxlint tries
`tsrs` first. If neither is installed the runner errors out rather than silently
skipping type-aware rules. Install one, or pass `--no-oxlint-type-aware` to run
oxlint without them:

```bash
pnpm i -D oxlint oxlint-tsgolint
# or
pnpm i -D oxlint tsrs
```

`--type-aware=off` also drops oxlint's type-aware pass, since the fast mode
skips type-aware linting entirely.

### CI

When a `CI` environment variable is set the runner skips the two-pass split and
runs a single full-config ESLint pass (alongside oxlint). CI cores are few, so
the two-pass parallelism does not pay off. The full config reports unused
`eslint-disable` directives itself, so there is nothing to merge. The pass also
switches to `--cache-strategy content` so caches key on file contents rather
than timestamps, which are unreliable across fresh checkouts.

### Agent output

`--agents` emits machine-readable output for AI agents: oxlint runs with
`--format agent`, and ESLint uses the formatter shipped at
`@isentinel/eslint-config/formatter-agents`, which the runner formats the run's
one ESLint report with. A `--format` in `--eslint-args` wins over it.

It is on by default whenever an AI coding agent session is detected, so agents
get agent-shaped output without passing the flag. Detection follows
[`std-env`](https://github.com/unjs/std-env)'s agent table (Claude Code, Codex,
Cursor, Gemini CLI, opencode, replit, auggie, goose, junie, devin, kiro, pi),
plus the `AI_AGENT` variable as an explicit override. Detection only picks the
output format; it never changes the resolved config. Pass `--no-agents` to force
human output, or set `AI_AGENT` to force detection on.

### Known limitations

The incremental machinery favours speed, and a few edges are deliberately left
to self-heal or need a one-off nudge:

- **Config changes reached through an imported module are invisible to a
  _skipped_ typed pass.** The runner busts caches on the mtime of your
  `eslint.config.*`, tsconfigs and lockfiles, but not on files those configs
  `import`. ESLint's own per-entry config hash would still catch such a change
  once the pass runs — but if the typed pass was auto-skipped (nothing
  type-relevant looked dirty), it never runs to notice. Touch your
  `eslint.config.*` (or run once with `--no-cache`) after editing a module it
  imports.
- **mtime granularity.** Cache freshness is compared by modification time, so
  the usual coarse-filesystem-timestamp race that affects ESLint's own cache
  applies here too (edits within the same clock tick as the last run can be
  missed). CI uses `--cache-strategy content` to sidestep it; locally, a second
  run settles it.
- **Hybrid status tracks `eslint.config.*` mtimes only.** If you toggle hybrid
  mode (`oxlint: true`) from a module the config _imports_ rather than the
  config file itself, the runner trusts its cached hybrid decision for one more
  run before the factory's passive write corrects it — it self-heals on the next
  invocation.

## Customization

Normally you only need to import the `isentinel` preset:

```ts
// eslint.config.ts
import isentinel from "@isentinel/eslint-config";

export default isentinel();
```

And that's it! Or you can configure each integration individually, for example:

```ts
// eslint.config.ts
import isentinel from "@isentinel/eslint-config";

export default isentinel({
	// `.eslintignore` is no longer supported in Flat config, use `ignores`
	// instead
	ignores: [
		"./fixtures",
		// ...globs
	],

	// Type of the project. `package` for packages, the default is `game`
	type: "package",

	// Disable yaml support
	yaml: false,
});
```

The `isentinel` factory function also accepts any number of arbitrary custom
config overrides:

```ts
// eslint.config.ts
import isentinel from "@isentinel/eslint-config";

export default isentinel(
	{
		// Configures for this config
	},

	// From the second arguments they are ESLint Flat Configs
	// you can have multiple configs
	{
		files: ["**/*.ts"],
		rules: {},
	},
	{
		rules: {},
	},
);
```

Check out the
[configs](https://github.com/christopher-buss/eslint-config/tree/main/src/configs)
and
[factory](https://github.com/christopher-buss/eslint-config/blob/main/src/factory.ts)
for more details.

> Thanks to [antfu/eslint-config](https://github.com/antfu/eslint-config) and
> [sxzz/eslint-config](https://github.com/sxzz/eslint-config) for the
> inspiration and reference.

### Editor Mode

By default, this config auto-detects whether ESLint is running in an editor
environment (VS Code, JetBrains IDEs, Vim, Neovim) and adjusts certain rules
accordingly. CI and git hooks (including lint-staged, and commits from an
editor's git panel) are never editor mode. In editor mode:

- `unused-imports/no-unused-imports` is downgraded to "warn" instead of "error"
- Auto-fix is disabled for certain rules to prevent unwanted changes while
  editing
- Other rules are adjusted for a better development experience
- Rules set to `"warn"` stay warnings

Outside the editor (the CLI, git hooks, CI and AI agents) every `"warn"` rule,
your own included, is raised to `"error"`, so a warning fails the run. Oxlint
`categories` set to `"warn"` are raised too. The one exception is
`sonar/todo-tag`: it is off outside the editor by default, and if you turn it on
it stays a warning, so a TODO comment never fails the run. Agent sessions get
the same config as a person at a terminal. To keep warnings as warnings
everywhere, set `defaultSeverity`, which always wins:

```ts
export default isentinel({ defaultSeverity: "warn" });
```

You can explicitly control editor detection using the `ESLINT_IN_EDITOR`
environment variable:

```bash
# Force editor mode
ESLINT_IN_EDITOR=true eslint --fix

# Force non-editor mode
ESLINT_IN_EDITOR=false eslint --fix
```

`isentinel-lint` is never the editor: it sets `ESLINT_IN_EDITOR=false` on its
children unless you set the variable yourself, in which case your value wins.

Alternatively, you can set it explicitly in your config:

```ts
// eslint.config.ts
import isentinel from "@isentinel/eslint-config";

export default isentinel({
	isInEditor: true, // or false
});
```

### Named Configs

Enable `namedConfigs` to require all config items to have a `name` property.
This improves debugging and makes the
[ESLint Config Inspector](https://github.com/eslint/config-inspector) much more
useful by displaying meaningful names instead of anonymous configs.

```ts
// eslint.config.ts
import isentinel from "@isentinel/eslint-config";

export default isentinel(
	{
		name: "project/root",
		namedConfigs: true,
	},
	{
		name: "project/custom-rules",
		files: ["**/*.ts"],
		rules: {},
	},
);
```

> **Note:** This will become the default in a future major version.

### Plugins Renaming

Since flat config requires us to explicitly provide the plugin names (instead of
the mandatory convention from npm package name), we renamed some plugins to make
the overall scope more consistent and easier to write.

| New Prefix | Original Prefix        | Source Plugin                                                                              |
| ---------- | ---------------------- | ------------------------------------------------------------------------------------------ |
| `import/*` | `i/*`                  | [eslint-plugin-i](https://github.com/un-es/eslint-plugin-i)                                |
| `node/*`   | `n/*`                  | [eslint-plugin-n](https://github.com/eslint-community/eslint-plugin-n)                     |
| `yaml/*`   | `yml/*`                | [eslint-plugin-yml](https://github.com/ota-meshi/eslint-plugin-yml)                        |
| `ts/*`     | `@typescript-eslint/*` | [@typescript-eslint/eslint-plugin](https://github.com/typescript-eslint/typescript-eslint) |
| `style/*`  | `@stylistic/*`         | [@stylistic/eslint-plugin](https://github.com/eslint-stylistic/eslint-stylistic)           |

When you want to override rules, or disable them inline, you need to update to
the new prefix:

```diff
-// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
+// eslint-disable-next-line ts/consistent-type-definitions
type foo = { bar: 2 }
```

### Rules Overrides

Certain rules would only be enabled in specific files, for example, `ts/*` rules
would only be enabled in `.ts` files and `vue/*` rules would only be enabled in
`.vue` files. If you want to override the rules, you need to specify the file
extension:

```js
// eslint.config.js
import antfu from "@antfu/eslint-config";

export default antfu(
	{
		typescript: true,
		vue: true,
	},
	{
		// Remember to specify the file glob here, otherwise it might cause the
		// vue plugin to handle non-vue files
		files: ["**/*.vue"],
		rules: {
			"vue/operator-linebreak": ["error", "before"],
		},
	},
	{
		// Without `files`, they are general rules for all files (Markdown
		// excluded — see note below)
		rules: {
			"style/semi": ["error", "never"],
		},
	},
);
```

<!-- prettier-ignore -->
> [!NOTE]
> Rule overrides without an explicit `files` constraint are> automatically
> excluded from Markdown files, via
> [`composer.setDefaultIgnores`](https://github.com/antfu/eslint-flat-config-utils#composersetdefaultignores).
> This prevents JS-only rules (e.g. `no-irregular-whitespace`,
> `perfectionist/sort-imports`) from crashing on `@eslint/markdown`'s
> `SourceCode`, which doesn't expose JS-specific methods like
> `getAllComments()`. If you want a rule to apply to Markdown, scope it
> explicitly with `files: ['**/*.md']`.

We also provided the `overrides` options in each integration to make it easier:

```js
// eslint.config.ts
import isentinel from "@isentinel/eslint-config";

export default isentinel({
	typescript: {
		overrides: {
			"ts/consistent-type-definitions": ["error", "interface"],
		},
	},
	yaml: {
		overrides: {
			// ...
		},
	},
});
```

### Spell Checker

This config includes the [CSpell](https://cspell.org/) plugin by default, which
will warn you when you have misspelled words in your code. This can be useful
for catching typos, and ensuring that your code is consistent. Roblox keywords
are also included in the dictionary, which is provided by the
[`cspell-dicts-roblox`](https://github.com/christopher-buss/cspell-dicts-roblox)
package. If any words roblox words are missing, please open an issue on that
repository rather than this one.

Sometimes you will have words that are not in the dictionary, but are still
valid for your project. To add these words to the dictionary, you can create a
`cspell.config.yaml` file in the root of your project with the following
content:

```yaml
# cspell.config.yaml
words:
  - isentinel
  - isverycool
```

To disable this, you can set the `spellCheck` option to `false`:

```js
// eslint.config.ts
import isentinel from "@isentinel/eslint-config";

export default isentinel({
	spellCheck: false,
});
```

For more information on how to configure the spell checker, please refer to the
[CSpell documentation](https://cspell.org/).

#### `perfectionist` (sorting)

This plugin
[`eslint-plugin-perfectionist`](https://github.com/azat-io/eslint-plugin-perfectionist)
allows you to sort object keys, imports, etc, with auto-fix.

The plugin is installed and most rules are enabled by default, but these rules
can be disabled or overridden by your own config.

### Optional Configs

We provide some optional configs for specific use cases, that we don't include
their dependencies by default.

#### React

To enable React support, you need to explicitly turn it on:

```js
// eslint.config.ts
import isentinel from "@isentinel/eslint-config";

export default isentinel({
	react: true,
});
```

#### Jest

To enable Jest support, you need to explicitly turn it on:

```js
// eslint.config.ts
import isentinel from "@isentinel/eslint-config";

export default isentinel({
	test: true,
});
```

Running `npx eslint` should prompt you to install the required dependencies,
otherwise, you can install them manually:

```bash
pnpm i -D eslint-plugin-react-x eslint-plugin-react-jsx eslint-plugin-react-naming-convention eslint-plugin-jest @interfere/landmines
```

#### Anti-Slop

Enable `eslint-plugin-flawless` rules that catch patterns AI-written code tends
to produce (object-typed parameters, `unknown` returns, unsafe dictionary types,
conditional empty-object spreads, `Reflect` access) with `antiSlop: true`:

```ts
// eslint.config.ts
import isentinel from "@isentinel/eslint-config";

export default isentinel({
	antiSlop: true,
});
```

The preset checks conditional empty-object spreads through ESLint on TypeScript
files with type information.

It also limits each directory to 7 source files
(`flawless/max-files-per-directory`). Root files, which the `root` option
selects, are exempt: tools find their config files there.

#### Naming Conventions

Enable the opinionated `flawless/naming-convention` rules with `naming: true`,
or pass an object to add new selector entries or override the built-in defaults:

```ts
// eslint.config.ts
import isentinel from "@isentinel/eslint-config";

export default isentinel({
	naming: {
		selectors: [
			// Override the default variable format
			{ format: ["snake_case"], selector: "variable" },
			// Add a new selector not covered by the defaults
			{ format: ["PascalCase"], prefix: ["I"], selector: "interface" },
		],
		// Applied only to .tsx files, before `selectors`
		selectorsTsx: [{ format: ["StrictPascalCase"], selector: "function" }],
	},
});
```

Entries in `selectors` apply to both the TS and TSX configs; `selectorsTsx`
applies to the TSX config only. User entries are prepended before the defaults,
and the rule applies the first matching entry after sorting by specificity — so
an entry with the same specificity as a default overrides it, while new
selectors are simply added. An individual selector such as `classMethod` takes
priority over a group selector such as `method`. Use `overridesTypeAware` to
replace the whole rule.

##### Roblox names

`strictCamelCase` and `StrictPascalCase` reject two capitals in a row, so a
`CFrame` has to be stored in `targetCframe` and the identifier stops matching
the type it holds. `allowedWords` lets listed words keep their own casing inside
a name, while the rest of the name is still checked. It is off by default:

```ts
// eslint.config.ts
import isentinel from "@isentinel/eslint-config";

export default isentinel({
	naming: {
		// Use ROBLOX_ALLOWED_WORDS, generated from `@rbxts/types`
		allowedWords: true,
	},
});
```

```ts
const targetCFrame = new CFrame(); // ok
const listLayoutUIPadding = 0; // ok
const autoZIndex = 0; // ok - properties count, not just types
const target_CFrame = 0; // still an error
const fooXYBar = 0; // still an error - not a Roblox name
const colorToHSV = 0; // still an error - methods do not count, use `colorToHsv`
```

The generated list covers type names and data properties, not methods. A call
spells the API out at the call site, where the naming rules do not reach, so
`Color3.ToHSV` is no reason to let the variable holding its result skip them.

Pass an array to use exactly those words instead. Spread `ROBLOX_ALLOWED_WORDS`
to extend the list rather than replace it:

```ts
import isentinel, { ROBLOX_ALLOWED_WORDS } from "@isentinel/eslint-config";

export default isentinel({
	naming: {
		allowedWords: [...ROBLOX_ALLOWED_WORDS, "HTTP", "URL"],
	},
});
```

The list reaches every selector, including your own `selectors` entries. A
selector opts out with its own `allowedWords: []`. Only the two strict formats
honour it, so it can never loosen `snake_case` or `UPPER_CASE`, and a word only
matches at a hump boundary, so it cannot split an existing hump.

At the **start** of a `strictCamelCase` name a word also matches with its first
character lowercased, since that is the only spelling the format allows there —
`motor6DWeld` and `targetMotor6DPart` both pass. Everywhere else the word has to
be spelled as the API spells it, so `targetmotor6DPart` is still an error.

#### Oxlint

The config can run alongside (or be replaced by)
[oxlint](https://oxc.rs/docs/guide/usage/linter/) in three modes: ESLint-only
(the default), hybrid (`oxlint && eslint`), and oxlint standalone via the
`@isentinel/eslint-config/oxlint` export.

```ts
// eslint.config.ts - hybrid mode: ESLint drops every rule oxlint covers
import isentinel from "@isentinel/eslint-config";

export default isentinel({
	oxlint: true,
});
```

```ts
// oxlint.config.ts
import { isentinel } from "@isentinel/eslint-config/oxlint";

export default isentinel({
	name: "project/options",
});
```

The oxlint factory is async, like the ESLint one. Oxlint awaits the default
export, but composing the config (inside `extends`, spreading it, reading its
fields) needs `await isentinel(...)`: oxlint silently ignores a Promise in
`extends`.

Requires the optional peer dependencies: `oxlint` and a type-aware backend,
`oxlint-tsgolint` or `tsrs`:

```bash
pnpm i -D oxlint oxlint-tsgolint
```

See [docs/oxlint.md](./docs/oxlint.md) for the per-rule mapping, what stays in
ESLint and why, and migration notes.

##### Nested configs

In a pnpm workspace, a package can have its own `oxlint.config.ts`. Set
`configDirectory: import.meta.dirname` in every config:

```ts
// oxlint.config.ts (workspace root)
import { isentinel } from "@isentinel/eslint-config/oxlint";

export default isentinel({
	configDirectory: import.meta.dirname,
	options: { maxWarnings: 0 },
});
```

```ts
// packages/ui/oxlint.config.ts
import { isentinel } from "@isentinel/eslint-config/oxlint";

export default isentinel({
	configDirectory: import.meta.dirname,
	react: true,
});
```

Oxlint reads `options` only from the root config, so set `options` only in the
workspace-root config. The factory throws when a config below the workspace root
sets `options`. When oxlint runs inside a package, or gets the package config
with `-c`, that package's config is the root: type-aware rules still run (the
factory emits `typeAware` there), but the other options of the workspace-root
config do not apply.

#### Standalone oxfmt

By default, oxfmt runs inside the linter as the `oxfmt/oxfmt` rule. To run it as
its own tool (`oxfmt`, editor format-on-save through the oxc extension), set
`formatter: "standalone"` in both factories and add an `oxfmt.config.ts` built
from the preset:

```ts
// oxfmt.config.ts
import { isentinelOxfmt } from "@isentinel/eslint-config/oxfmt";

export default isentinelOxfmt({ cwd: import.meta.dirname, printWidth: 100 });
```

```ts
// eslint.config.ts
import isentinel from "@isentinel/eslint-config";

export default isentinel({
	formatter: "standalone",
});
```

`isentinelOxfmt` starts from the same options the linter uses (preset defaults,
then `.editorconfig`, then `.prettierrc`). Each key you pass replaces its base
value, except `ignorePatterns` and `overrides`, which are appended to the
preset's. The override order is the one the `oxfmt/oxfmt` rule uses: the
preset's Markdown, YAML and JSON5 overrides, then the `.editorconfig` sections
(without keys you set at the root), then yours, then the `.prettierrc`
`overrides`. Override globs without a slash are anchored to the config directory
(`*.json` becomes `./*.json`), because the rule matches them only there. `cwd`
is the directory to read `.prettierrc` and `.editorconfig` from (default
`process.cwd()`). Pass `import.meta.dirname`, as the wizard does, so the result
does not depend on where oxfmt runs.

To remove a preset ignore pattern, pass `ignorePatterns` as a function. It gets
the preset's patterns and returns the final list. The list starts with the
patterns that keep oxfmt to the files the linter formats (`"*"`, `"!*/"`,
`"!**/*.ts"`, ...), so keep those unless you want oxfmt to format other files:

```ts
export default isentinelOxfmt({
	cwd: import.meta.dirname,
	ignorePatterns: (originals) => originals.filter((pattern) => pattern !== "**/coverage"),
});
```

`isentinelOxfmt` takes `formatters` and `componentExts`, with the same meaning
as in the factories, so oxfmt formats the same files the linter would. TOML is
formatted with two-space indent; `formatters: { toml: false }` turns it off.
`.mdx` and other files the linter does not format are ignored.

In standalone mode, oxfmt never sees the linter's options. The factories warn
once per lint run when you set any of these, because they do not change what
oxfmt formats: `formatters` (any value except `true`), `componentExts`,
`ignores`, or `gitignore` (`false` or custom files). They change only which
Markdown code blocks ESLint formats: `formatters` chooses their languages, and
the ignores choose their files. Set the equivalent in `isentinelOxfmt` instead
(`formatters`, `componentExts`, `ignorePatterns`, and format options).
`stylistic: false` turns off the stylistic lint rules but not oxfmt. The rule
widths also come from the oxfmt config only, not from
`formatters.prettierOptions` or `formatters.oxfmtOptions`. The setup wizard
copies migrated `.eslintignore` patterns to both configs.

With `formatter: "standalone"`, the linter enables `oxfmt/oxfmt` only in
Markdown code blocks (see below), but keeps the rules that turn off formatting
conflicts. Lua formatting (Stylua) stays in ESLint, because oxfmt does not
format Lua. The setup wizard can write all of this for you.

`isentinel-lint` runs `oxfmt --check` next to the linters whenever it finds an
`oxfmt.config.ts` or `oxfmt.config.mts`, and `oxfmt --write` last with `--fix`.
It does this whatever the `formatter` option is, so set
`formatter: "standalone"` with such a file, or the files are formatted twice.
Pass `--no-oxfmt` to skip the pass. Oxfmt gets only the files that ESLint lints,
so `ignores`, `gitignore` and the `formatters` options also limit what it
formats.

Both factories read the oxfmt config that oxfmt itself uses: `.oxfmtrc.json`,
`.oxfmtrc.jsonc`, `oxfmt.config.ts` or `oxfmt.config.mts`, in the nearest
directory from the working directory up to the filesystem root. More than one of
them in one directory is an error, as in oxfmt. Its root options (without
`ignorePatterns` and `overrides`) override `formatters.prettierOptions`, and
`formatters.oxfmtOptions` overrides them.

Nested oxfmt configs (a config file in a subdirectory) are not used, in either
mode. One root config formats the whole project: the `oxfmt/oxfmt` rule sets
`disableNestedConfig`, `isentinel-lint` passes `--config`, the wizard's format
scripts pass `--disable-nested-config`, and its VS Code settings set
`oxc.fmt.disableNestedConfig`. Use `overrides` for per-folder options. The same
holds for `.editorconfig`: only the nearest one at or above the root config is
read, so a `.editorconfig` in a subdirectory does not change formatting.

`flawless/arrow-return-style` uses two widths. `maxLen` is your limit: an arrow
becomes implicit only if it fits. It comes from `stylistic.maxLen`, else
`printWidth`, and it can be shorter than the formatter width on purpose.
`useOxfmt.printWidth` is the width the rule gives oxfmt to predict its output.
It always comes from the root `printWidth` of the oxfmt config, so that `--fix`
agrees with oxfmt. An override that changes `printWidth` or `tabWidth` for JS or
TS files gets a warning, because the linter uses the root values. The comment
length rules take their `tabSize` from the same oxfmt widths.

Markdown prose and Markdown code blocks are formatted separately, in both modes.
Oxfmt formats the prose at the Markdown width (`jsdocPrintWidth`, else 80) and
leaves code blocks alone (`embeddedLanguageFormatting: "off"`). ESLint formats
each code block with `oxfmt/oxfmt` and the options of its language, the same as
a file of that language: a TypeScript block uses the root `printWidth`, a YAML
block the YAML options. Overrides and `.editorconfig` sections, which match by
path, do not reach code blocks; the config's `ignorePatterns` do. The lint rules
in a code block use the same widths as in a source file. ESLint does not format
code blocks in files it ignores.

Fenced `ts` and `typescript` code in JSDoc `@example` tags uses the same rules
as TypeScript code blocks in Markdown, including formatting when enabled.
Diagnostics point to the example in the source file, and `--fix` writes fixes
back into the comment. A single `@example` can contain prose and multiple
fences. JSDoc example linting works with `markdown: false`, and its formatting
works with `formatters: { markdown: false }`. Set `jsdoc: { examples: false }`
to disable example linting.

The stylistic `indent` and `quotes`, and the JSON bracket spacing, follow the
oxfmt options (`useTabs`, `tabWidth`, `singleQuote`, `bracketSpacing`) unless
you set them in `stylistic`.

Both modes write the same output, with one known difference: when one import
merges into another (`import/no-duplicates`), eslint mode sorts the imports
before the merge and standalone mode after it, so comments above the merged
import can end in a different order.

#### Type-Aware Split

On large projects the type-aware rules dominate ESLint wall time; an explicit
numeric `--concurrency` is the biggest single win. The `typeAware` option
additionally splits the config into two complementary passes: a non-type-aware
pass (`typeAware: false`) that never builds a TypeScript program and a
type-aware-only pass (`typeAware: "only"`). Together they cover exactly the full
config. See [docs/type-aware-split.md](./docs/type-aware-split.md).

#### Explain Mode

Explain mode builds a config that runs only the rules you list. It is for a tool
that lints one file after an edit and shows more help when one of a few rules
fires. The lint process for that one file must start fast, and plugins are the
cost: a full config limited to a few rules still loads every plugin.

List the rules in the `explain` option of both factories. The list has no effect
until the lint process has `ESLINT_EXPLAIN=1` (or `true`) in its environment, so
the config file needs no edit:

```ts
// eslint.config.ts
import isentinel from "@isentinel/eslint-config";

export default isentinel({
	explain: ["max-lines", "vitest/no-hooks"],
});
```

```bash
ESLINT_EXPLAIN=1 eslint src/foo.spec.ts
ESLINT_EXPLAIN=1 oxlint src/foo.spec.ts
```

In explain mode:

- Only the listed rules run. Each keeps the options and the files it has in the
  full config, and stays off where the full config has it off.
- A rule runs in the linter that has it in the full config. With `oxlint`
  enabled, list the rule once and run both linters.
- ESLint runs no rule that needs type information, whatever `typeAware` says.
  Oxlint keeps type-aware linting on only when a listed rule needs it.
- Only the plugins of the listed rules are loaded, and a parser only for a file
  of its language. A test plugin loads only for a test file. Unused disable
  directives are not reported.
- The formatter configuration (`oxfmt.config.ts`, `.prettierrc`,
  `.editorconfig`) is read only when a listed rule uses it: a `style`,
  `flawless`, `comment-length`, `jsonc` or `oxfmt` rule.

Name a rule as the config names it (`ts/no-explicit-any`, not
`@typescript-eslint/no-explicit-any`). The oxlint factory also accepts the
oxlint name (`typescript/no-explicit-any`).

Configs that you pass to the factory are filtered too. To skip the import of
your own plugin when it has no listed rule, ask `explainMode`. It returns
`undefined` when explain mode is off:

```ts
// eslint.config.ts
import isentinel, { explainMode } from "@isentinel/eslint-config";

const rules = ["max-lines", "mine/no-thing"];
const explain = explainMode(rules);
const usesMine = explain === undefined || explain.usesPlugin("mine");
const mine = usesMine ? await import("eslint-plugin-mine") : undefined;

export default isentinel(
	{ explain: rules },
	{
		files: ["**/*.ts"],
		plugins: mine ? { mine: mine.default } : {},
		rules: { "mine/no-thing": "error", "mine/other": "error" },
	},
);
```

For config items that you add after the factory returns, call
`applyExplainMode(configs, explain)`. The `@isentinel/eslint-config/oxlint`
entry exports `explainMode` and its own `applyExplainMode(config, explain)` for
an oxlint config.

#### ESLint Plugin Development

If you're developing an ESLint plugin, you can enable specialized rules to help
ensure your plugin follows best practices:

```ts
// eslint.config.ts
import isentinel from "@isentinel/eslint-config";

export default isentinel({
	eslintPlugin: true,
});
```

Running `npx eslint` should prompt you to install the required dependencies,
otherwise, you can install them manually:

```bash
pnpm i -D eslint-plugin-eslint-plugin
```

#### Co-located Tests

`projectStructure` requires every source file to sit next to its test file,
through
[eslint-plugin-project-structure](https://github.com/Igorkowalski94/eslint-plugin-project-structure).
`src/place-service.ts` then has to be joined by `src/place-service.spec.ts`.
Only `enforceExistence` is driven here, so the rule never enforces naming:

```ts
// eslint.config.ts
import isentinel from "@isentinel/eslint-config";

export default isentinel({
	projectStructure: {
		// The plugin's name placeholders, plus `{ext}` for the extension of the
		// file that matched. Default: ["{node-name}.spec.{ext}"]
		enforceExistence: "__tests__/{node-name}.test.{ext}",
		// Default: every source file the preset lints
		files: ["src/**/*.{ts,tsx}"],
		// Default: tests, `.d.ts` files and build configs
		ignores: ["**/index.ts"],
		// Default: `process.cwd()`
		projectRoot: import.meta.dirname,
		// Restricts the check to one subtree. Default: all of `projectRoot`
		structureRoot: "src",
	},
});
```

```bash
pnpm i -D eslint-plugin-project-structure
```

`{node-name}` matches the kebab-case filenames the preset enforces; the others
are `{nodeName}`, `{NodeName}`, `{node_name}` and `{NODE_NAME}`. A file already
matching a template is exempt from it. A source file with no test disables the
rule at the source.

The rule needs no type information, so oxlint runs it too: the same option is
accepted by the oxlint factory, and hybrid mode (`oxlint: true`) hands the check
to oxlint.

Two caveats. Deleting `foo.spec.ts` does not change `foo.ts`, so a cached run
replays the old clean result — the check is only sound uncached. And the plugin
writes `projectStructure.cache.json` into `projectRoot` while it has something
to report, so gitignore it.

### Git hooks

If you want to apply lint and auto-fix before every commit, use
[hk](https://hk.jdx.dev). Create `hk.pkl` in your project root:

```pkl
amends "package://github.com/jdx/hk/releases/download/v1.48.0/hk@1.48.0#/Config.pkl"

hooks {
	["pre-commit"] {
		fix = true
		steps {
			["eslint"] {
				glob = List("*")
				check = "eslint --no-warn-ignored {{files}}"
				fix = "eslint --fix --no-warn-ignored {{files}}"
			}
		}
	}
}
```

and then install hk and activate the hooks:

```bash
mise use hk pkl # or see https://hk.jdx.dev for other install methods
hk install
```

### pnpm's global virtual store

Only relevant if you have set
[`enableGlobalVirtualStore: true`](https://pnpm.io/global-virtual-store).
Otherwise pnpm's hoisting hides the problem and there is nothing to do.

With the setting on, a package's real location moves out of your project, so
TypeScript resolves each dependency's imports from its own declared dependencies
alone. Several packages in this preset's tree import types they never declare —
`eslint-flat-config-utils` imports from `eslint` without declaring it at all.
`skipLibCheck` hides the resulting `TS2307`, but the type still degrades to
`any`, which surfaces as misleading reports elsewhere:

```text
typescript(no-unsafe-argument): Unsafe argument of type Linter.Config[]
  assigned to a parameter of type TypedFlatConfigItem[]
```

Since `isentinel()` returns a `FlatConfigComposer` from that package, this hits
your `eslint.config.ts` directly. Add the companion pnpm plugin, which declares
the missing imports for you:

```bash
pnpm add --config @isentinel/pnpm-plugin-eslint-config
```

pnpm auto-loads any config dependency whose name matches its plugin pattern, so
there is nothing to configure. Use the CLI rather than hand-editing
`pnpm-workspace.yaml`: config dependencies are pinned to an exact version and
verified against an integrity hash that `pnpm add --config` records for you.

## View what rules are enabled

There is a visual tool to help you view what rules are enabled in your project
and apply them to what files,
[eslint-config-inspector](https://github.com/eslint/config-inspector)

Go to your project root that contains `eslint.config.ts` and run:

```bash
npx eslint-config-inspector
```

## Versioning Policy

This project follows [Semantic Versioning](https://semver.org/) for releases.
However, since this is just a config and involves opinions and many moving
parts, we don't treat rules changes as breaking changes.

### Changes Considered as Breaking Changes

- Node.js version requirement changes
- Huge refactors that might break the config
- Plugins made major changes that might break the config
- Changes that might affect most of the codebases

### Changes Considered as Non-breaking Changes

- Enable/disable rules and plugins (that might become stricter)
- Rules options changes
- Version bumps of dependencies

### I prefer XXX...

Sure, you can configure and override rules locally in your project to fit your
needs. If that still does not work for you, you can always fork this repo and
maintain your own. I am open to PRs that help improve the overall experience for
developers, and there may still be rules activated that do not apply to the
roblox-ts ecosystem.
