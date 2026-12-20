---
"@isentinel/eslint-config": patch
---

The oxlint factory with `jsPlugins: false` no longer needs the optional jsPlugin peers (such as `eslint-plugin-jest` and `@vitest/eslint-plugin`) installed, and it now excludes the `jest.ignores` and `vitest.ignores` files from the test rules.
