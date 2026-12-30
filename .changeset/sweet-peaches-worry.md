---
"@isentinel/eslint-config": minor
---

Add explain mode: with `ESLINT_EXPLAIN=1` in the environment, both factories build a config that runs only the rules in the new `explain` option. Each listed rule keeps its options and files, no ESLint rule that needs type information runs, and only the plugins of the listed rules are loaded. `explainMode` and `applyExplainMode` let a wrapper config apply the same filter to its own rules and plugins.
