# @isentinel/eslint-config

## 9.0.0

### Major Changes

- Base the default severity on editor detection only. Outside the editor (CLI, git hooks, CI, agents), `warn` becomes `error`, so warnings now fail the run; an explicit `defaultSeverity` still wins. Agent detection no longer changes the config: the `isAgent` option and the `isInGitHooksOrLintStaged` export are removed. Git hooks are never editor mode. `isentinel-lint` sets `ESLINT_IN_EDITOR=false` on its children unless you set it, so manual, agent and hook runs share one cache.

- Move the ESLint caches that `isentinel-lint` manages from the working directory to `node_modules/.cache/isentinel-lint`, next to the TypeScript builder state. Removing that directory, or `node_modules`, now removes both. If you cache `.eslintcache*` in CI, cache `node_modules/.cache/isentinel-lint` instead. The runner ignores the old `.eslintcache-*` files in the working directory; you can delete them.

- In hybrid mode, a user config entry for a rule that oxlint owns now fails config load outside the editor, and warns in the editor. Set the new `oxlintDeadRules` option (`"error"`, `"warn"` or `"off"`) to change this; `oxlintDeadRules: "warn"` keeps the old behavior. The `oxlintWarnDeadRules` option is removed.

- The oxlint factory now omits `options` from a nested config (a `configDirectory` below the run directory), because oxlint rejects `options` there. Setting `options` in such a package config now throws, unless oxlint runs with `-c`/`--config`. Rule selection does not change.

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

- `isentinel-lint` now deletes the type-aware cache when the TypeScript builder has no state. Before, a cache that outlived that state (for example, after only the `.tsbuildinfo` files were deleted) could keep stale results for files whose imported types changed. A cache is kept as before when builder state exists.

- Run `vitest/prefer-comparison-matcher` in the type-aware pass, so `test.vitest.typecheck: true` no longer crashes the syntactic pass.

- Run `vitest/prefer-describe-function-title` in ESLint, not oxlint, in hybrid mode. Oxlint's native port of this rule does not use type information, so with `test.vitest.typecheck` it reported nothing.

- Run `vitest/valid-title` in ESLint, not oxlint, in hybrid mode. Oxlint's native port of this rule does not use type information, so with `test.vitest.typecheck` it still reports function, class and string-variable titles. It also ignored the preset's `mustMatch` option, so in hybrid mode `it` titles that do not start with "should" are now reported.

- Update oxfmt to 0.81.0. Oxfmt now orders imports from the same module differently, so projects with a custom import group that puts type imports first may see reordered imports.
