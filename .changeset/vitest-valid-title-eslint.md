---
"@isentinel/eslint-config": patch
---

Run `vitest/valid-title` in ESLint, not oxlint, in hybrid mode. Oxlint's native port of this rule does not use type information, so with `test.vitest.typecheck` it still reports function, class and string-variable titles. It also ignored the preset's `mustMatch` option, so in hybrid mode `it` titles that do not start with "should" are now reported.
