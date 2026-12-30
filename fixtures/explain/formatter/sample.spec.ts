import { beforeEach, describe, expect, it } from "vitest";

let counter = 1;

describe("sample", () => {
	beforeEach(() => {
		counter = 0;
	});

	it("should count", () => {
		expect(counter).toBe(0);
	});
});
