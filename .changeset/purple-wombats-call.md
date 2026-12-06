---
"@isentinel/eslint-config": major
---

Move the ESLint caches that `isentinel-lint` manages from the working directory to `node_modules/.cache/isentinel-lint`, next to the TypeScript builder state. The two are now always removed together, so a lost builder state can no longer leave stale type-aware results in the cache. If you cache `.eslintcache*` in CI, cache `node_modules/.cache/isentinel-lint` instead. The runner ignores the old `.eslintcache-*` files in the working directory; you can delete them.
