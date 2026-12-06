---
"@isentinel/eslint-config": patch
---

`isentinel-lint` now deletes the type-aware cache when the TypeScript builder has no state. Before, a cache that outlived that state (for example, after only the `.tsbuildinfo` files were deleted) could keep stale results for files whose imported types changed. A cache is kept as before when builder state exists.
