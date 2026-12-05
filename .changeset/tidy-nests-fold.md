---
"@isentinel/eslint-config": major
---

The oxlint factory now omits `options` from a nested config (a `configDirectory` below the run directory), because oxlint rejects `options` there. Setting `options` in such a package config now throws, unless oxlint runs with `-c`/`--config`. Rule selection does not change.
