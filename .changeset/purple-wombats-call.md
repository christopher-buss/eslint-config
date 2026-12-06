---
"@isentinel/eslint-config": major
---

Move the ESLint caches that `isentinel-lint` manages from the working directory to `node_modules/.cache/isentinel-lint`, next to the TypeScript builder state. Removing that directory, or `node_modules`, now removes both, so the type-aware cache no longer keeps stale results after the builder state is gone. Deleting only the builder's `.tsbuildinfo` files can still leave stale type-aware results; remove the whole directory instead. If you cache `.eslintcache*` in CI, cache `node_modules/.cache/isentinel-lint` instead. The runner ignores the old `.eslintcache-*` files in the working directory; you can delete them.
