/**
 * Standalone oxfmt config. A consumer that runs oxfmt as its own tool (the
 * `formatter: "standalone"` mode) re-exports this from `oxfmt.config.ts`, so
 * the preset stays the one place that defines the default format options.
 *
 * Keep this module light: the ESLint and oxlint factories load the consumer's
 * `oxfmt.config.ts`, which imports this module, so it must not import either
 * factory.
 */

import type { OxfmtConfig, OxfmtOverrideConfig } from "oxfmt";

import { resolveFormattedLanguages, unformattedFilePatterns } from "../formatted-files.ts";
import type { FormattedFilesOptions } from "../formatted-files.ts";
import { GLOB_EXCLUDE, GLOB_JSON5, GLOB_MARKDOWN, GLOB_TOML, GLOB_YAML } from "../globs.ts";
import { resolveIgnores } from "../ignore-patterns.ts";
import type { IgnoresOption } from "../ignore-patterns.ts";
import { editorConfigOverrides, resolvePrettierSettings } from "../prettier-config.ts";
import {
	anchorOverrideGlobs,
	buildOxfmtOptions,
	JSON5_OXFMT_OPTIONS,
	markdownOxfmtOptions,
	migratePrettierOverrides,
	TOML_OXFMT_OPTIONS,
	YAML_OXFMT_OPTIONS,
} from "../rules/oxfmt.ts";

export type { IgnoresOption } from "../ignore-patterns.ts";
export type { OxfmtConfig } from "oxfmt";

/**
 * Options for {@link isentinelOxfmt}: an oxfmt config, plus the preset's own.
 *
 * The mapped type removes `ignorePatterns` from `OxfmtConfig`. `Omit` would
 * drop every known key, as `OxfmtConfig` has an index signature.
 */
export type IsentinelOxfmtOptions = FormattedFilesOptions & {
	/** Directory to resolve `.prettierrc` and `.editorconfig` from. */
	cwd?: string;
	/**
	 * Patterns to append to the preset's ignore patterns, or a function
	 * that gets the preset's patterns and returns the final list.
	 */
	ignorePatterns?: IgnoresOption;
} & { [K in keyof OxfmtConfig as K extends "ignorePatterns" ? never : K]: OxfmtConfig[K] };

/**
 * Build the preset's oxfmt config.
 *
 * Root format options start from the same defaults the ESLint and oxlint
 * factories use (preset defaults < `.editorconfig` < `.prettierrc`), and every
 * key in `config` replaces its base value. `ignorePatterns` and `overrides`
 * are the exception: the user's entries are appended to the preset's, so a
 * user override wins over the preset's Markdown, YAML and JSON5 overrides. An
 * `ignorePatterns` function instead gets the preset's patterns and returns the
 * final list, so it can remove a preset pattern.
 * The `.prettierrc` overrides come last, as in ESLint mode. Slash-less
 * override globs are anchored to the config directory (`*.json` becomes
 * `./*.json`), so they match the files the ESLint rule matches.
 *
 * Oxfmt formats the files ESLint mode formats, and no others: TOML, `.mdx` and
 * the like stay as they are.
 *
 * @param config - Options that replace the preset's, plus extra ignore
 *   patterns and overrides.
 * @param config.componentExts - Component extensions to format, as the
 *   factories' `componentExts`.
 * @param config.cwd - Directory to resolve `.prettierrc` and `.editorconfig`
 *   from (default `process.cwd()`).
 * @param config.formatters - Languages to format besides JS and TS, as the
 *   factories' `formatters`.
 * @param config.ignorePatterns - Appended to the preset's ignore patterns, or
 *   a function that maps the preset's patterns to the final list.
 * @param config.overrides - Appended to the preset's overrides.
 * @returns The oxfmt config.
 */
export function isentinelOxfmt({
	componentExts,
	cwd,
	formatters,
	ignorePatterns,
	overrides = [],
	...rest
}: IsentinelOxfmtOptions = {}): OxfmtConfig {
	const prettierSettings: Record<string, unknown> = resolvePrettierSettings({}, cwd);
	const base = buildOxfmtOptions({ prettierOptions: prettierSettings });
	const prettierOverrides: Array<OxfmtOverrideConfig> = migratePrettierOverrides(
		prettierSettings["overrides"],
	);
	const languages = resolveFormattedLanguages(formatters);
	const sectionOverrides = editorConfigOverrides({ cwd, root: rest });

	const presetIgnores = [
		...unformattedFilePatterns({ componentExts, formatters }),
		...GLOB_EXCLUDE,
	];

	return {
		...base,
		...rest,
		ignorePatterns: resolveIgnores(presetIgnores, ignorePatterns),
		overrides: [
			...(languages.markdown
				? [
						{
							files: [GLOB_MARKDOWN],
							options: markdownOxfmtOptions(prettierSettings["jsdocPrintWidth"]),
						},
					]
				: []),
			...(languages.toml ? [{ files: [GLOB_TOML], options: { ...TOML_OXFMT_OPTIONS } }] : []),
			...(languages.yaml ? [{ files: [GLOB_YAML], options: { ...YAML_OXFMT_OPTIONS } }] : []),
			...(languages.json
				? [{ files: [GLOB_JSON5], options: { ...JSON5_OXFMT_OPTIONS } }]
				: []),
			...anchorOverrideGlobs([...sectionOverrides, ...overrides, ...prettierOverrides]),
		],
	};
}
