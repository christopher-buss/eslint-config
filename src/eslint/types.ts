import type { ParserOptions } from "@typescript-eslint/parser";

import type { FlatGitignoreOptions } from "eslint-config-flat-gitignore";
import type { SetRequired } from "type-fest";

import type { IgnoresOption } from "../ignore-patterns.ts";
import type { RuleOptions } from "../typegen.d.ts";
import type {
	JsdocOptions,
	OptionsComponentExtensions,
	OptionsFiles,
	OptionsFormatters,
	OptionsOverrides,
	OptionsPackageJson,
	OptionsPnpm,
	OptionsProjectType,
	OptionsTestFramework,
	OptionsTypeScriptErasableOnly,
	StylisticConfig,
	TypedFlatConfigItem,
} from "../types.ts";
import type { ExtractRuleOptions } from "../utils.ts";

export interface OptionsFilesTypeAware extends OptionsFiles {
	/**
	 * Override the `filesTypeAware` option to provide custom globs for type
	 * aware files.
	 */
	filesTypeAware?: Array<Array<string> | string>;

	/**
	 * Globs of files to exclude from type-aware linting, added before the
	 * config's defaults.
	 */
	ignoresTypeAware?: Array<string>;
}

// Re-export all shared types so ESLint consumers can import from one place
export type { IgnoresOption } from "../ignore-patterns.ts";
export type * from "../types.ts";

/**
 * A TypedFlatConfigItem that requires a name property. All configs should have
 * a name for better debugging and tooling support.
 */
export type NamedFlatConfigItem = SetRequired<TypedFlatConfigItem, "name">;

export type NamingSelector = ExtractRuleOptions<
	NonNullable<RuleOptions["flawless/naming-convention"]>
>[number];

export interface OptionsOverridesTypeAware extends OptionsOverrides {
	overridesTypeAware?: NonNullable<TypedFlatConfigItem["rules"]>;
}

export interface NamingConfig extends OptionsOverridesTypeAware {
	/**
	 * Words that keep their own casing inside a name when checking
	 * `strictCamelCase` / `StrictPascalCase`, so an identifier may mirror the
	 * type it holds - `targetCFrame` rather than `targetCframe`. The rest of
	 * the name is still checked.
	 *
	 * `true` uses `ROBLOX_ALLOWED_WORDS`, the list generated from
	 * `@rbxts/types`. An array uses exactly those words; spread
	 * `ROBLOX_ALLOWED_WORDS` into it to extend rather than replace.
	 *
	 * Applies to every selector, including those passed via `selectors`. A
	 * selector opts out with its own `allowedWords: []`.
	 *
	 * @default false
	 */
	allowedWords?: Array<string> | boolean;

	/**
	 * Globs of files to exclude from type-aware naming rules. Replaces
	 * `typescript.ignoresTypeAware` for this config.
	 */
	ignoresTypeAware?: Array<string>;

	/**
	 * Whether the project targets Roblox. Enables `@rbxts/react`
	 * type-reference matchers in the TSX config so React components and
	 * contexts may use PascalCase without inline disables.
	 *
	 * @default true
	 */
	roblox?: boolean;

	/**
	 * Extra `flawless/naming-convention` selector entries, prepended before the
	 * built-in defaults in both the TS and TSX configs.
	 *
	 * The rule applies the first matching entry after specificity sorting, so
	 * an entry with the same specificity as a default overrides it, while new
	 * selectors are simply added. A less specific entry cannot override a more
	 * specific default.
	 */
	selectors?: Array<NamingSelector>;

	/**
	 * TSX-only selector entries, prepended before `selectors` in the TSX
	 * config only.
	 */
	selectorsTsx?: Array<NamingSelector>;
}

export interface ProjectStructureConfig extends OptionsOverrides {
	/**
	 * The files each linted source file has to sit next to, as
	 * `enforceExistence` templates. Takes the plugin's name placeholders
	 * (`{nodeName}`, `{NodeName}`, `{node-name}`, `{node_name}`,
	 * `{NODE_NAME}`) plus `{ext}` for the extension of the file that matched.
	 * A file already matching a template is exempt from it.
	 *
	 * @default ["{node-name}.spec.{ext}"]
	 */
	enforceExistence?: Array<string> | string;

	/**
	 * Files exempt from the check.
	 *
	 * @default [...GLOB_TESTS, GLOB_DTS, ...GLOB_BUILD_CONFIGS]
	 */
	ignores?: Array<string>;

	/**
	 * The folder the enforced paths resolve against, and where the plugin
	 * writes `projectStructure.cache.json` when it reports.
	 *
	 * @default process.cwd()
	 */
	projectRoot?: string;

	/**
	 * Restricts the check to one subtree of `projectRoot`, as a relative path.
	 *
	 * @default undefined - the whole of `projectRoot`
	 */
	structureRoot?: string;
}

export interface OptionsTypeScriptParserOptions {
	/**
	 * Glob patterns for files that should be type aware.
	 *
	 * @default ["**\/*.{ts,tsx}"]
	 */
	filesTypeAware?: Array<Array<string> | string>;

	/**
	 * Glob patterns for files that should not be type aware. Set on
	 * `typescript`, they apply to every type-aware config (typescript, roblox,
	 * flawless, naming, react); a config's own `ignoresTypeAware` takes
	 * precedence.
	 *
	 * The globs are added before each config's defaults (`**\/*.md\/**`, and
	 * `**\/*.d.{,c,m}ts` for flawless and naming), so a negation such as
	 * `!**\/src/**` cannot re-include a file the defaults exclude.
	 */
	ignoresTypeAware?: Array<string>;

	/**
	 * Globs of files to allow running with the default project compiler options
	 * despite not being matched by the project service.
	 *
	 * Outside roblox the default leaves out `*.ts`, because the
	 * `@isentinel/tsconfig` `include` covers root-level `.ts` files. Set this
	 * when your tsconfig does not include them.
	 *
	 * @default ["*.js", ".*.js", ".*.ts"] (roblox: ["*.js", "*.ts", ".*.js", ".*.ts"])
	 */
	outOfProjectFiles?: Array<string>;

	/** Additional parser options for all TypeScript files. */
	parserOptions?: Partial<ParserOptions>;

	/** Additional parser options for non-type-aware files. */
	parserOptionsNonTypeAware?: Partial<ParserOptions>;

	/** Additional parser options for type-aware files. */
	parserOptionsTypeAware?: Partial<ParserOptions>;
}

export interface OptionsTypeScriptWithTypes {
	/**
	 * Provide a path to the TypeScript configuration file to use a different
	 * default to 'tsconfig.json'.
	 *
	 * @see https://typescript-eslint.io/linting/typed-linting/
	 */
	tsconfigPath?: string;
	/**
	 * Enable Type-Aware linting.
	 *
	 * @default true
	 * @see https://typescript-eslint.io/linting/typed-linting/
	 */
	typeAware?: boolean | undefined;
}

export interface OptionsTypeScriptTypeAwareRoot {
	/**
	 * Lint root files (the resolved `root` globs, by convention config files)
	 * with type information. With `false`, the ESLint factory skips type-aware
	 * configs (typescript, roblox, flawless, naming, react) for those files and
	 * avoids building their TypeScript programs.
	 * This can save time in monorepos where each project's root config files
	 * form their own program.
	 *
	 * When oxlint runs with type-aware linting enabled, the oxlint factory
	 * disables tsgolint rules from the preset and top-level `rules` for those
	 * files. User configs with `files` can turn rules back on.
	 *
	 * Files that `root` excludes (`GLOB_ROOT_EXCLUDE` and `!` patterns) stay
	 * type aware.
	 *
	 * @default true
	 */
	typeAwareRoot?: boolean | undefined;
}

export type OptionsTypescript = (
	| (OptionsOverridesTypeAware & OptionsTypeScriptErasableOnly & OptionsTypeScriptParserOptions)
	| (OptionsOverridesTypeAware & OptionsTypeScriptErasableOnly & OptionsTypeScriptWithTypes)
) &
	OptionsTypeScriptTypeAwareRoot;

export interface PerfectionistConfig {
	/**
	 * Names of injected constructor parameters to put first, in this order, in
	 * classes decorated with `@Service`, `@Controller`, `@Component` or
	 * `@Provider`. The other parameters follow in natural order.
	 *
	 * @example ["logger"]
	 */
	constructorParameterGroups?: Array<string>;
	customClassGroups?: Array<string>;
	/**
	 * Custom configuration for perfectionist/sort-objects rule. Merges with
	 * default config.
	 */
	sortObjects?: Partial<
		ExtractRuleOptions<NonNullable<RuleOptions["perfectionist/sort-objects"]>>[0]
	>;
	/**
	 * Custom configuration for perfectionist/sort-objects rule in JSX. Merges
	 * with default config.
	 *
	 * Defaults to the same as `sortObjects` if not provided.
	 */
	sortObjectsJsx?: Partial<
		ExtractRuleOptions<NonNullable<RuleOptions["perfectionist/sort-objects"]>>[0]
	>;
}

/**
 * The analyzer settings `@eslint-react` reads from `settings["react-x"]`,
 * declared here rather than imported from `@eslint-react/shared`.
 *
 * Upstream derives its own type from a Zod schema, so importing it would put
 * `zod` in the published declarations — and `@eslint-react/shared` itself,
 * which is a build-time dependency consumers never install. The shape is seven
 * optional primitives, so restating it costs nothing.
 * `test/react-settings.spec.ts` fails if the two ever drift apart.
 */
export interface ReactSettings {
	/**
	 * A pattern matching custom hooks to treat as effect hooks, alongside
	 * `useEffect` and friends.
	 */
	additionalEffectHooks?: string | undefined;
	/**
	 * A pattern matching custom hooks to treat as ref hooks, alongside
	 * `useRef`.
	 */
	additionalRefHooks?: string | undefined;
	/**
	 * A pattern matching custom hooks to treat as state hooks, alongside
	 * `useState` and friends.
	 */
	additionalStateHooks?: string | undefined;
	/** How the React Compiler decides which components to compile. */
	compilationMode?: "all" | "annotation" | "infer" | "syntax" | undefined;
	/**
	 * The module React is imported from.
	 *
	 * @default "react"
	 */
	importSource?: string | undefined;
	/**
	 * The prop a polymorphic component uses to override its element.
	 *
	 * @default "as"
	 */
	polymorphicPropName?: string | undefined;
	/**
	 * The React version to assume, rather than detecting it.
	 *
	 * @default "detect"
	 */
	version?: string | undefined;
}

export type ReactConfig = OptionsOverridesTypeAware &
	ReactSettings & {
		/**
		 * Globs of files to exclude from type-aware React rules. Replaces
		 * `typescript.ignoresTypeAware` for this config.
		 */
		ignoresTypeAware?: Array<string>;

		/**
		 * Whether to enable the React Compiler rules.
		 *
		 * These are currently already tuned for roblox-ts projects, but could
		 * be considered unnecessary due to not having the compiler available.
		 *
		 * @default true
		 */
		reactCompiler?: boolean;
		/**
		 * Whether to enable Testing Library rules for testing-library-lua.
		 *
		 * Requires installing `eslint-plugin-testing-library`.
		 *
		 * @default false
		 */
		testing?: boolean;
	} & {
		filenameCase?: "kebabCase" | "pascalCase";
	};

export interface OptionsUnicorn {
	/**
	 * Additional entries merged into the built-in `unicorn/name-replacements`
	 * list.
	 *
	 * Entries are shallow-merged over the defaults, so you can add new
	 * replacements or disable a built-in one (set it to `false`) without
	 * replacing the whole list.
	 *
	 * @example
	 *
	 * ```ts
	 * import isentinel from "@isentinel/eslint-config";
	 *
	 * export default isentinel({
	 * 	unicorn: {
	 * 		nameReplacements: {
	 * 			// Remove: stop flagging `dist`.
	 * 			dist: false,
	 * 			// Add: flag `props` and suggest `properties`.
	 * 			props: { properties: true },
	 * 		},
	 * 	},
	 * });
	 * ```
	 */
	nameReplacements?: NonNullable<
		ExtractRuleOptions<NonNullable<RuleOptions["unicorn/name-replacements"]>>[0]
	>["replacements"];
}

export interface SpellCheckConfig {
	/**
	 * Whether or not to run the spell checker in the editor.
	 *
	 * Some users have performance issues with the spell checker in the editor,
	 * so this option allows you to disable it. It will still run in CI and in
	 * git hooks / pre-commit checks.
	 *
	 * @default true
	 */
	inEditor?: boolean;
	/** Defaults to `en-US`. */
	language?: string;
}

export interface OptionsE18e extends OptionsOverrides {
	/**
	 * Include modernization rules.
	 *
	 * @see https://github.com/e18e/eslint-plugin#modernization
	 * @default true
	 */
	modernization?: boolean;
	/**
	 * Include module replacements rules. These are linted against
	 * `package.json`.
	 *
	 * @see https://github.com/e18e/eslint-plugin#module-replacements
	 * @default options.isInEditor
	 */
	moduleReplacements?: boolean;
	/**
	 * The Node major version to target when deciding which rules the runtime
	 * supports. Defaults to the running Node version, which makes the resulting
	 * config host-dependent; pass an explicit value where that matters, such as
	 * from a code generator whose output is committed.
	 *
	 * @default the running Node major version
	 */
	nodeMajor?: number | undefined;
	/**
	 * Include performance improvements rules.
	 *
	 * @see https://github.com/e18e/eslint-plugin#performance-improvements
	 * @default true
	 */
	performanceImprovements?: boolean;
}

export interface OptionsConfig extends OptionsComponentExtensions, OptionsProjectType {
	/**
	 * Enable the anti-slop rules: `eslint-plugin-flawless` rules that catch
	 * patterns AI-written code tends to produce (object-typed parameters,
	 * `unknown` returns, unsafe dictionary types, `Reflect` access, ...).
	 *
	 * @default false
	 */
	antiSlop?: boolean;

	/**
	 * Automatically rename plugins in the config.
	 *
	 * @default true
	 */
	autoRenamePlugins?: boolean;

	/**
	 * Override the severity level of all rules. Rules that are `"off"` will not
	 * be affected.
	 *
	 * This applies to all configs, including user-defined ones.
	 *
	 * @default "error" outside the editor; unchanged in the editor.
	 */
	defaultSeverity?: "error" | "warn";

	/**
	 * Options for [@e18e/eslint-plugin](https://github.com/e18e/eslint-plugin).
	 *
	 * @default true when not in a roblox project.
	 */
	e18e?: boolean | OptionsE18e;

	/**
	 * Enable ESLint plugin development rules.
	 *
	 * @default false
	 * @requires eslint-plugin-eslint-plugin
	 */
	eslintPlugin?: boolean | OptionsOverrides;

	/**
	 * The rules that explain mode runs, named as this config names them
	 * (`ts/*`, not `@typescript-eslint/*`).
	 *
	 * Explain mode is for a tool that lints one file for a few rules, for
	 * example to show guidance when one of them fires. It is on when the
	 * `ESLINT_EXPLAIN` environment variable is `1` or `true`; without the
	 * variable this option has no effect.
	 *
	 * In explain mode only the listed rules run, each with the options and
	 * files it has in the full config, in the linter that has it in the full
	 * config. No ESLint rule that needs type information runs, and only the
	 * plugins of the listed rules are loaded.
	 *
	 * @default undefined - explain mode runs no rule
	 */
	explain?: Array<string>;

	/**
	 * Where formatting runs.
	 *
	 * - `"eslint"`: oxfmt runs inside the linter as the `oxfmt/oxfmt` rule.
	 * - `"standalone"`: oxfmt runs as its own tool (`oxfmt`, with an
	 *   `oxfmt.config.ts` built by `isentinelOxfmt` from
	 *   `@isentinel/eslint-config/oxfmt`). The linter keeps the
	 *   formatter-conflict disables and still reads the oxfmt config so
	 *   width-aware rules agree with it, but enables `oxfmt/oxfmt` nowhere.
	 *   Lua formatting (Stylua) stays in ESLint, as oxfmt does not format Lua.
	 *
	 * @default "eslint"
	 */
	formatter?: "eslint" | "standalone";

	/**
	 * Use external formatters to format files.
	 *
	 * When set to `true`, it will enable all formatters.
	 *
	 * @default true
	 */
	formatters?: boolean | OptionsFormatters;

	/**
	 * Enable gitignore support.
	 *
	 * Passing an object to configure the options.
	 *
	 * @default true
	 * @see https://github.com/antfu/eslint-config-flat-gitignore
	 */
	gitignore?: boolean | FlatGitignoreOptions;

	/**
	 * Extend the global ignores.
	 *
	 * Passing an array to extends the ignores.
	 *
	 * Passing a function to modify the default ignores, or provide custom
	 * ignores.
	 *
	 * @default [ ] - no additional ignores
	 */
	ignores?: IgnoresOption;

	/**
	 * Control to disable some rules in editors.
	 *
	 * @default auto-detect based on the process.env
	 */
	isInEditor?: boolean;

	/** Core rules. Can't be disabled. */
	javascript?: OptionsOverrides;

	/**
	 * Enable JSDoc support.
	 *
	 * @default true
	 */
	jsdoc?: boolean | JsdocOptions;

	/**
	 * Enable JSONC support.
	 *
	 * @default true
	 */
	jsonc?: boolean | OptionsOverrides;

	/**
	 * Enable JSX related rules.
	 *
	 * Currently only stylistic rules are included.
	 *
	 * @default true
	 */
	jsx?: boolean;

	/**
	 * Rules that stay in ESLint in hybrid mode, although oxlint covers them.
	 *
	 * The ESLint factory keeps each rule and lets your own configs name it (see
	 * `oxlintDeadRules`), and the oxlint factory turns it off. Pass the same
	 * list to both factories, or the rule runs twice or not at all.
	 *
	 * Use this when a rule needs something only ESLint has, such as a newer
	 * version of the plugin.
	 */
	keepInEslint?: Array<keyof RuleOptions>;

	/**
	 * Enable linting for **code snippets** in Markdown.
	 *
	 * For formatting Markdown content, enable also `formatters.markdown`.
	 *
	 * @default true
	 */
	markdown?: boolean | OptionsOverrides;

	/**
	 * Require all config items to have a `name` property for better debugging
	 * and tooling support.
	 *
	 * @remarks
	 * This will default to `true` in a future major version and this option
	 * will be removed.
	 * @default false
	 */
	namedConfigs?: boolean;

	/**
	 * Enable the opinionated `flawless/naming-convention` rules.
	 *
	 * @default false
	 */
	naming?: boolean | NamingConfig;

	/**
	 * Run ESLint alongside oxlint (hybrid mode).
	 *
	 * When enabled, ESLint drops every rule that oxlint covers (see the oxlint
	 * rule mapping) and only runs the rules that stay in ESLint. Use together
	 * with the `@isentinel/eslint-config/oxlint` factory and run `oxlint &&
	 * eslint` (type-aware rules are executed by tsrs or oxlint-tsgolint; the
	 * oxlint factory enables `typeAware` in the generated config by default).
	 *
	 * Requires installing the optional peer dependency `oxlint` and a
	 * type-aware backend, `tsrs` or `oxlint-tsgolint`.
	 *
	 * `"native"` narrows the hand-off to the rules oxlint implements in Rust
	 * (native rules plus the tsgolint type-aware ones): rules that would run in
	 * oxlint as jsPlugins — and formatting — stay in ESLint. Pair it with
	 * `jsPlugins: false` in the oxlint factory, or both engines run them.
	 *
	 * @default false
	 */
	oxlint?: "native" | boolean;

	/**
	 * How to report user config entries for rules that oxlint owns in hybrid
	 * mode (they have no effect in ESLint). `"error"` fails config load.
	 *
	 * @default options.isInEditor ? "warn" : "error"
	 */
	oxlintDeadRules?: "error" | "off" | "warn";

	/** Supply custom options for eslint-plugin-package-json. */
	packageJson?: OptionsPackageJson;

	/** Supply custom options for eslint-plugin-perfectionist. */
	perfectionist?: PerfectionistConfig;

	/**
	 * Enable pnpm (workspace/catalogs) support.
	 *
	 * Currently it's disabled by default, as it's still experimental. In the
	 * future it will be smartly enabled based on the project usage.
	 *
	 * @default false
	 * @experimental
	 * @see https://github.com/antfu/pnpm-workspace-utils
	 */
	pnpm?: boolean | OptionsPnpm;

	/**
	 * Require every source file to have a co-located test file, via
	 * [eslint-plugin-project-structure](https://github.com/Igorkowalski94/eslint-plugin-project-structure).
	 *
	 * @default false
	 * @requires eslint-plugin-project-structure
	 */
	projectStructure?: boolean | ProjectStructureConfig;

	/**
	 * Enable react rules.
	 *
	 * Requires installing:
	 *
	 * - `eslint-plugin-react-x`.
	 * - `eslint-plugin-react-jsx`.
	 *
	 * If `stylistic` is enabled, also requires:
	 *
	 * - `eslint-plugin-react-naming-convention`.
	 *
	 * If `testing` is enabled, also requires:
	 *
	 * - `eslint-plugin-testing-library`.
	 *
	 * @default false
	 */
	react?: boolean | ReactConfig;

	/**
	 * Enable Roblox linting rules.
	 *
	 * Pass an object with `files` to scope the roblox (Luau runtime) rules to
	 * specific globs. Every TS/JS file outside that scope — the "complement" —
	 * is then treated as standard-TS/Node land and receives node rules, e18e
	 * and the non-roblox JS/unicorn rules instead (for example a `scripts/`
	 * folder).
	 *
	 * `false` treats the whole project as the complement; `true` (or an object
	 * without `files`) applies the roblox ruleset everywhere and adds no
	 * complement configs.
	 *
	 * @default true
	 */
	roblox?: boolean | (OptionsFilesTypeAware & OptionsOverridesTypeAware);

	/**
	 * Customize root-level glob patterns.
	 *
	 * These patterns are merged with the default `GLOB_ROOT`. A "!" pattern
	 * equal to a default pattern removes it; any other "!" pattern excludes the
	 * files it matches, such as `!lint.ts` or `!scripts/**`. Like the other
	 * root globs, it resolves relative to the config file.
	 *
	 * Files directly inside a `src`, `test` or `tests` folder of a project
	 * under `packages`, `apps` or `libs` never count as root files
	 * (`GLOB_ROOT_EXCLUDE`). Other source folders, such as `lib`, still match
	 * the three-level defaults for grouped projects; remove those with "!" if
	 * they hold source files.
	 *
	 * @example
	 *
	 * ```ts
	 * import isentinel from "@isentinel/eslint-config";
	 *
	 * export default isentinel({
	 * 	// Adds `places/**` and stops matching files at the repository root.
	 * 	root: ["places/**", "!*"],
	 * });
	 * ```
	 *
	 * @default undefined
	 */
	root?: Array<string>;

	/**
	 * Enable CSpell support.
	 *
	 * @default true
	 */
	spellCheck?: boolean | SpellCheckConfig;

	/**
	 * Enable stylistic rules.
	 *
	 * @default true
	 */
	stylistic?: boolean | StylisticConfig;

	/**
	 * Enable test support.
	 *
	 * Requires installing:
	 *
	 * - 'eslint-plugin-jest' for Jest.
	 * - '@vitest/eslint-plugin' for Vitest.
	 *
	 * @default false
	 */
	test?: boolean | (OptionsOverrides & OptionsTestFramework);

	/**
	 * Enable TOML support.
	 *
	 * @default true
	 */
	toml?: boolean | OptionsOverrides;

	/**
	 * Split the config by type-aware linting so a large project can lint in two
	 * ESLint passes.
	 *
	 * - `false` — drop every rule that requires type information and the
	 *   type-aware parser setup, so no TypeScript program is built.
	 * - `"only"` — keep only the type-aware rules (plus the parser setup they
	 *   need) and drop the non-JS/TS-language configs (JSON, YAML, TOML,
	 *   Markdown, pnpm, spell checking, formatting) entirely.
	 *
	 * Both passes benefit from `--cache` (use a distinct `--cache-location`
	 * per pass) and an explicit numeric `--concurrency`: type-aware linting
	 * parallelizes well, but each worker builds its own TypeScript program, so
	 * prefer a fixed worker count over `auto` and mind memory.
	 *
	 * For every file, the effective rules of the two passes together equal the
	 * full config exactly. Both modes disable unused-disable-directive
	 * reporting; only the full config reports those. Custom type-aware rules
	 * must either declare `meta.docs.requiresTypeChecking` or be enabled in a
	 * config whose name contains `type-aware` (for example via
	 * `overridesTypeAware`) to be sorted into the `"only"` pass.
	 *
	 * When left `undefined`, the factory reads the `ESLINT_TYPE_AWARE`
	 * environment variable so a wrapper CLI can drive the split: `off` behaves
	 * as `false`, `only` behaves as `"only"`, and any other value has no effect
	 * (`false` is a legacy alias for `off`). An explicitly passed option always
	 * takes precedence over the environment variable.
	 *
	 * @default undefined - single full config
	 */
	typeAware?: "only" | boolean;

	/**
	 * Additional rules to classify as type-aware for the `typeAware` split.
	 *
	 * Use this for custom or third-party rules that need type information but
	 * neither declare `meta.docs.requiresTypeChecking` nor are enabled in a
	 * config whose name contains `type-aware`.
	 */
	typeAwareRules?: Array<string>;

	/**
	 * Enable TypeScript support.
	 *
	 * Passing an object to enable TypeScript Language Server support.
	 *
	 * @default auto-detect based on the dependencies
	 */
	typescript?: OptionsTypescript;

	/** Supply custom options for eslint-plugin-unicorn. */
	unicorn?: OptionsUnicorn;

	/**
	 * Enable YAML support.
	 *
	 * @default true
	 */
	yaml?: boolean | OptionsOverrides;
}

/**
 * Options type that requires `name` on the options config and all user configs.
 *
 * @remarks
 * This will become the default in a future major version.
 * @see {@link OptionsConfig.namedConfigs}
 */
// `ignores` is omitted from `TypedFlatConfigItem` (a plain `Array<string>`) so
// the intersection keeps `OptionsConfig`'s richer union instead of collapsing
// it.
export type NamedOptionsConfig = Omit<TypedFlatConfigItem, "ignores"> &
	OptionsConfig & {
		name: string;
		namedConfigs: true;
	};
