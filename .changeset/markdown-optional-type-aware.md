---
"@isentinel/eslint-config": patch
---

Lint Markdown code blocks with the optionally type-aware rules (for example `unicorn/no-unsafe-string-replacement` and `unicorn/prefer-combined-guards`) in `isentinel-lint`. The type-aware pass ignores Markdown, and the fast pass dropped these rules, so no pass ran them on Markdown code blocks. The fast pass now keeps them for Markdown code blocks only, where they run without type information.
