---
"@isentinel/eslint-config": minor
---

Format TOML with oxfmt (two-space indent). The TOML array, indent and spacing rules that conflict with oxfmt turn off when it formats TOML. Set `formatters: { toml: false }` to keep the old rules.
