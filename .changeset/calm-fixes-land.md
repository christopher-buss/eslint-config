---
"@isentinel/eslint-config": patch
---

Fixes:

- Oxlint: honor `typescript.typeAwareRoot`.
- Oxfmt: apply EditorConfig overrides to nested files, in section order.
- Load `oxfmt.config.ts` with Node when Node can strip types, as oxfmt does. This prevents `EBUSY` failures on Windows when several ESLint processes load the config together.
- Use Flawless to match file names to default exports.
- Keep the `const enum` ban in TypeScript files. Relax rules for config files, root `*.shared.*` files and `.d.ts` files.
- Turn core `dot-notation` off for all TypeScript files, also files without type information.
- Run `ts/no-unnecessary-type-constraint` without type information.
