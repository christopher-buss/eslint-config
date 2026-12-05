---
"@isentinel/eslint-config": patch
---

Update `@eslint/markdown` to v9, and stop `--fix` from deleting `eslint-disable` comments in Markdown that one lint pass still uses. A directive above a code block is now reported as unused only when neither the Markdown file nor the code block uses it, and only once.
