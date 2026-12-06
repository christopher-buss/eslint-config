---
name: renovate-triage
description: Triage a Renovate PR for new lint rules, options and fixes worth adopting into this preset.
disable-model-invocation: true
---

# Renovate triage

A Renovate PR bumps a dependency. Your job is to find what the new versions make possible for this preset and to recommend what to adopt. You recommend; the maintainer decides. Leave the working tree as you found it.

## The stance

This preset aims at **convergence**: two people who write the same task should produce the same code, down to formatting and naming. Every rule that removes a choice moves the codebase toward convergence. So the default answer for a new rule is _adopt_, at `error`, with the strictest options that still accept correct code.

Rejection carries the burden of proof. A valid rejection names its evidence:

- the rule reports correct code (show the false positive);
- it conflicts with a rule the preset already enables (name both);
- it catches no case that an enabled rule does not already catch (show the overlap comparison from step 3);
- it does not apply to the Node profile (show why). For Roblox, you do not reject: see the profile reference below.

Overlap with an enabled rule starts a comparison, not a rejection: the new rule may catch more, fix more, or run faster, and then it replaces the old one.

"Too strict", "noisy", "opinionated" and "most projects don't need it" are not evidence. Many new reports on this repo mean the rule found something; read them before judging.

A rule that adds new errors is a `patch`, not a breaking change. The README section "Changes Considered as Breaking Changes" is the single list of what is breaking; read it, and do not propose "add it, but off by default" to avoid a major.

## Profiles

Judge every item against both profiles; the answer may differ. You decide for Node; for Roblox, you give the evidence and the maintainer decides.

- **Node**: `type: "package"`, `roblox: false`. Normal Node / TypeScript packages.
- **Roblox**: the default, `roblox: true`. roblox-ts code compiles to Luau. The preset encodes what its Roblox projects can and cannot do in `src/eslint/configs/roblox.ts` and `src/rules/roblox.ts`. Read them, and judge against them, not against the public roblox-ts docs or compiler: the projects can use a newer TypeScript and language features that standard roblox-ts does not support. You do not decide if a rule is safe for Roblox. Put every rule that may apply to Roblox in a separate list for the maintainer: what it reports, and which Roblox code it touches.

## Steps

### 1. Inventory

Read the PR (`gh pr view`, `gh pr diff`) and list each package with its old and new version. For each package, read every release between the two versions (GitHub releases, `CHANGELOG.md`, or the package's docs). For oxlint, also run `pnpm gen` and read the diff of `src/generated/` (new native rules and changed capabilities).

Done when, for every bumped package, you have every item of these kinds: new rule, new option on an existing rule, changed default, deprecated or removed rule, and fix to a rule the preset enables or holds back.

### 2. Locate

For each item, find what the preset does today. Rule settings live in `src/rules/*.ts` and `src/eslint/configs/*.ts`; oxlint routing and its held-back rules live in `src/oxlint/routing.ts`.

- New rule: is its plugin loaded? Which enabled rules, in any plugin and in either engine, report the same kind of code? List every overlap.
- Changed default or new option: does the preset set that option, or does it inherit the new default?
- Fix: does it close an upstream issue linked in `src/oxlint/routing.ts`? Then the hold may be removable.
- New oxlint native port of a rule the preset enables: oxlint takes the rule over by default. Flag it; a native port that reports differently from the ESLint rule needs a hold.

Done when every item has its current state in the preset.

### 3. Judge

For every new rule and option, write what it catches and why the authors added it, from its docs. Then apply the stance to the Node profile and choose:

- **adopt**: severity and options;
- **replace**: adopt the new rule and turn off the overlapping one (name it);
- **keep both**: each catches cases the other misses (name one case each way);
- **reject**: the evidence, of the kinds listed in the stance.

For every overlap from step 2, compare the two rules side by side:

- **coverage**: write one test file with the cases from both rules' docs and tests, lint it with each rule, and list the cases only one of them reports;
- **autofix**: which one fixes, and whether the fix is safe;
- **cost**: native oxlint over ESLint, syntactic over type-aware;
- **options**: which one can express the preset's stricter choice.

The new rule catches everything the old one does and more, or the same at lower cost: **replace**. Each misses cases the other catches: **keep both**. The new rule catches a subset: **reject**.

These decisions are for Node only. For Roblox, do not choose: put each rule that may apply on the Roblox list with the same evidence, including the overlap comparison.

For each candidate you adopt or use as a replacement, enable it locally and lint this repo (`pnpm lint`). Read the reports: separate real findings from false positives. Put the config back as it was afterwards.

Done when every new rule and option has a Node decision with its evidence, every rule that may apply to Roblox is on the Roblox list, every overlap has a side-by-side comparison, and every adopted candidate has a local lint run.

### 4. Report

Report to the maintainer:

- one table per package: item, kind, current state, overlapping rules, decision, evidence;
- the Roblox list: each rule that may apply to Roblox, what it reports, and the Roblox code it touches, for the maintainer to decide;
- holds in `src/oxlint/routing.ts` that this release may let you remove, with the upstream link;
- new native oxlint ports that take over a preset rule;
- deprecations and removals the preset uses, with the replacement;
- the change intent each adoption needs (`patch` for rules and options);
- unresolved questions, as short as possible.
