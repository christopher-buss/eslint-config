---
"@isentinel/eslint-config": major
---

Base the default severity on editor detection only. Outside the editor (CLI, git hooks, CI, agents), `warn` becomes `error`, so warnings now fail the run; an explicit `defaultSeverity` still wins. Agent detection no longer changes the config: the `isAgent` option and the `isInGitHooksOrLintStaged` export are removed. Git hooks are never editor mode. `isentinel-lint` sets `ESLINT_IN_EDITOR=false` on its children unless you set it, so manual, agent and hook runs share one cache.
