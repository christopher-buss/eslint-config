---
"@isentinel/eslint-config": minor
---

Apply the Jest rules and settings to every source file in a `test` folder, in both the ESLint and oxlint factories, so setup files and helpers are linted too. Rules that only fit a spec file, and the type-aware rules, stay off in those files. Set `jest.files` to choose the files yourself.
