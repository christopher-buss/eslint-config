---
"@isentinel/eslint-config": patch
---

Run `unicorn/no-useless-undefined` as a native oxlint rule. It reports the same code as ESLint. Its autofix keeps `undefined` in TypeScript destructuring and unannotated parameter defaults, because removing it can cause a type error.
