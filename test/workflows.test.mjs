import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Without `shell: bash`, GitHub runs `bash -e`, and a pipe hides that its first command failed.
// The release writes its checksums through a pipe.
test("every step of the release workflow stops when a command inside a pipe fails", () => {
	const text = readFileSync(new URL("../.github/workflows/publish-npm.yml", import.meta.url), "utf8");
	const setting = /^defaults:\r?\n {2}run:\r?\n {4}shell: bash\r?$/m;
	assert.match(text, setting);
	assert.doesNotMatch(text.replace(setting, ""), /shell:/, "a job or step may not choose another shell");
});
