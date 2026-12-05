---
"@isentinel/eslint-config": major
---

In hybrid mode, a user config entry for a rule that oxlint owns now fails config load outside the editor, and warns in the editor. Set the new `oxlintDeadRules` option (`"error"`, `"warn"` or `"off"`) to change this; `oxlintDeadRules: "warn"` keeps the old behavior. The `oxlintWarnDeadRules` option is removed.
