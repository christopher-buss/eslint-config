---
"@isentinel/eslint-config": major
---

Turn on `test.vitest.typecheck` by default. Vitest rules such as `vitest/valid-title` then read the type of a test title, so they accept function, class and string-variable titles. Test files need type information (a `tsconfig.json` that includes them). Set `typecheck: false` to get the old behavior.
