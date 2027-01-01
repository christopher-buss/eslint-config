---
"@isentinel/eslint-config": minor
---

Add `jest.helpers`, the files that support the tests but hold none. They get the Jest rules without the ones that only fit a spec file. The default is every source file in a `test` folder, as before. `jest/prefer-hooks-in-order` is now off in these files.
