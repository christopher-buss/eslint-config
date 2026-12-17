---
"@isentinel/eslint-config": minor
---

Align ESLint with oxlint:

- ESLint reports default exports with `import/no-default-export` in source files, as oxlint does. `.d.ts` files, build configs, root files and code blocks are exempt. This replaces the game-only "Prefer named exports" selector, which had no effect.
- Allow `const enum` in roblox files.
- Oxlint bans `const enum` with `oxc/no-const-enum` only, not also with `no-restricted-syntax`.
