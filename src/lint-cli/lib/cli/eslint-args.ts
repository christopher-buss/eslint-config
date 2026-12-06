import { isRecord } from "../../../guards.ts";
import { CliError } from "./types.ts";

/** The fix types ESLint's `fixTypes` option accepts. */
export type FixType = "directive" | "layout" | "problem" | "suggestion";

/**
 * The ESLint arguments `--eslint-args` (or `--eslint -- <args>`) may carry, as
 * structured settings. Some become ESLint options on every ESLint child; the
 * others belong to the report the runner prints for the whole run.
 */
export interface EslintArgs {
	/** `--cache-strategy`: overrides the strategy the runner picks. */
	cacheStrategy: "content" | "metadata" | undefined;
	/** `--fix-type`: the fix types the fix child applies; empty means all. */
	fixTypes: Array<FixType>;
	/** `--flag`: ESLint feature flags. */
	flags: Array<string>;
	/** `-f`, `--format`: the report's formatter name or path. */
	format: string | undefined;
	/** `false` for `--no-inline-config`. */
	inlineConfig: boolean;
	/** `--max-warnings`: the most warnings the run allows; `-1` is no limit. */
	maxWarnings: number;
	/** `-o`, `--output-file`: where the report goes instead of stdout. */
	outputFile: string | undefined;
	/** `--quiet`: drop warnings from the report and its counts. */
	quiet: boolean;
	/** `--rule`: rule settings merged over the config, in order. */
	rules: Record<string, unknown>;
}

/** The settings when no ESLint argument is given. */
export const NO_ESLINT_ARGS: Readonly<EslintArgs> = Object.freeze({
	cacheStrategy: undefined,
	fixTypes: [],
	flags: [],
	format: undefined,
	inlineConfig: true,
	maxWarnings: -1,
	outputFile: undefined,
	quiet: false,
	rules: {},
});

const FIX_TYPES = new Set<string>(["directive", "layout", "problem", "suggestion"]);

const CACHE_STRATEGY = "--cache-strategy";
const FIX_TYPE = "--fix-type";
const FLAG = "--flag";
const FORMAT = "--format";
const MAX_WARNINGS = "--max-warnings";
const NO_INLINE_CONFIG = "--no-inline-config";
const OUTPUT_FILE = "--output-file";
const RULE = "--rule";

const SUPPORTED = [
	"--max-warnings <n>",
	"--quiet",
	"-f/--format <name|path>",
	"-o/--output-file <path>",
	"--rule <json>",
	"--flag <name>",
	"--fix-type <types>",
	"--cache-strategy <metadata|content>",
	NO_INLINE_CONFIG,
].join(", ");

/** The value options, by every name they accept. */
const VALUE_OPTIONS = new Map<string, string>([
	["-f", FORMAT],
	["-o", OUTPUT_FILE],
	[CACHE_STRATEGY, CACHE_STRATEGY],
	[FIX_TYPE, FIX_TYPE],
	[FLAG, FLAG],
	[FORMAT, FORMAT],
	[MAX_WARNINGS, MAX_WARNINGS],
	[OUTPUT_FILE, OUTPUT_FILE],
	[RULE, RULE],
]);

/** The long options that also take the `--name=value` form. */
const INLINE_VALUE = /^(--[a-z-]+)=(.*)$/s;

/** A signed integer, the one dash-led operand a separate token may be. */
const SIGNED_NUMBER = /^-\d+$/;

/**
 * Parse the ESLint arguments into structured settings. Only the supported set
 * is accepted: the runner talks to ESLint through its Node API, so an argument
 * it does not map cannot be forwarded.
 *
 * @param tokens - The split ESLint arguments.
 * @param fix - Whether the run fixes (`--fix`); `--fix-type` needs it.
 * @returns The structured settings.
 * @throws {CliError} When an argument is unsupported or its value is invalid.
 */
export function parseEslintArgs(tokens: ReadonlyArray<string>, fix: boolean): EslintArgs {
	const parsed: EslintArgs = { ...NO_ESLINT_ARGS, fixTypes: [], flags: [], rules: {} };

	for (let index = 0; index < tokens.length; index += 1) {
		const token = tokens[index];
		if (token === undefined) {
			continue;
		}

		if (token === "--quiet") {
			parsed.quiet = true;
			continue;
		}

		if (token === NO_INLINE_CONFIG) {
			parsed.inlineConfig = false;
			continue;
		}

		const inline = INLINE_VALUE.exec(token);
		const name = inline?.[1] ?? token;
		if (name === "--concurrency") {
			throw new CliError(
				"Cannot pass --concurrency to ESLint; use isentinel-lint --concurrency <n|off> instead.",
			);
		}

		const option = VALUE_OPTIONS.get(name);
		if (option === undefined) {
			throw unsupported(token);
		}

		let value = inline?.[2];
		if (value === undefined) {
			value = tokens[index + 1];
			if (value === undefined || !isOperand(option, value)) {
				throw new CliError(`ESLint argument ${option} needs a value.`);
			}

			index += 1;
		}

		applyValue(parsed, option, value);
	}

	if (!fix && parsed.fixTypes.length > 0) {
		throw new CliError("ESLint argument --fix-type needs --fix.");
	}

	return parsed;
}

/**
 * Render structured settings back as ESLint CLI flags, for `--print`.
 * `--cache-strategy` is left out: the caller places it, since it also renders
 * the strategy the runner picks on its own.
 *
 * @param args - The structured settings.
 * @returns The equivalent ESLint CLI flags.
 */
export function renderEslintArgs(args: Readonly<EslintArgs>): Array<string> {
	const rendered: Array<string> = [];
	if (Object.keys(args.rules).length > 0) {
		rendered.push(RULE, JSON.stringify(args.rules));
	}

	for (const flag of args.flags) {
		rendered.push(FLAG, flag);
	}

	if (args.fixTypes.length > 0) {
		rendered.push(FIX_TYPE, args.fixTypes.join(","));
	}

	if (!args.inlineConfig) {
		rendered.push(NO_INLINE_CONFIG);
	}

	if (args.maxWarnings >= 0) {
		rendered.push(MAX_WARNINGS, String(args.maxWarnings));
	}

	if (args.quiet) {
		rendered.push("--quiet");
	}

	if (args.format !== undefined) {
		rendered.push(FORMAT, args.format);
	}

	if (args.outputFile !== undefined) {
		rendered.push(OUTPUT_FILE, args.outputFile);
	}

	return rendered;
}

/**
 * Whether a separate token can be an option's operand. A dash-led token is the
 * next option, so the operand is missing; only `--max-warnings` takes a signed
 * number. A dash-led path still works as `--name=-path` or `./-path`.
 *
 * @param option - The option that takes the operand.
 * @param token - The token after it.
 * @returns Whether the token is the operand.
 */
function isOperand(option: string, token: string): boolean {
	return !token.startsWith("-") || (option === MAX_WARNINGS && SIGNED_NUMBER.test(token));
}

function isFixType(value: string): value is FixType {
	return FIX_TYPES.has(value);
}

function parseMaxWarnings(value: string): number {
	const trimmed = value.trim();
	const parsed = Number(trimmed);
	if (trimmed.length === 0 || !Number.isInteger(parsed) || parsed < -1) {
		throw new CliError(
			`Invalid ESLint argument --max-warnings "${value}"; expected an integer of 0 or more, or -1 for no limit.`,
		);
	}

	return parsed;
}

function parseRules(value: string): Record<string, unknown> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		parsed = undefined;
	}

	if (!isRecord(parsed)) {
		throw new CliError(
			`Invalid ESLint argument --rule "${value}"; expected a JSON object, such as '{"no-console":"error"}'.`,
		);
	}

	return parsed;
}

function applyValue(parsed: EslintArgs, option: string, value: string): void {
	switch (option) {
		case CACHE_STRATEGY: {
			if (value !== "content" && value !== "metadata") {
				throw new CliError(
					`Invalid ESLint argument --cache-strategy "${value}"; expected metadata or content.`,
				);
			}

			parsed.cacheStrategy = value;
			break;
		}
		case FIX_TYPE: {
			for (const entry of value.split(",")) {
				const type = entry.trim();
				if (!isFixType(type)) {
					throw new CliError(
						`Invalid ESLint argument --fix-type "${type}"; expected directive, problem, suggestion or layout.`,
					);
				}

				parsed.fixTypes.push(type);
			}

			break;
		}
		case FLAG: {
			parsed.flags.push(value);
			break;
		}
		case FORMAT: {
			parsed.format = value;
			break;
		}
		case MAX_WARNINGS: {
			parsed.maxWarnings = parseMaxWarnings(value);
			break;
		}
		case OUTPUT_FILE: {
			parsed.outputFile = value;
			break;
		}
		default: {
			Object.assign(parsed.rules, parseRules(value));
		}
	}
}

function unsupported(token: string): CliError {
	return new CliError(
		`Unsupported ESLint argument "${token}". isentinel-lint runs ESLint through its ` +
			`Node API and accepts only: ${SUPPORTED}.`,
	);
}
