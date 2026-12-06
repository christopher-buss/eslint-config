import { describe, it } from "vitest";

import { diffDependencies, renderIntent, resolveSpecifier } from "../scripts/dependency-intent.ts";

describe("dependency intent", () => {
	it("should resolve named and default catalog specifiers", ({ expect }) => {
		expect.assertions(3);

		const catalogs = { default: { foo: "1.0.0" }, prod: { foo: "2.0.0" } };

		expect(resolveSpecifier("foo", "catalog:", catalogs)).toBe("1.0.0");
		expect(resolveSpecifier("foo", "catalog:prod", catalogs)).toBe("2.0.0");
		expect(resolveSpecifier("foo", "^3.0.0", catalogs)).toBe("^3.0.0");
	});

	it("should fail on a catalog entry that does not exist", ({ expect }) => {
		expect.assertions(1);

		expect(() => resolveSpecifier("foo", "catalog:prod", { default: {} })).toThrow(
			'foo is not in the "prod" catalog',
		);
	});

	it("should report added, removed and changed dependencies per field", ({ expect }) => {
		expect.assertions(1);

		const before = {
			dependencies: { kept: "1.0.0", moved: "1.0.0", removed: "1.0.0" },
			peerDependencies: { eslint: "^9.0.0" },
		};
		const after = {
			dependencies: { added: "2.0.0", kept: "1.0.0", moved: "1.1.0" },
			peerDependencies: { eslint: "^10.0.0" },
		};

		expect(diffDependencies(before, after)).toStrictEqual([
			{ name: "added", after: "2.0.0", before: undefined, field: "dependencies" },
			{ name: "moved", after: "1.1.0", before: "1.0.0", field: "dependencies" },
			{ name: "removed", after: undefined, before: "1.0.0", field: "dependencies" },
			{ name: "eslint", after: "^10.0.0", before: "^9.0.0", field: "peerDependencies" },
		]);
	});

	it("should report nothing when no specifier changed", ({ expect }) => {
		expect.assertions(1);

		const dependencies = { dependencies: { foo: "1.0.0" } };

		expect(diffDependencies(dependencies, structuredClone(dependencies))).toStrictEqual([]);
	});

	it("should render a patch intent with one line per change", ({ expect }) => {
		expect.assertions(1);

		const intent = renderIntent(
			["@isentinel/eslint-config"],
			[
				{ name: "added", after: "2.0.0", before: undefined, field: "dependencies" },
				{ name: "moved", after: "1.1.0", before: "1.0.0", field: "dependencies" },
				{ name: "removed", after: undefined, before: "1.0.0", field: "dependencies" },
				{ name: "eslint", after: "^10.0.0", before: "^9.0.0", field: "peerDependencies" },
			],
		);

		expect(intent).toBe(
			[
				"---",
				'"@isentinel/eslint-config": patch',
				"---",
				"",
				"Update dependencies:",
				"",
				"- Add `added` at `2.0.0`",
				"- Update `moved` from `1.0.0` to `1.1.0`",
				"- Remove `removed`",
				"- Update peer dependency `eslint` from `^9.0.0` to `^10.0.0`",
				"",
			].join("\n"),
		);
	});
});
