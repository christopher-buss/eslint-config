---
"@isentinel/eslint-config": minor
---

Rule and option additions:

- `no-empty` no longer allows an empty `catch` block. Add a comment to the block to keep it.
- Treat Stryker directives as semantic comments.
- `isentinelOxfmt` `ignorePatterns` also accepts a function. It gets the preset patterns and returns the final list, so you can remove a preset pattern.
