// Splits like the preset: the fast pass (`off`) runs `prefer-const` and the
// Markdown rule, the type-aware pass (`only`) runs `no-var`, the full config
// runs all of them. Like the preset, the split passes report no unused
// directives of their own.
import markdown from "@eslint/markdown";

const mode = process.env.ESLINT_TYPE_AWARE;
const rules = {};
if (mode !== "only") {
	rules["prefer-const"] = "warn";
}

if (mode !== "off") {
	rules["no-var"] = "warn";
}

const configs = [
	{ linterOptions: { reportUnusedDisableDirectives: "warn" } },
	{ files: ["**/*.ts"], rules },
];

if (mode !== "only") {
	configs.push({
		files: ["**/*.md"],
		language: "markdown/commonmark",
		plugins: { markdown },
		rules: { "markdown/no-multiple-h1": "warn" },
	});
}

if (mode !== undefined) {
	configs.push({ linterOptions: { reportUnusedDisableDirectives: "off" } });
}

export default configs;
