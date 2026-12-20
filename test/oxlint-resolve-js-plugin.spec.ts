import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { describe, it, vi } from "vitest";

const PLUGIN = "eslint-plugin-isentinel-late-install";

describe("resolveJsPluginSpecifier", () => {
	it("should resolve a plugin installed after a failed lookup", async ({
		expect,
		onTestFinished,
	}) => {
		expect.assertions(2);

		const project = fs.mkdtempSync(path.join(os.tmpdir(), "isentinel-late-install-"));
		onTestFinished(() => {
			fs.rmSync(project, { force: true, recursive: true });
		});

		// The consumer anchor is read from the cwd when the module loads.
		vi.resetModules();
		const cwd = vi.spyOn(process, "cwd").mockReturnValue(project);
		onTestFinished(() => {
			cwd.mockRestore();
		});
		// eslint-disable-next-line landmines/no-cold-import-in-test -- Fresh module after resetModules
		const { resolveJsPluginSpecifier } = await import("../src/oxlint/index.ts");

		expect(() => resolveJsPluginSpecifier(PLUGIN)).toThrow(/Cannot resolve oxlint jsPlugin/);

		// What `ensurePackages` does when the user accepts the install prompt.
		const packageDirectory = path.join(project, "node_modules", PLUGIN);
		fs.mkdirSync(packageDirectory, { recursive: true });
		fs.writeFileSync(
			path.join(packageDirectory, "package.json"),
			JSON.stringify({ name: PLUGIN, exports: "./index.js", type: "module" }),
		);
		fs.writeFileSync(path.join(packageDirectory, "index.js"), "export default {};\n");

		expect(resolveJsPluginSpecifier(PLUGIN)).toContain(`/node_modules/${PLUGIN}/index.js`);
	});
});
