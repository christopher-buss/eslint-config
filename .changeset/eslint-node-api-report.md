---
"@isentinel/eslint-config": major
---

`isentinel-lint` now runs ESLint through its Node API and prints one ESLint report for the whole run. `--eslint-args` accepts only `--max-warnings`, `--quiet`, `--format`, `--output-file`, `--rule`, `--flag`, `--fix-type`, `--cache-strategy` and `--no-inline-config`; other arguments are refused. `--max-warnings` now counts the warnings of all ESLint passes together. With `--fix`, only the report of the final fix step is printed.
