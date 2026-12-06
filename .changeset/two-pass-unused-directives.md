---
"@isentinel/eslint-config": major
---

`isentinel-lint` now reports unused `eslint-disable` directives in its default two-pass mode. A directive is unused only when every pass that linted the file reports it as unused, so a run that passed before can now fail. `--fix` now removes these directives.
