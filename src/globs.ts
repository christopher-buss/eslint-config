// cspell:words cjsx lintable
export const GLOB_ROOT = [
	"*",
	"packages/*/*",
	"apps/*/*",
	"libs/*/*",
	"packages/*/*/*",
	"apps/*/*/*",
	"libs/*/*/*",
];

export const GLOB_ROOT_EXCLUDE = ["{packages,apps,libs}/*/{src,test,tests}/*"];

export const GLOB_ROOT_SRC = [
	"packages/*/*.{,c,m}[jt]s{,x}",
	"apps/*/*.{,c,m}[jt]s{,x}",
	"libs/*/*.{,c,m}[jt]s{,x}",
	"packages/*/*/*.{,c,m}[jt]s{,x}",
	"apps/*/*/*.{,c,m}[jt]s{,x}",
	"libs/*/*/*.{,c,m}[jt]s{,x}",
];

export const GLOB_SRC_EXT = "{,c,m}[jt]s{,x}";
export const GLOB_SRC = "**/*.{,c,m}[jt]s{,x}";

/**
 * The real TS/JS-family file extensions {@link GLOB_SRC_EXT} encodes (the glob
 * additionally matches non-existent combinations such as `cjsx`). Kept next to
 * the glob so the two are maintained together; consumed by the lint CLI to size
 * its type-aware pass.
 */
export const GLOB_SRC_EXTENSIONS = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"] as const;

/**
 * Every file extension the preset lints by default: the TS/JS family
 * ({@link GLOB_SRC_EXTENSIONS} / {@link GLOB_SRC}) plus the other languages the
 * config enables — JSONC ({@link GLOB_ALL_JSON}), YAML ({@link GLOB_YAML}),
 * TOML ({@link GLOB_TOML}), Markdown ({@link GLOB_MARKDOWN}) and Lua
 * ({@link GLOB_LUA}). Each group is bound to its glob so the list stays in step
 * with the patterns.
 */
export const GLOB_LINTABLE_EXTENSIONS = [
	...GLOB_SRC_EXTENSIONS,
	"json",
	"jsonc",
	"json5",
	"yaml",
	"yml",
	"toml",
	"md",
	"lua",
] as const;

export const GLOB_LUA = "**/*.lua{,u}";

export const GLOB_JS = "**/*.{,c,m}js";
export const GLOB_JSX = "**/*.{,c,m}jsx";

export const GLOB_TS = "**/*.{,c,m}ts";
export const GLOB_TSX = "**/*.{,c,m}tsx";
export const GLOB_DTS = "**/*.d.{,c,m}ts";

export const GLOB_BIN = ["**/bin/**/*", `**/bin.${GLOB_SRC_EXT}`];

export const GLOB_STYLE = "**/*.{c,le,sc}ss";
export const GLOB_CSS = "**/*.css";
export const GLOB_POSTCSS = "**/*.{p,post}css";
export const GLOB_LESS = "**/*.less";
export const GLOB_SCSS = "**/*.scss";

export const GLOB_JSON = "**/*.json";
export const GLOB_JSON5 = "**/*.json5";
export const GLOB_JSONC = "**/*.jsonc";
export const GLOB_ALL_JSON = "**/*.json{,5,c}";

export const GLOB_TSCONFIG = "**/tsconfig*.json";

export const GLOB_PACKAGE_JSON = "**/package.json";
/**
 * Matches only the manifest at the config's `basePath`, rather than every
 * manifest in the tree. Pair it with a `basePath` to target the workspace root.
 */
export const GLOB_PACKAGE_JSON_ROOT = "package.json";

export const GLOB_MARKDOWN = "**/*.md";
export const GLOB_MARKDOWN_IN_MARKDOWN = "**/*.md/*.md";
export const GLOB_MARKDOWN_CODE: string = `${GLOB_MARKDOWN}/${GLOB_SRC}`;
export const GLOB_MARKDOWN_BLOCKS: string = `${GLOB_MARKDOWN}/**/*.{${GLOB_SRC_EXT},json,json5,jsonc,y{,a}ml,{c,le,sc}ss,htm{,l},toml,{g,graph}ql}`;

export const JSDOC_EXAMPLE_CONTAINER = "isentinel-jsdoc-example.md";
export const GLOB_JSDOC_EXAMPLE = `**/*_${JSDOC_EXAMPLE_CONTAINER}/example.ts`;

export const GLOB_YAML = "**/*.y{,a}ml";
export const GLOB_TOML = "**/*.toml";
export const GLOB_MISE = [
	"**/mise.toml",
	"**/mise.*.toml",
	"**/.mise.toml",
	"**/.mise.*.toml",
	"**/mise/config.toml",
	"**/.mise/config.toml",
	"**/.config/mise.toml",
	"**/.config/mise/config.toml",
	"**/.config/mise/config.*.toml",
	"**/.config/mise/conf.d/*.toml",
];
export const GLOB_HTML = "**/*.htm{,l}";
export const GLOB_XML = "**/*.xml";
export const GLOB_GRAPHQL = "**/*.{g,graph}ql";

/**
 * Type tests (`expectTypeOf` / `assertType`), run by Vitest's `typecheck`
 * mode. They are test files, but assert nothing at runtime.
 */
export const GLOB_TYPE_TESTS = `**/*.{test,spec}-d.${GLOB_SRC_EXT}`;

export const GLOB_TESTS = [
	`**/__tests__/**/*.${GLOB_SRC_EXT}`,
	`**/*.spec.${GLOB_SRC_EXT}`,
	`**/*.test.${GLOB_SRC_EXT}`,
	GLOB_TYPE_TESTS,
	`**/*.bench.${GLOB_SRC_EXT}`,
	`**/*.benchmark.${GLOB_SRC_EXT}`,
];

/** Setup files and helpers that tests share, next to or above the tests. */
export const GLOB_TEST_FOLDER = `**/test/**/*.${GLOB_SRC_EXT}`;

export const GLOB_BUILD_CONFIGS = [
	"**/.husky/**/*",
	`**/config/${GLOB_SRC}`,
	`**/*config.${GLOB_SRC_EXT}`,
	`**/*config.*.${GLOB_SRC_EXT}`,
];

export const GLOB_ALL_SRC = [
	GLOB_SRC,
	GLOB_STYLE,
	GLOB_JSON,
	GLOB_JSON5,
	GLOB_MARKDOWN,
	GLOB_YAML,
	GLOB_HTML,
];

export const GLOB_EXCLUDE = [
	"**/.pnpm-store",
	"**/bun.lockb",
	"**/dist",
	"**/node_modules",
	"**/package-lock.json",
	"**/pnpm-lock.yaml",
	"**/yarn.lock",
	"**/skills-lock.json",

	"**/.cache",
	"**/.changeset",
	"**/.agents",
	"**/.claude/**/*",
	"!**/.claude/settings.json",
	"**/.gemini",
	"**/.kilocode",
	"**/.opencode",
	"**/.history",
	"**/.idea",
	"**/.next",
	"**/.nuxt",
	"**/.output",
	"**/.svelte-kit",
	"**/.temp",
	"**/.tmp",
	"**/.vercel",
	"**/.vite-inspect",
	"**/.vitepress/cache",
	"**/.worktree",
	"**/.yarn",
	"**/coverage",
	"**/out",
	"**/output",
	"**/temp",
	"**/tmp",
	"**/vite.config.*.timestamp-*",
	"**/eslint-suppressions.json",

	"**/*.min.*",
	"**/CHANGELOG*.md",
	"**/LICENSE*",
	"**/__snapshots__",
	"**/auto-import{,s}.d.ts",
	"**/components.d.ts",

	"**/roblox.yml",

	"**/.scratch/**",
	"**/scratch/**",
];
