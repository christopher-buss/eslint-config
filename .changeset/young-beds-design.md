---
"@isentinel/eslint-config": major
---

The oxlint factory `isentinel()` from `@isentinel/eslint-config/oxlint` is now async and returns `Promise<OxlintConfig>`, like the ESLint factory. In an interactive terminal it first offers to install the optional peer packages the options need (none with `jsPlugins: false`). `export default isentinel(...)` still works, because oxlint awaits the default export. Code that composes the config (inside `extends`, spreading it, or reading its fields) must use `await isentinel(...)`: oxlint silently ignores a Promise in `extends`.
