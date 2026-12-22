---
"@isentinel/eslint-config": patch
---

Update `@pobammer-ts/small-rules` to 3.14.0. The plugin imports only the Effect modules it needs, so it loads fewer modules at startup. `small-rules/no-array-constructor-elements` now also reports annotated empty arrays.
