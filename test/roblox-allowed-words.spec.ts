import { describe, it } from "vitest";

import { deriveRobloxAllowedWords } from "../scripts/roblox-allowed-words-shared.ts";
import { ROBLOX_ALLOWED_WORDS } from "../src/generated/roblox-allowed-words.ts";

describe("roblox allowed-words snapshot", () => {
	it("should match the installed @rbxts/types", async ({ expect }) => {
		expect.assertions(1);

		// The naming config reads the snapshot instead of parsing ~4MB of
		// `.d.ts` on every load, so a `@rbxts/types` bump that adds a name with
		// two capitals in a row must be followed by `pnpm gen` or no identifier
		// can spell that name under the strict formats.
		expect(ROBLOX_ALLOWED_WORDS).toStrictEqual(await deriveRobloxAllowedWords());
	});

	it("should keep the names that already hold two capitals", ({ expect }) => {
		expect.assertions(1);

		expect(ROBLOX_ALLOWED_WORDS).toStrictEqual(
			expect.arrayContaining([
				"CFrame",
				"RBXScriptConnection",
				"RBXScriptSignal",
				"UDim",
				"UIListLayout",
			]),
		);
	});

	it("should keep the names that end in a capital", ({ expect }) => {
		expect.assertions(1);

		// Fine alone, but they collide with the next word's capital once
		// something follows: `Motor6D` is legal, `motor6DWeld` is not.
		expect(ROBLOX_ALLOWED_WORDS).toStrictEqual(
			expect.arrayContaining(["Motor6D", "Path2D", "Path3D", "RotateP", "RotateV"]),
		);
	});

	it("should keep property names, not just type names", ({ expect }) => {
		expect.assertions(1);

		// No type is called `ZIndex` or `TextureID`; they are properties, and a
		// variable is as likely to be named after one as after a type.
		expect(ROBLOX_ALLOWED_WORDS).toStrictEqual(
			expect.arrayContaining(["TextureID", "UVOffset", "ZIndex"]),
		);
	});

	it("should drop method names", ({ expect }) => {
		expect.assertions(1);

		// A call is written at the call site, where the API spelling is already
		// required and no naming rule applies, so `Color3.ToHSV` is no reason to
		// let a variable be called `toHSV`. The three forms below are method
		// shorthand, generic method shorthand and a function-typed property.
		expect(ROBLOX_ALLOWED_WORDS).toStrictEqual(
			expect.not.arrayContaining(["ToHSV", "IsA", "fromRGB", "toHSV"]),
		);
	});

	it("should drop one-character words", ({ expect }) => {
		expect.assertions(1);

		// `Vector3.X` and friends qualify under the trailing-capital arm, but
		// folding a word only lowercases its tail and a single capital has
		// none, so listing them could never change an outcome.
		expect(ROBLOX_ALLOWED_WORDS.filter((word) => word.length < 2)).toStrictEqual([]);
	});

	it("should drop names a shorter word already resolves", ({ expect }) => {
		expect.assertions(1);

		// `CFrame` matches at a hump boundary inside the first three, `Path2D`
		// inside the fourth and `ZIndex` inside the last, so listing them
		// separately would only add work at lint time.
		expect(ROBLOX_ALLOWED_WORDS).toStrictEqual(
			expect.not.arrayContaining([
				"CFrameConstructor",
				"CFrameValue",
				"UserCFrame",
				"Path2DControlPoint",
				"ZIndexBehavior",
			]),
		);
	});
});
