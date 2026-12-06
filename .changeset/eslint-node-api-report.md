---
"@isentinel/eslint-config": major
---

`isentinel-lint` now runs ESLint through its Node API and prints one ESLint report for the whole run. `--eslint-args` accepts only `--max-warnings`, `--quiet`, `--format`, `--output-file`, `--rule`, `--flag`, `--fix-type`, `--cache-strategy` and `--no-inline-config`; other arguments are refused. `--max-warnings` now counts the warnings of all ESLint passes together. `--quiet` runs only the rules set to `error`, as ESLint's own CLI does, so `--fix` does not apply a warning's fix. The report lists files sorted by path. With `--fix`, only the report of the final fix step is printed.
