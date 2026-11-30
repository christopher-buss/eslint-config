/**
 * Selectors the preset bans through `no-restricted-syntax` in every source
 * file.
 *
 * ESLint replaces a rule's options instead of merging them, so a config that
 * sets `no-restricted-syntax` drops these. Spread this list into your own
 * options to keep them.
 */
export const RESTRICTED_SYNTAX: ReadonlyArray<string> = ["TSEnumDeclaration[const=true]"];

/**
 * {@link RESTRICTED_SYNTAX} plus the selectors that apply only to TypeScript
 * files.
 */
export const RESTRICTED_SYNTAX_TS: ReadonlyArray<string> = [...RESTRICTED_SYNTAX, "[declare=true]"];
