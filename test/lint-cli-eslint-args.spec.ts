import { describe, it } from "vitest";

import { NO_ESLINT_ARGS, renderEslintArgs } from "../src/lint-cli/lib/cli/eslint-args.ts";
import { parseArguments } from "../src/lint-cli/lib/cli/options.ts";
import { CliError } from "../src/lint-cli/lib/cli/types.ts";

function parse(argv: Array<string>): ReturnType<typeof parseArguments>["eslintArgs"] {
	return parseArguments(argv, {}).eslintArgs;
}

function eslintArgs(value: string, extra: Array<string> = []): ReturnType<typeof parse> {
	return parse(["--eslint-args", value, ...extra]);
}

describe("--eslint-args", () => {
	it("should default to no ESLint arguments", ({ expect }) => {
		expect.assertions(1);

		expect(parse([])).toStrictEqual(NO_ESLINT_ARGS);
	});

	it.for([
		["--max-warnings 0", { maxWarnings: 0 }],
		["--max-warnings=7", { maxWarnings: 7 }],
		["--max-warnings -1", { maxWarnings: -1 }],
		["--quiet", { quiet: true }],
		["--format json", { format: "json" }],
		["--format=./formatter.js", { format: "./formatter.js" }],
		["-f json", { format: "json" }],
		["--output-file out/report.txt", { outputFile: "out/report.txt" }],
		["--output-file=report.txt", { outputFile: "report.txt" }],
		["-o report.txt", { outputFile: "report.txt" }],
		["--flag unstable_a", { flags: ["unstable_a"] }],
		["--flag=unstable_a --flag unstable_b", { flags: ["unstable_a", "unstable_b"] }],
		["--cache-strategy content", { cacheStrategy: "content" }],
		["--cache-strategy=metadata", { cacheStrategy: "metadata" }],
		["--no-inline-config", { inlineConfig: false }],
	] as const)("should parse %s", ([value, expected], { expect }) => {
		expect.assertions(1);

		expect(eslintArgs(value)).toStrictEqual({ ...NO_ESLINT_ARGS, ...expected });
	});

	it("should merge repeated --rule objects in order", ({ expect }) => {
		expect.assertions(1);

		const first = JSON.stringify({ "eqeqeq": "warn", "no-console": "error" });
		const second = JSON.stringify({ eqeqeq: "off" });
		const parsed = eslintArgs(`--rule '${first}' --rule='${second}'`);

		expect(parsed.rules).toStrictEqual({ "eqeqeq": "off", "no-console": "error" });
	});

	it("should collect repeated comma-separated --fix-type lists under --fix", ({ expect }) => {
		expect.assertions(1);

		const parsed = eslintArgs("--fix-type problem,layout --fix-type=suggestion", ["--fix"]);

		expect(parsed.fixTypes).toStrictEqual(["problem", "layout", "suggestion"]);
	});

	it("should take -- passthrough through the same parser", ({ expect }) => {
		expect.assertions(1);

		expect(parse(["--eslint", "--", "--max-warnings", "0", "--quiet"])).toStrictEqual({
			...NO_ESLINT_ARGS,
			maxWarnings: 0,
			quiet: true,
		});
	});

	it("should refuse --fix-type without --fix", ({ expect }) => {
		expect.assertions(1);

		expect(() => eslintArgs("--fix-type problem")).toThrow(/--fix-type needs --fix/);
	});

	it("should point a --concurrency at the runner's own flag", ({ expect }) => {
		expect.assertions(2);

		expect(() => eslintArgs("--concurrency 4")).toThrow(/isentinel-lint --concurrency/);
		expect(() => eslintArgs("--concurrency=4")).toThrow(/isentinel-lint --concurrency/);
	});

	it.for([
		["--stdin", "--stdin"],
		["--stdin-filename=a.ts", "--stdin-filename=a.ts"],
		["--fix", "--fix"],
		["--cache", "--cache"],
		["--config other.js", "--config"],
		["src", "src"],
		["-f=json", "-f=json"],
		["constructor {}", "constructor"],
		["__proto__ {}", "__proto__"],
		["--toString=x", "--toString=x"],
	] as const)(
		"should refuse %s, naming it and the supported set",
		([value, argument], { expect }) => {
			expect.assertions(2);

			expect(() => eslintArgs(value)).toThrow(CliError);
			expect(() => eslintArgs(value)).toThrow(
				new RegExp(`"${argument}".*--max-warnings.*--no-inline-config`, "s"),
			);
		},
	);

	it.for([
		["--max-warnings", /--max-warnings needs a value/],
		["--max-warnings -2", /--max-warnings/],
		["--max-warnings 1.5", /--max-warnings/],
		["--cache-strategy mtime", /--cache-strategy/],
		["--fix-type nope", /--fix-type/],
		["--rule no-console:error", /--rule.*JSON object/],
		["--rule []", /--rule.*JSON object/],
		["--output-file --quiet", /--output-file needs a value/],
		["-o --quiet", /--output-file needs a value/],
		["--format -o report.txt", /--format needs a value/],
		["--max-warnings --quiet", /--max-warnings needs a value/],
	] as const)("should refuse the invalid value in %s", ([value, message], { expect }) => {
		expect.assertions(1);

		expect(() => eslintArgs(value, ["--fix"])).toThrow(message);
	});

	it.for([
		["--output-file=--quiet", { outputFile: "--quiet" }],
		["--output-file ./--quiet", { outputFile: "./--quiet" }],
		["--max-warnings -1 --quiet", { maxWarnings: -1, quiet: true }],
	] as const)("should accept the dash-led value in %s", ([value, expected], { expect }) => {
		expect.assertions(1);

		expect(eslintArgs(value)).toStrictEqual({ ...NO_ESLINT_ARGS, ...expected });
	});
});

describe(renderEslintArgs, () => {
	it("should render nothing for no ESLint arguments", ({ expect }) => {
		expect.assertions(1);

		expect(renderEslintArgs(NO_ESLINT_ARGS)).toStrictEqual([]);
	});

	it("should render every typed argument back as an ESLint CLI flag", ({ expect }) => {
		expect.assertions(1);

		expect(
			renderEslintArgs({
				cacheStrategy: "metadata",
				fixTypes: ["problem", "layout"],
				flags: ["unstable_a"],
				format: "json",
				inlineConfig: false,
				maxWarnings: 0,
				outputFile: "report.json",
				quiet: true,
				rules: { eqeqeq: "off" },
			}),
		).toStrictEqual([
			"--rule",
			'{"eqeqeq":"off"}',
			"--flag",
			"unstable_a",
			"--fix-type",
			"problem,layout",
			"--no-inline-config",
			"--max-warnings",
			"0",
			"--quiet",
			"--format",
			"json",
			"--output-file",
			"report.json",
		]);
	});
});
