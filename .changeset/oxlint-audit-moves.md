---
"@isentinel/eslint-config": patch
---

Run `unicorn/no-useless-undefined` as a native oxlint rule. It reports the same code as ESLint. Its autofix keeps `undefined` in TypeScript destructuring and unannotated parameter defaults, because removing it can cause a type error.

Run `ts/no-unsafe-class-instance-assignment` in oxlint (tsgolint). The false positive that kept it in ESLint (`no-unsafe-member-access`, `no-unsafe-call` and `no-unsafe-return` report a contextually typed arrow parameter in a destructuring default as `any`) also occurs in typescript-eslint (https://github.com/typescript-eslint/typescript-eslint/issues/13274), so the two engines give the same result. Disable the reporting rule on that line where it occurs.

Run `unicorn/no-unsafe-string-replacement` in the type-aware ESLint pass of `isentinel-lint`. Without type information the rule reports `replace` calls on objects that are not strings, for example a class with its own `replace(key, value)` method.

The `staysInEslint` reason for `vitest/valid-title` now says what oxlint does under `settings.vitest.typecheck`: it skips all checks on `describe` titles.
