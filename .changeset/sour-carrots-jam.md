---
"@isentinel/eslint-config": patch
---

Stop `flawless/naming-convention` from reporting class members marked `override`. The base class sets their names, for example `_read` and `_write` in a `node:stream` subclass.
