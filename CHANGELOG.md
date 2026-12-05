# @isentinel/eslint-config

## 8.0.1

### Patch Changes

- Update dependencies:

  - Update `@cspell/eslint-plugin` from `10.5.0` to `10.7.0`
  - Update `@oxlint/plugins` from `1.94.0` to `1.96.0`
  - Update `@pobammer-ts/small-rules` from `3.13.0` to `3.13.2`
  - Update `eslint-config-prettier` from `10.1.8` to `10.1.9`
  - Update `eslint-plugin-flawless` from `1.18.1` to `1.19.0`
  - Update `eslint-plugin-jsdoc` from `65.4.7` to `65.6.3`
  - Update `eslint-plugin-oxfmt` from `0.33.0` to `0.35.0`
  - Update `eslint-plugin-perfectionist` from `5.13.0` to `5.14.0`
  - Update `eslint-plugin-sentinel` from `0.1.2` to `0.1.3`
  - Update `eslint-plugin-sonarjs` from `4.2.2` to `4.2.3`
  - Update `eslint-plugin-toml` from `1.5.0` to `1.5.1`
  - Update `jsonc-eslint-parser` from `3.3.0` to `3.3.2`
  - Add `oxc-parser` at `0.112.0`
  - Update `oxfmt` from `0.79.0` to `0.81.0`
  - Update `oxlint-plugin-eslint` from `1.94.0` to `1.96.0`
  - Update peer dependency `oxlint` from `>=1.94.0` to `>=1.96.0`
  - Update peer dependency `oxlint-tsgolint` from `>=7.0.2007` to `>=7.0.2008`

- Update oxfmt to 0.81.0. Oxfmt now orders imports from the same module differently, so projects with a custom import group that puts type imports first may see reordered imports.
