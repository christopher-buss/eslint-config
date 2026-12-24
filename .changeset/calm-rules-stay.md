---
"@isentinel/eslint-config": minor
---

Add `keepInEslint`, a list of rules that stay in ESLint in hybrid mode although oxlint covers them. Pass the same list to both factories: ESLint keeps the rules, the dead rule check accepts them in your own configs, and oxlint turns them off.
