---
"@isentinel/eslint-config": patch
---

`staysInEslint` (from `@isentinel/eslint-config/oxlint`) now builds its entries for rules held back by an oxlint bug from one list that also names the upstream issues. The reason for `unicorn/no-unsafe-string-replacement` now says the real cause: the rule reads types when the parser gives them, and oxlint jsPlugins have none. No rule changes engine.
