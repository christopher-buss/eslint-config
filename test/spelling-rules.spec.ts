import { describe, it } from "vitest";

import { spellingRules } from "../src/rules/spelling.ts";

function severity(options: Parameters<typeof spellingRules>[0]): unknown {
	const entry = spellingRules(options)["@cspell/spellchecker"];
	return Array.isArray(entry) ? entry[0] : entry;
}

describe("spellingRules", () => {
	it("should turn the checker off only in the editor when inEditor is false", ({ expect }) => {
		expect.assertions(2);

		expect(severity({ inEditor: false, isInEditor: true })).toBe("off");
		expect(severity({ inEditor: false, isInEditor: false })).toBe("warn");
	});

	it("should keep the checker on everywhere by default", ({ expect }) => {
		expect.assertions(2);

		expect(severity({ isInEditor: true })).toBe("warn");
		expect(severity({ isInEditor: false })).toBe("warn");
	});
});
