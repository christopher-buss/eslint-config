import type { ESLint as ESLintClass } from "eslint";
import { registerHooks } from "node:module";
import path from "node:path";
import process from "node:process";
import { isDeepStrictEqual } from "node:util";

import type { isentinel as oxlintFactory } from "../src/oxlint/index.ts";

type OxlintOptions = NonNullable<Parameters<typeof oxlintFactory>[0]>;

type Rules = Record<string, unknown>;

interface Factories {
	eslint: (explain: Array<string>) => Promise<ESLintClass>;
	isFormatterFree: (rule: string) => boolean;
	oxlint: (explain: Array<string>) => ReturnType<typeof oxlintFactory>;
}

/**
 * Build configs in a process of its own and print what the process loaded.
 * Module loading is per process, so the parent cannot see it.
 *
 * Usage: `node test/explain-child.ts lint <file> <optionsJson>` lints one file
 * and prints the packages that were loaded.
 *
 * Usage: `node test/explain-child.ts formatter <file> <optionsJson>` runs in a
 * directory that has an `oxfmt.config.ts` that counts its loads. It prints the
 * load count of explain mode and of the full config, and the rules outside
 * the formatter prefixes whose entries differ between the two.
 */
const [command = "", file = "", optionsJson = "{}"] = process.argv.slice(2);

const PACKAGE_PATTERN = /node_modules\/(?!\.pnpm\/)((?:@[^/]+\/)?[^/]+)\/(?!.*node_modules\/)/;

const FILES = ["sample.spec.ts", "src/index.ts", "src/view.tsx", "package.json", "ci.yaml"];

const packages = new Set<string>();
registerHooks({
	load(url, context, nextLoad) {
		const name = PACKAGE_PATTERN.exec(url)?.[1];
		if (name !== undefined) {
			packages.add(name);
		}

		return nextLoad(url, context);
	},
});

const loadState: { oxfmtConfigLoads?: number } = globalThis as object;

function takeFormatterLoads(): number {
	const loads = loadState.oxfmtConfigLoads ?? 0;
	loadState.oxfmtConfigLoads = 0;
	return loads;
}

async function rulesByFile(eslint: ESLintClass): Promise<Record<string, Rules>> {
	const entries = await Promise.all(
		FILES.map(async (name) => {
			const config: unknown = await eslint.calculateConfigForFile(path.resolve(name));
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the resolved config of a file
			return [name, (config as undefined | { rules?: Rules })?.rules ?? {}] as const;
		}),
	);
	return Object.fromEntries(entries);
}

async function lint(): Promise<object> {
	// Imported after the hook is registered: a static import loads first.
	const { ESLint } = await import("eslint");
	const { isentinel } = await import("../src/index.ts");

	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the parent passes factory options
	const options = JSON.parse(optionsJson) as Parameters<typeof isentinel>[0];
	const eslint = new ESLint({
		overrideConfig: await isentinel({ ...options, gitignore: false }),
		overrideConfigFile: true,
	});
	const results = await eslint.lintFiles([file]);
	const rules = results.flatMap((result) => {
		return result.messages.map((message) => message.ruleId ?? message.message);
	});

	return { packages: [...packages].toSorted(), rules: [...new Set(rules)] };
}

function setExplain(on: boolean): void {
	if (on) {
		process.env["ESLINT_EXPLAIN"] = "1";
	} else {
		delete process.env["ESLINT_EXPLAIN"];
	}
}

async function loadFactories(): Promise<Factories> {
	const { ESLint } = await import("eslint");
	const { isentinel } = await import("../src/index.ts");
	const { isentinel: oxlintConfig } = await import("../src/oxlint/index.ts");
	const { FORMATTER_PREFIXES, rulePluginPrefix } = await import("../src/explain-mode.ts");

	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the parent passes options that both factories accept
	const options = JSON.parse(optionsJson) as OxlintOptions & Parameters<typeof isentinel>[0];

	// `typeAware: false` makes the full config the same pass as explain mode.
	return {
		eslint: async (explain) => {
			return new ESLint({
				overrideConfig: await isentinel({
					...options,
					explain,
					gitignore: false,
					typeAware: false,
				}),
				overrideConfigFile: true,
			});
		},
		isFormatterFree: (rule) => !FORMATTER_PREFIXES.includes(rulePluginPrefix(rule)),
		oxlint: async (explain) => {
			return oxlintConfig({
				...options,
				name: "test/explain-child",
				explain,
				gitignore: false,
			});
		},
	};
}

async function eslintDifferences({ eslint, isFormatterFree }: Factories): Promise<Array<string>> {
	setExplain(false);
	const full = await rulesByFile(await eslint([]));
	const names = new Set(Object.values(full).flatMap((rules) => Object.keys(rules)));
	const listed = [...names].filter(isFormatterFree);

	setExplain(true);
	const explain = await rulesByFile(await eslint(listed));
	return FILES.flatMap((name) => {
		return listed
			.filter((rule) => !isDeepStrictEqual(explain[name]?.[rule], full[name]?.[rule]))
			.map((rule) => `${name}: ${rule}`);
	});
}

async function oxlintDifferences({ isFormatterFree, oxlint }: Factories): Promise<Array<string>> {
	setExplain(false);
	const { overrides: full = [] } = await oxlint([]);
	const listed = full.flatMap((override) => Object.keys(override.rules ?? {}));

	setExplain(true);
	const { overrides: explain = [] } = await oxlint(listed.filter(isFormatterFree));
	return full.flatMap((override, index) => {
		const actual: Rules = explain[index]?.rules ?? {};
		return Object.entries(override.rules ?? {})
			.filter(
				([rule, entry]) => isFormatterFree(rule) && !isDeepStrictEqual(entry, actual[rule]),
			)
			.map(([rule]) => `oxlint ${index}: ${rule}`);
	});
}

async function formatter(): Promise<object> {
	const factories = await loadFactories();

	setExplain(true);
	takeFormatterLoads();
	await factories.eslint(["max-lines"]);
	const explainLoads = takeFormatterLoads();
	await factories.oxlint(["max-lines"]);
	const oxlintExplainLoads = takeFormatterLoads();
	await factories.eslint(["style/quotes"]);
	const formatterRuleLoads = takeFormatterLoads();

	const differences = [
		...(await eslintDifferences(factories)),
		...(await oxlintDifferences(factories)),
	];

	return {
		differences,
		explainLoads,
		formatterRuleLoads,
		fullLoads: takeFormatterLoads(),
		oxlintExplainLoads,
	};
}

async function main(): Promise<void> {
	const report = command === "formatter" ? await formatter() : await lint();
	process.stdout.write(JSON.stringify(report));
}

void main();
