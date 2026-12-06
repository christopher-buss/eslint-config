import process from "node:process";
import { describe, it } from "vitest";

import { isAgentAutofixDisabled, isInAgentSession, isInEditorEnvironment } from "../src/utils.ts";

/**
 * Run `run` with `process.stdout.isTTY` forced, which the kiro probe consults
 * to tell an interactive terminal apart from the agent.
 *
 * @template T - The callback's return type.
 * @param isTty - The value to report while running.
 * @param run - The callback to run.
 * @returns The callback's result.
 */
function withTty<T>(isTty: boolean, run: () => T): T {
	const original = process.stdout.isTTY;
	process.stdout.isTTY = isTty;

	try {
		return run();
	} finally {
		process.stdout.isTTY = original;
	}
}

describe("isInAgentSession", () => {
	it("should return false for a bare environment", ({ expect }) => {
		expect.assertions(1);

		expect(isInAgentSession({})).toBe(false);
	});

	it("should honour the AI_AGENT override", ({ expect }) => {
		expect.assertions(2);

		expect(isInAgentSession({ AI_AGENT: "junie" })).toBe(true);
		expect(isInAgentSession({ AI_AGENT: "" })).toBe(false);
	});

	it("should detect the plain marker variables", ({ expect }) => {
		expect.assertions(1);

		const markers = [
			"CLAUDECODE",
			"CLAUDE_CODE",
			"CLAUDE_CODE_ENTRYPOINT",
			"REPL_ID",
			"GEMINI_CLI",
			"CODEX_SANDBOX",
			"CODEX_THREAD_ID",
			"OPENCODE",
			"AUGMENT_AGENT",
			"GOOSE_PROVIDER",
			"JUNIE_DATA",
			"JUNIE_SHIM_PATH",
			"CURSOR_AGENT",
		];

		expect(markers.map((name) => isInAgentSession({ [name]: "1" }))).toStrictEqual(
			markers.map(() => true),
		);
	});

	it("should match pi through PATH and devin through EDITOR", ({ expect }) => {
		expect.assertions(5);

		expect(isInAgentSession({ PATH: "/usr/bin:/home/u/.pi/agent/bin" })).toBe(true);
		expect(isInAgentSession({ PATH: String.raw`C:\Users\u\.pi\agent\bin` })).toBe(true);
		expect(isInAgentSession({ PATH: "/usr/bin" })).toBe(false);
		expect(isInAgentSession({ EDITOR: "devin" })).toBe(true);
		expect(isInAgentSession({ EDITOR: "vim" })).toBe(false);
	});

	it("should match kiro only when stdout is not a TTY", ({ expect }) => {
		expect.assertions(2);

		expect(withTty(false, () => isInAgentSession({ TERM_PROGRAM: "kiro" }))).toBe(true);
		expect(withTty(true, () => isInAgentSession({ TERM_PROGRAM: "kiro" }))).toBe(false);
	});
});

const VSCODE = { VSCODE_CWD: "/repo", VSCODE_PID: "1" };

describe("isInAgentSession under git", () => {
	it("should detect an agent inside a git hook too", ({ expect }) => {
		expect.assertions(1);

		expect(isInAgentSession({ CLAUDECODE: "1", GIT_INDEX_FILE: ".git/index" })).toBe(true);
	});
});

describe("isInEditorEnvironment", () => {
	it("should detect an editor terminal that is not under git", ({ expect }) => {
		expect.assertions(2);

		expect(isInEditorEnvironment(VSCODE)).toBe(true);
		expect(isInEditorEnvironment({})).toBe(false);
	});

	it("should be never the editor under a git hook or hook runner", ({ expect }) => {
		expect.assertions(5);

		// What git exported to a pre-commit hook on Windows (git 2.x).
		expect(
			isInEditorEnvironment({
				...VSCODE,
				GIT_EXEC_PATH: "C:/Program Files/Git/git-core",
				GIT_INDEX_FILE: ".git/index",
			}),
		).toBe(false);
		expect(isInEditorEnvironment({ ...VSCODE, GIT_EXEC_PATH: "/usr/lib/git-core" })).toBe(
			false,
		);
		expect(isInEditorEnvironment({ ...VSCODE, GIT_PARAMS: "x" })).toBe(false);
		expect(isInEditorEnvironment({ ...VSCODE, VSCODE_GIT_COMMAND: "commit" })).toBe(false);
		expect(isInEditorEnvironment({ ...VSCODE, npm_lifecycle_script: "lint-staged" })).toBe(
			false,
		);
	});

	it("should let ESLINT_IN_EDITOR win over the hook check", ({ expect }) => {
		expect.assertions(1);

		expect(isInEditorEnvironment({ ESLINT_IN_EDITOR: "1", GIT_INDEX_FILE: "x" })).toBe(true);
	});
});

describe("isAgentAutofixDisabled", () => {
	it("should be off unless asked for", ({ expect }) => {
		expect.assertions(4);

		expect(isAgentAutofixDisabled({})).toBe(false);
		expect(isAgentAutofixDisabled({ CLAUDECODE: "1" })).toBe(false);
		expect(isAgentAutofixDisabled({ ESLINT_AGENT_NO_AUTOFIX: "0" })).toBe(false);
		expect(isAgentAutofixDisabled({ ESLINT_AGENT_NO_AUTOFIX: "" })).toBe(false);
	});

	it("should take effect without an agent session, for hooks", ({ expect }) => {
		expect.assertions(2);

		expect(isAgentAutofixDisabled({ ESLINT_AGENT_NO_AUTOFIX: "1" })).toBe(true);
		expect(isAgentAutofixDisabled({ ESLINT_AGENT_NO_AUTOFIX: "true" })).toBe(true);
	});
});
