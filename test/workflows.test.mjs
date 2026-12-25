import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const folder = new URL("../.github/workflows/", import.meta.url);

/** Whether a workflow has a shell pipe. Comments, `||` and YAML's `run: |` do not count. */
function hasPipe(text) {
	return text.split("\n").some((line) => {
		const code = line.replace(/(^|\s)#.*$/, "").replace(/:\s*\|[+-]?\s*$/, ":").replaceAll("||", "");
		return code.includes("|");
	});
}

// Without `shell: bash`, GitHub runs `bash -e`, and a pipe hides that its first command failed.
test("a workflow with a pipe stops when any command in the pipe fails", () => {
	const files = readdirSync(folder).filter((name) => /\.ya?ml$/.test(name));
	const piped = files.filter((name) => hasPipe(readFileSync(new URL(name, folder), "utf8")));
	assert.ok(piped.includes("publish-npm.yml"), "the release workflow pipes checksums into tee");
	for (const name of piped) {
		assert.match(readFileSync(new URL(name, folder), "utf8"), /^defaults:\n {2}run:\n {4}shell: bash$/m, name);
	}
});
