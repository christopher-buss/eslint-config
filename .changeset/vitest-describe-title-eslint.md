---
"@isentinel/eslint-config": patch
---

Run `vitest/prefer-describe-function-title` in ESLint, not oxlint, in hybrid mode. Oxlint's native port of this rule does not use type information, so with `test.vitest.typecheck` it reported nothing.
