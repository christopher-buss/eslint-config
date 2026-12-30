import { beforeEach, describe, expect, it } from "vitest";

// eslint-disable-next-line sonar/no-duplicate-string -- A directive for a rule that explain mode does not list.
const label = "label";

let counter: null | number = null;

describe("sample", () => {
	beforeEach(() => {
		counter = 0;
	});

	it("should count", () => {
		var total = counter ?? 0;
		expect(total).toBe(0);
		expect(label).toBe("label");
	});
});
