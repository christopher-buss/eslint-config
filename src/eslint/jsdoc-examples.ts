import type { Linter } from "eslint";

import { GLOB_MARKDOWN, GLOB_SRC, JSDOC_EXAMPLE_CONTAINER } from "../globs.ts";
import { require } from "../utils.ts";
import type { TypedFlatConfigItem } from "./types.ts";

const SEPARATOR = /[/\\]/u;
const TYPESCRIPT_FENCE =
	/^[\t ]*```(?:ts|typescript)[\t ]*\r?\n((?:(?![\t ]*```[\t ]*\r?$)[^\r\n]*\r?\n)+)^[\t ]*```[\t ]*(?=\r?$)/gimu;

export function isJsdocExampleFile(filename: string): boolean {
	const container = filename.split(SEPARATOR).at(-2);
	return container?.endsWith(`_${JSDOC_EXAMPLE_CONTAINER}`) === true;
}

/**
 * Give extracted examples the same virtual file shape as Markdown fences.
 *
 * @param componentExtensions - Extensions already handled by other processors.
 * @returns The source file processor config.
 */
export function jsdocExamples(componentExtensions: ReadonlyArray<string>): TypedFlatConfigItem {
	return {
		name: "isentinel/jsdoc/examples",
		files: [GLOB_SRC],
		ignores: [
			`${GLOB_MARKDOWN}/**`,
			...componentExtensions.map((extension) => `**/*.${extension}/**`),
		],
		processor: exampleProcessor(),
	};
}

function loadProcessor(): Linter.Processor {
	const { getJsdocProcessorPlugin } =
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- ESLint's processor API is synchronous.
		require("eslint-plugin-jsdoc") as typeof import("eslint-plugin-jsdoc");
	const parser =
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Load the parser only for a source file with an example.
		require("@typescript-eslint/parser") as typeof import("@typescript-eslint/parser");
	const plugin = getJsdocProcessorPlugin({
		// @ts-expect-error Upstream types omit the supported false option.
		allowedLanguagesToProcess: false,
		exampleCodeRegex: TYPESCRIPT_FENCE,
		fixExamples: true,
		matchingFileName: `${JSDOC_EXAMPLE_CONTAINER}/example.ts`,
		parser: {
			parseForESLint(text: string, options: Parameters<typeof parser.parseForESLint>[1]) {
				try {
					return { ast: parser.parseForESLint(text, options).ast };
				} catch (err) {
					if (options?.ecmaFeatures !== undefined) {
						throw err;
					}

					// The initial scan omits the filename and JSX options.
					return {
						ast: parser.parseForESLint(text, {
							...options,
							ecmaFeatures: { jsx: true },
						}).ast,
					};
				}
			},
		},
	});
	const processor = plugin.processors?.["examples"];
	if (processor === undefined) {
		throw new TypeError("eslint-plugin-jsdoc did not register its examples processor.");
	}

	return processor;
}

function exampleProcessor(): Linter.Processor {
	let processor: Linter.Processor | undefined;
	const processed = new Set<string>();
	return {
		meta: { name: "isentinel/jsdoc/examples" },
		postprocess(messages, filename) {
			if (processed.delete(filename) && processor?.postprocess !== undefined) {
				return processor.postprocess(messages, filename);
			}

			return messages.flat();
		},
		preprocess(text, filename) {
			if (!text.includes("@example")) {
				return [text];
			}

			processor ??= loadProcessor();
			processed.add(filename);
			return processor.preprocess?.(text, filename) ?? [text];
		},
		supportsAutofix: true,
	};
}
