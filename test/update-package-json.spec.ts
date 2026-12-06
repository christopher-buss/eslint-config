import { describe, it, vi } from "vitest";

import type { ConfirmOverwrite } from "../src/cli/stages/update-package-json.ts";
import { LINT_SCRIPTS, mergeScripts } from "../src/cli/stages/update-package-json.ts";

describe("mergeScripts", () => {
	it("should add both lint scripts when absent", async ({ expect }) => {
		expect.assertions(3);

		const scripts: Record<string, string> = {};

		const result = await mergeScripts(scripts, { skipPrompt: false });

		expect(scripts).toStrictEqual(LINT_SCRIPTS);
		expect(result.added).toStrictEqual(["lint", "lint:fix"]);
		expect(result.overwritten).toStrictEqual([]);
	});

	it("should add only the missing script alongside unrelated scripts", async ({ expect }) => {
		expect.assertions(2);

		const scripts: Record<string, string> = { build: "tsc" };

		const result = await mergeScripts(scripts, { skipPrompt: false });

		expect(scripts).toStrictEqual({
			"build": "tsc",
			"lint": "isentinel-lint",
			"lint:fix": "isentinel-lint --fix",
		});
		expect(result.added).toStrictEqual(["lint", "lint:fix"]);
	});

	it("should leave identical existing scripts untouched without prompting", async ({
		expect,
	}) => {
		expect.assertions(4);

		const scripts: Record<string, string> = { ...LINT_SCRIPTS };
		const confirmOverwrite = vi.fn<ConfirmOverwrite>();

		const result = await mergeScripts(scripts, {
			confirmOverwrite,
			skipPrompt: false,
		});

		expect(scripts).toStrictEqual(LINT_SCRIPTS);
		expect(result.added).toStrictEqual([]);
		expect(result.overwritten).toStrictEqual([]);
		expect(confirmOverwrite).not.toHaveBeenCalled();
	});

	it("should preserve differing scripts in skip-prompt mode and never prompt", async ({
		expect,
	}) => {
		expect.assertions(4);

		const scripts: Record<string, string> = {
			"lint": "eslint",
			"lint:fix": "eslint --fix",
		};
		const confirmOverwrite = vi.fn<ConfirmOverwrite>();

		const result = await mergeScripts(scripts, {
			confirmOverwrite,
			skipPrompt: true,
		});

		expect(scripts).toStrictEqual({ "lint": "eslint", "lint:fix": "eslint --fix" });
		expect(result.added).toStrictEqual([]);
		expect(result.overwritten).toStrictEqual([]);
		expect(confirmOverwrite).not.toHaveBeenCalled();
	});

	it("should add missing scripts but preserve differing ones in skip-prompt mode", async ({
		expect,
	}) => {
		expect.assertions(3);

		const scripts: Record<string, string> = { lint: "eslint" };

		const result = await mergeScripts(scripts, { skipPrompt: true });

		expect(scripts).toStrictEqual({ "lint": "eslint", "lint:fix": "isentinel-lint --fix" });
		expect(result.added).toStrictEqual(["lint:fix"]);
		expect(result.overwritten).toStrictEqual([]);
	});

	it("should overwrite a differing script when the user confirms", async ({ expect }) => {
		expect.assertions(3);

		const scripts: Record<string, string> = { "lint": "eslint", "lint:fix": "eslint --fix" };
		const confirmOverwrite = vi.fn<ConfirmOverwrite>().mockResolvedValue(true);

		const result = await mergeScripts(scripts, {
			confirmOverwrite,
			skipPrompt: false,
		});

		expect(scripts).toStrictEqual(LINT_SCRIPTS);
		expect(result.overwritten).toStrictEqual(["lint", "lint:fix"]);
		expect(confirmOverwrite).toHaveBeenCalledTimes(2);
	});

	it("should keep a differing script when the user declines", async ({ expect }) => {
		expect.assertions(4);

		const scripts: Record<string, string> = { lint: "eslint" };
		const confirmOverwrite = vi.fn<ConfirmOverwrite>().mockResolvedValue(false);

		const result = await mergeScripts(scripts, {
			confirmOverwrite,
			skipPrompt: false,
		});

		expect(scripts).toStrictEqual({ "lint": "eslint", "lint:fix": "isentinel-lint --fix" });
		expect(result.overwritten).toStrictEqual([]);
		expect(result.added).toStrictEqual(["lint:fix"]);
		expect(confirmOverwrite).toHaveBeenCalledOnce();
	});
});
