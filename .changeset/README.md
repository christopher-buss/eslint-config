# Change intents

Every `*.md` file here (except this README) is a **change intent**: a record of
which packages a change affects, how far to bump each one, and the summary that
becomes the `CHANGELOG.md` entry.

Record one with:

```bash
pnpm change
```

To state that a change to a shipped file deliberately needs no release:

```bash
pnpm change --bump none @isentinel/eslint-config
```

Preview what the pending intents will produce:

```bash
pnpm change status
```

`@isentinel/eslint-config` and `@isentinel/pnpm-plugin-eslint-config` form one
fixed group, so an intent for either releases both at the same version.

The `Changeset Check` workflow fails a PR that changes a shipped file (`bin/`,
`src/`, `tsdown.config.ts`, either `package.json`, or the plugin's `.mjs` files)
without adding or modifying an intent. Tests do not count as shipped.

Renovate PRs need no intent. On each push to `main`, the release workflow runs
`scripts/dependency-intent.ts`, which compares the published `dependencies`,
`optionalDependencies` and `peerDependencies` (catalogs resolved) with the last
`v*` tag and writes one `patch` intent, `dependency-updates.md`, that lists
every change. That name is reserved: do not commit a file with it. A dependency
update that needs more than a patch still needs a human intent.

Intents are consumed by `pnpm version -r`, which runs in CI and opens the
`chore: release v<x.y.z>` PR. Merging that PR tags and publishes. Never edit
package versions by hand.

`ledger.yaml` is written by `pnpm version -r` and records which intents each
released version consumed. Do not edit it by hand.

Configuration lives under the `versioning` key in `pnpm-workspace.yaml`.
