---
"@isentinel/eslint-config": patch
---

`isentinel-lint` no longer exits 0 while the type-aware cache holds errors. A skipped pass now prints the results its cache holds, as ESLint does on a cache hit, and an error among them fails the run (#820, #833). The fast pass now skips the same way when none of its files changed, so a run with no change starts no ESLint child.

The type-aware cache also drops results that could be stale in three more cases: an importer behind a re-export or another file whose declaration did not change, a project with `isolatedModules` or `verbatimModuleSyntax`, and the module that a changed `declare module` augments. A narrow run now drops these results for files outside its targets too. The runner joins the machine budget only when it starts a child.
