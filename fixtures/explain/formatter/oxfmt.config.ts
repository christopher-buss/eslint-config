const state: { oxfmtConfigLoads?: number } = globalThis;
state.oxfmtConfigLoads = (state.oxfmtConfigLoads ?? 0) + 1;

export default {
	bracketSpacing: false,
	printWidth: 37,
	singleQuote: true,
	tabWidth: 3,
	useTabs: false,
};
