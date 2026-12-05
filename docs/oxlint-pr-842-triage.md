# Oxlint rule triage for PR #842

The dependency update moves Oxlint from 1.94.0 to 1.96.0 and `oxlint-tsgolint`
from 7.0.2007 to 7.0.2009.
[Renovate PR #842](https://github.com/christopher-buss/eslint-config/pull/842)

The follow-up branch pins tsrs 7.1.0-beta.tsrs9, raises the Oxlint peer minimum
to 1.96.0, enables the JSDoc warning in the package and full presets, and moves
the existing Vitest padding warning to native Oxlint. It keeps
`ts/no-unsafe-class-instance-assignment` on ESLint.
[tsrs beta 9 release](https://github.com/oxc-project/tsrs/releases/tag/v7.1.0-beta.tsrs9)

## Jest and Vitest padding

- Oxlint 1.96.0 adds six rules each for Jest and Vitest. The five individual
  rules cover spacing around `afterEach`, `beforeAll`, `beforeEach`, `describe`,
  and groups of assertions. The sixth, `padding-around-all`, combines those five
  with the existing rules for `afterAll` and test blocks. The preset already
  enables the aggregate as a warning when stylistic rules are enabled.
  [Oxlint 1.96.0 release](https://github.com/oxc-project/oxc/releases/tag/oxlint_v1.96.0)
  · [Aggregate rule](https://github.com/oxc-project/oxc/pull/30035) ·
  [Preset test rules](../src/rules/test.ts)
- Regenerating the native rule list routes `vitest/padding-around-all` to
  Oxlint. A smoke test covering hooks, adjacent tests, and mixed `expect` and
  `expectTypeOf` calls produced the same nine warnings and the same fixed text
  after line-ending normalization as `@vitest/eslint-plugin` 1.6.28. Keep Jest
  on its JS plugin so Roblox tests continue to recognize imports from
  `@rbxts/jest-globals`. [Routing policies](../src/oxlint/adapters.ts) ·
  [Roblox Jest compatibility issue](https://github.com/oxc-project/oxc/issues/23290)
- The ports preserve the grouping policy. Consecutive `expect` statements can
  stay together. Vitest also groups consecutive `expectTypeOf` statements and
  requires a blank line when switching between the two assertion kinds. Oxlint
  1.96.0 also aligns the two older rules with upstream by checking both sides of
  matching statements and handling plain blocks, switch cases, labels, and
  semicolon-less code. Fix output can differ. Oxlint replaces the whitespace
  between same-line statements with two newlines, while the ESLint plugins
  insert the newlines and retain the existing space.
  [Oxlint assertion groups](https://github.com/oxc-project/oxc/blob/oxlint_v1.96.0/crates/oxc_linter/src/rules/shared/jest_vitest/padding_around_expect_groups.rs)
  ·
  [Jest assertion groups](https://github.com/jest-community/eslint-plugin-jest/blob/v29.17.0/src/rules/padding-around-expect-groups.ts)
  ·
  [Vitest assertion groups](https://github.com/vitest-dev/eslint-plugin-vitest/blob/v1.6.28/src/rules/padding-around-expect-groups.ts)
  ·
  [Upstream parity change and fix differences](https://github.com/oxc-project/oxc/pull/30029)
- I compared native Oxlint 1.96.0 against `@vitest/eslint-plugin` 1.6.28 in
  ESLint and through Oxlint's JS-plugin runner. Diagnostic positions matched in
  all 15 cases, including aliases, namespace imports, shadowed names, hooks,
  chained tests, assertion groups, comments, and nested blocks. Both engines
  skipped aliased and namespace calls and reported matching names from
  non-Vitest imports in the cases tested. Fixes matched in 13 cases. With two
  statements on the same line, the native fix removed the space between them and
  the JS fix retained it on the new line. In a nested block this can leave the
  moved statement at column one with native Oxlint.

## JSDoc template descriptions

`jsdoc/require-template-description` asks authors to explain existing
`@template` tags. It complements `jsdoc/require-template`, which already
requires the tags in the package and full presets. The installed ESLint plugin
also provides the rule, so a shared warning is possible. A smoke test found both
implementations report plain, constrained, and defaulted tags with missing
descriptions. The native rule accepts multiline descriptions and reports the
first missing description per comment.
[Preset JSDoc rules](../src/rules/jsdoc.ts) ·
[Oxlint implementation and tests](https://github.com/oxc-project/oxc/blob/oxlint_v1.96.0/crates/oxc_linter/src/rules/jsdoc/require_template_description.rs#L29-L151)
·
[ESLint examples](https://github.com/gajus/eslint-plugin-jsdoc/blob/v65.4.7/docs/rules/require-template-description.md)

## Unsafe class instance assignments

The preset already enables this rule as an error in ESLint. It catches
structurally compatible values used where an actual class instance is expected,
such as an object literal that bypasses constructor initialization. Oxlint added
support in 1.95.0. The implementation shipped in tsgolint 7.0.2008 and tsrs
7.1.0-beta.tsrs5. [Preset TypeScript rules](../src/rules/typescript.ts) ·
[Oxlint 1.95.0 release](https://github.com/oxc-project/oxc/releases/tag/oxlint_v1.95.0)
·
[tsgolint release](https://github.com/oxc-project/tsgolint/releases/tag/v7.0.2008)
·
[tsrs release](https://github.com/oxc-project/tsrs/releases/tag/v7.1.0-beta.tsrs5)

The PR's `lint` and `test` jobs fail because regeneration routes the rule to
Oxlint, which prefers the installed `tsrs` beta 2 over tsgolint. Beta 2 aborts
with an unknown-rule error. The route change also makes an ESLint suppression
unused and changes the Oxlint config snapshots. I reproduced the backend error
in an isolated install. Pinning tsgolint 7.0.2009 or upgrading to tsrs beta 5 or
beta 7 made the fixture report the intended class-instance diagnostic.
[Workspace pin](../pnpm-workspace.yaml) ·
[Backend selection](https://github.com/oxc-project/oxc/issues/29152) ·
[CI lint log](https://github.com/christopher-buss/eslint-config/actions/runs/47531489595/job/145709456615)
·
[CI test log](https://github.com/christopher-buss/eslint-config/actions/runs/47531489595/job/145709456622)

With Oxlint 1.96.0 and tsgolint 7.0.2009, I also reproduced the reported
`no-unsafe-return` false positive. The same fixture was clean on tsrs beta 7.
Since the preset supports either backend, the follow-up explicitly routes the
rule to ESLint. Moving it later requires checking both backends and aligning
their supported versions with the generated config.
[False-positive report](https://github.com/oxc-project/oxc/issues/30457) ·
[Routing](../src/oxlint/routing.ts)
