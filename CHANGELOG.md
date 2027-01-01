# @isentinel/eslint-config

## 9.7.0

### Minor Changes

- Add `jest.helpers`, the files that support the tests but hold none. They get the Jest rules without the ones that only fit a spec file. The default is every source file in a `test` folder, as before. `jest/prefer-hooks-in-order` is now off in these files.

## 9.6.0

### Minor Changes

- Apply the Jest rules and settings to every source file in a `test` folder, in both the ESLint and oxlint factories, so setup files and helpers are linted too. Rules that only fit a spec file, and the type-aware rules, stay off in those files. Set `jest.files` to choose the files yourself.

### Patch Changes

- Keep the full Jest rules on for a spec file that a `!` pattern in `jest.ignores` includes again.

## 9.5.0

### Minor Changes

- Limit each directory to 7 source files with `antiSlop: true` (`flawless/max-files-per-directory`). Root files are exempt.

## 9.4.0

### Minor Changes

- Limit each Jest and Vitest test file to one top-level `describe` (`require-top-level-describe` now sets `maxNumberOfTopLevelDescribes: 1`).

- Add explain mode: with `ESLINT_EXPLAIN=1` in the environment, both factories build a config that runs only the rules in the new `explain` option. Each listed rule keeps its options and files, no ESLint rule that needs type information runs, and only the plugins of the listed rules are loaded. `explainMode` and `applyExplainMode` let a wrapper config apply the same filter to its own rules and plugins.

### Patch Changes

- Make the type-aware Roblox rules follow `roblox.files` when `filesTypeAware` is not set, so files outside the Roblox scope no longer get them.

## 9.3.0

### Minor Changes

- Add `keepInEslint`, a list of rules that stay in ESLint in hybrid mode although oxlint covers them. Pass the same list to both factories: ESLint keeps the rules, the dead rule check accepts them in your own configs, and oxlint turns them off.

## 9.2.2

### Patch Changes

- Update `@pobammer-ts/small-rules` to 3.14.0. The plugin imports only the Effect modules it needs, so it loads fewer modules at startup. `small-rules/no-array-constructor-elements` now also reports annotated empty arrays.

## 9.2.1

### Patch Changes

- Update eslint-plugin-flawless to 1.21.0. Its new `flawless/max-files-per-directory` rule is available but not enabled.

## 9.2.0

### Minor Changes

- Enable four `@interfere/landmines` test rules (`no-cold-import-in-test`, `no-elapsed-time-bound`, `no-fixed-sleep`, `no-parameter-branch`) when `test` is on, in both ESLint and oxlint. `@interfere/landmines` is a new optional peer dependency.

### Patch Changes

- The oxlint factory with `jsPlugins: false` no longer needs the optional jsPlugin peers (such as `eslint-plugin-jest` and `@vitest/eslint-plugin`) installed, and it now excludes the `jest.ignores` and `vitest.ignores` files from the test rules.

## 9.1.0

### Minor Changes

- Align ESLint with oxlint:

  - ESLint reports default exports with `import/no-default-export` in source files, as oxlint does. `.d.ts` files, build configs, root files and code blocks are exempt. This replaces the game-only "Prefer named exports" selector, which had no effect.
  - Allow `const enum` in roblox files.
  - Oxlint bans `const enum` with `oxc/no-const-enum` only, not also with `no-restricted-syntax`.

### Patch Changes

- Turn off `max-classes-per-file` in test files, for ESLint and oxlint.

## 9.0.2

### Patch Changes

- Update eslint-plugin-flawless to 1.20.0. Individual naming selectors take priority over group selectors. The preset continues to allow inherited names on override methods and properties.

## 9.0.1

### Patch Changes

- Stop `flawless/naming-convention` from reporting class members marked `override`. The base class sets their names, for example `_read` and `_write` in a `node:stream` subclass.

## 9.0.0

### Major Changes

- Base the default severity on editor detection only. Outside the editor (CLI, git hooks, CI, agents), `warn` becomes `error`, so warnings now fail the run; an explicit `defaultSeverity` still wins. Agent detection no longer changes the config: the `isAgent` option and the `isInGitHooksOrLintStaged` export are removed. Git hooks are never editor mode. `isentinel-lint` sets `ESLINT_IN_EDITOR=false` on its children unless you set it, so manual, agent and hook runs share one cache.

- `isentinel-lint` now runs ESLint through its Node API and prints one ESLint report for the whole run. `--eslint-args` accepts only `--max-warnings`, `--quiet`, `--format`, `--output-file`, `--rule`, `--flag`, `--fix-type`, `--cache-strategy` and `--no-inline-config`; other arguments are refused. `--max-warnings` now counts the warnings of all ESLint passes together. `--quiet` behaves as in ESLint's own CLI: it hides warnings and `--fix` applies no warning's fix, but with `--max-warnings` the warnings still count toward the limit. The report lists files sorted by path. With `--fix`, only the report of the final fix step is printed.

- Move the ESLint caches that `isentinel-lint` manages from the working directory to `node_modules/.cache/isentinel-lint`, next to the TypeScript builder state. Removing that directory, or `node_modules`, now removes both. If you cache `.eslintcache*` in CI, cache `node_modules/.cache/isentinel-lint` instead. The runner ignores the old `.eslintcache-*` files in the working directory; you can delete them.

- In hybrid mode, a user config entry for a rule that oxlint owns now fails config load outside the editor, and warns in the editor. Set the new `oxlintDeadRules` option (`"error"`, `"warn"` or `"off"`) to change this; `oxlintDeadRules: "warn"` keeps the old behavior. The `oxlintWarnDeadRules` option is removed.

- The oxlint factory now omits `options` from a nested config (a `configDirectory` below the run directory), because oxlint rejects `options` there. Setting `options` in such a package config now throws, unless oxlint runs with `-c`/`--config`. Rule selection does not change.

- `isentinel-lint` now reports unused `eslint-disable` directives in its default two-pass mode. A directive is unused only when every pass that linted the file reports it as unused, so a run that passed before can now fail. `--fix` now removes these directives.

- Turn on `test.vitest.typecheck` by default. Vitest rules such as `vitest/valid-title` then read the type of a test title, so they accept function, class and string-variable titles. Test files need type information (a `tsconfig.json` that includes them). Set `typecheck: false` to get the old behavior.

- The oxlint factory `isentinel()` from `@isentinel/eslint-config/oxlint` is now async and returns `Promise<OxlintConfig>`, like the ESLint factory. In an interactive terminal it first offers to install the optional peer packages the options need (none with `jsPlugins: false`). `export default isentinel(...)` still works, because oxlint awaits the default export. Code that composes the config (inside `extends`, spreading it, or reading its fields) must use `await isentinel(...)`: oxlint silently ignores a Promise in `extends`.

### Minor Changes

- Format TOML with oxfmt (two-space indent). The TOML array, indent and spacing rules that conflict with oxfmt turn off when it formats TOML. Set `formatters: { toml: false }` to keep the old rules.

- Lint TypeScript code fences in JSDoc `@example` blocks with the same rules as TypeScript fences in Markdown. This works also when Markdown linting is off.

- Enable `node/no-unsupported-features/es-builtins`, `es-syntax` and `node-builtins` for non-Roblox files, against the Node major the project targets. Experimental builtins that the target version ships are allowed. The rules stay off when the Node version is unknown.

- Rule and option additions:

  - `no-empty` no longer allows an empty `catch` block. Add a comment to the block to keep it.
  - Treat Stryker directives as semantic comments.
  - `isentinelOxfmt` `ignorePatterns` also accepts a function. It gets the preset patterns and returns the final list, so you can remove a preset pattern.

### Patch Changes

- `isentinel-lint` now names itself to the machine budget, so a budget build that keeps records writes one for each child, with how the child ended. When a lease gives a `spawn`, the child starts through it, inside the lease's job. With `@isentinel/machine-budget` 0.2.1, which has neither, runs are as before.

- Fixes:

  - Oxlint: honor `typescript.typeAwareRoot`.
  - Oxfmt: apply EditorConfig overrides to nested files, in section order.
  - Load `oxfmt.config.ts` with Node when Node can strip types, as oxfmt does. This prevents `EBUSY` failures on Windows when several ESLint processes load the config together.
  - Use Flawless to match file names to default exports.
  - Keep the `const enum` ban in TypeScript files. Relax rules for config files, root `*.shared.*` files and `.d.ts` files.
  - Turn core `dot-notation` off for all TypeScript files, also files without type information.
  - Run `ts/no-unnecessary-type-constraint` without type information.

- Update `@eslint/markdown` to v9, and stop `--fix` from deleting `eslint-disable` comments in Markdown that one lint pass still uses. A directive above a code block is now reported as unused only when neither the Markdown file nor the code block uses it, and only once.

- Update dependencies:

  - Update `@cspell/eslint-plugin` from `10.5.0` to `10.7.0`
  - Update `@eslint/markdown` from `8.0.3` to `9.0.0`
  - Update `@oxlint/plugins` from `1.94.0` to `1.96.0`
  - Update `@pobammer-ts/small-rules` from `3.13.0` to `3.13.2`
  - Update `@typescript-eslint/eslint-plugin` from `8.73.0` to `8.74.0`
  - Update `@typescript-eslint/parser` from `8.73.0` to `8.74.0`
  - Update `concurrently` from `10.0.7` to `10.1.0`
  - Update `eslint-config-prettier` from `10.1.8` to `10.1.9`
  - Remove `eslint-merge-processors`
  - Update `eslint-plugin-flawless` from `1.18.1` to `1.19.0`
  - Update `eslint-plugin-jsdoc` from `65.4.7` to `65.6.3`
  - Update `eslint-plugin-oxfmt` from `0.33.0` to `0.35.0`
  - Update `eslint-plugin-perfectionist` from `5.13.0` to `5.14.0`
  - Update `eslint-plugin-sentinel` from `0.1.2` to `0.1.3`
  - Update `eslint-plugin-sonarjs` from `4.2.2` to `4.2.3`
  - Update `eslint-plugin-toml` from `1.5.0` to `1.5.1`
  - Update `globals` from `17.14.0` to `17.15.0`
  - Update `jsonc-eslint-parser` from `3.3.0` to `3.3.2`
  - Add `oxc-parser` at `0.161.0`
  - Update `oxfmt` from `0.79.0` to `0.81.0`
  - Update `oxlint-plugin-eslint` from `1.94.0` to `1.96.0`
  - Update `prettier` from `3.10.1` to `3.10.2`
  - Add peer dependency `eslint-plugin-erasable-syntax-only` at `^0.7.3`
  - Update peer dependency `oxlint` from `>=1.94.0` to `>=1.96.0`
  - Update peer dependency `oxlint-tsgolint` from `>=7.0.2007` to `>=7.0.2008`

- Declare `eslint-plugin-erasable-syntax-only` as an optional peer dependency.

- Lint Markdown code blocks with the optionally type-aware rules (for example `unicorn/no-unsafe-string-replacement` and `unicorn/prefer-combined-guards`) in `isentinel-lint`. The type-aware pass ignores Markdown, and the fast pass dropped these rules, so no pass ran them on Markdown code blocks. The fast pass now keeps them for Markdown code blocks only, where they run without type information.

- Run `unicorn/no-useless-undefined` as a native oxlint rule. It reports the same code as ESLint. Its autofix keeps `undefined` in TypeScript destructuring and unannotated parameter defaults, because removing it can cause a type error.

  Run `ts/no-unsafe-class-instance-assignment` in oxlint (tsgolint). The false positive that kept it in ESLint (`no-unsafe-member-access`, `no-unsafe-call` and `no-unsafe-return` report a contextually typed arrow parameter in a destructuring default as `any`) also occurs in typescript-eslint (https://github.com/typescript-eslint/typescript-eslint/issues/13274), so the two engines give the same result. Disable the reporting rule on that line where it occurs.

  Run `unicorn/no-unsafe-string-replacement` in the type-aware ESLint pass of `isentinel-lint`. Without type information the rule reports `replace` calls on objects that are not strings, for example a class with its own `replace(key, value)` method.

  The `staysInEslint` reason for `vitest/valid-title` now says what oxlint does under `settings.vitest.typecheck`: it skips all checks on `describe` titles.

- `staysInEslint` (from `@isentinel/eslint-config/oxlint`) now builds its entries for rules held back by an oxlint bug from one list that also names the upstream issues.

- Run `vitest/prefer-each` and `no-loop-func` in oxlint: its native rules now give the same results as ESLint.

- `isentinel-lint` now deletes the type-aware cache when the TypeScript builder has no state. Before, a cache that outlived that state (for example, after only the `.tsbuildinfo` files were deleted) could keep stale results for files whose imported types changed. A cache is kept as before when builder state exists.

- `isentinel-lint` no longer exits 0 while the type-aware cache holds errors. A skipped pass now prints the results its cache holds, as ESLint does on a cache hit, and an error among them fails the run (#820, #833). The fast pass now skips the same way when none of its files changed, so a run with no change starts no ESLint child.

  The type-aware cache also drops results that could be stale in three more cases: an importer behind a re-export or another file whose declaration did not change, a project with `isolatedModules` or `verbatimModuleSyntax`, and the module that a changed `declare module` augments. A narrow run now drops these results for files outside its targets too. The runner joins the machine budget only when it starts a child.

- Run `vitest/prefer-comparison-matcher` in the type-aware pass, so `test.vitest.typecheck: true` no longer crashes the syntactic pass.

- Run `vitest/prefer-describe-function-title` in ESLint, not oxlint, in hybrid mode. Oxlint's native port of this rule does not use type information, so with `test.vitest.typecheck` it reported nothing.

- Run `vitest/valid-title` in ESLint, not oxlint, in hybrid mode. Oxlint's native port of this rule does not use type information, so with `test.vitest.typecheck` it still reports function, class and string-variable titles. It also ignored the preset's `mustMatch` option, so in hybrid mode `it` titles that do not start with "should" are now reported.

- Update oxfmt to 0.81.0. Oxfmt now orders imports from the same module differently, so projects with a custom import group that puts type imports first may see reordered imports.
