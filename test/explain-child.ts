import { registerHooks } from "node:module";
import process from "node:process";

/**
 * Lint one file in a process of its own and print the packages that the
 * process loaded. Module loading is per process, so the parent cannot see it.
 *
 * Usage: `node test/explain-child.ts <file> <optionsJson>`.
 */
const [file = "", optionsJson = "{}"] = process.argv.slice(2);

const PACKAGE_PATTERN = /node_modules\/(?!\.pnpm\/)((?:@[^/]+\/)?[^/]+)\/(?!.*node_modules\/)/;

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

async function main(): Promise<void> {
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

	process.stdout.write(
		JSON.stringify({ packages: [...packages].toSorted(), rules: [...new Set(rules)] }),
	);
}

void main();
