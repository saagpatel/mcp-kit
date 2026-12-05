import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const checkout = fileURLToPath(new URL("../", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "mcp-kit-packed-"));
const consumer = join(scratch, "consumer");
const cli = "./node_modules/.bin/mcp-kit-sign";
const manifest = "--manifest=.well-known/mcp.json";
const env = { ...process.env, npm_config_cache: join(scratch, "npm-cache") };

function run(command, args, { cwd = consumer, status = 0 } = {}) {
	const result = spawnSync(command, args, {
		cwd, env, encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL",
	});
	if (result.error) throw result.error;
	assert.equal(result.status, status, [command, ...args, result.stdout, result.stderr].join(" "));
	return result;
}

try {
	const pack = run("npm", ["pack", "--json", "--pack-destination", scratch], { cwd: checkout });
	const [packed] = Object.values(JSON.parse(pack.stdout));
	console.log(packed.filename, packed.integrity, packed.shasum);
	console.log(packed.files.map(({ path }) => path).join("\n"));
	assert.ok(packed.files.some(({ path }) => path === "CHANGELOG.md"), "tarball is missing CHANGELOG.md");

	mkdirSync(consumer);
	writeFileSync(join(consumer, "package.json"), '{"private":true}\n');
	run("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", join(scratch, packed.filename)]);

	mkdirSync(join(consumer, ".well-known"));
	writeFileSync(join(consumer, ".well-known/mcp.json"), '{"name":"fixture"}\n');
	// Generate the fixture pin at the publisher, before sign writes the bundled public key.
	run(cli, ["gen-key", manifest, "--pub=publisher-pin.pub"]);
	run(cli, ["sign", manifest]);
	run(cli, ["gen-key", manifest, "--key=.signing/other.key", "--pub=other-pin.pub"]);

	const missing = run(cli, ["verify", manifest], { status: 2 });
	assert.match(missing.stderr, /verify requires --trusted-pub/);
	console.log("Missing pin rejected (exit 2)");

	const matching = run(cli, ["verify", manifest, "--trusted-pub=publisher-pin.pub"]);
	assert.equal(matching.stdout.trim(), "signature VALID");
	console.log("Matching publisher pin verified (exit 0)");

	const different = run(cli, ["verify", manifest, "--trusted-pub=other-pin.pub"], { status: 1 });
	assert.equal(different.stdout.trim(), "signature INVALID");
	console.log("Different publisher pin rejected (exit 1)");
} finally {
	rmSync(scratch, { recursive: true, force: true });
}
