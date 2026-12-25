import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { probeStdioServer } from "../lib/stdio-probe.mjs";

const FIXTURE = fileURLToPath(new URL("./fixtures/fake-stdio-server.mjs", import.meta.url));
const ADVERSARIAL = fileURLToPath(new URL("./fixtures/adversarial-stdio-server.mjs", import.meta.url));

function runAdversarial(t, mode, extraEnv = {}) {
	const dir = mkdtempSync(join(tmpdir(), "mcp-kit-stdio-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const pidFile = join(dir, "pid");
	const promise = probeStdioServer(process.execPath, [ADVERSARIAL], {
		serverName: "fixture-server", tools: ["echo"], calls: [{ name: "echo" }], timeoutMs: 250,
		env: { PROBE_MODE: mode, PROBE_PID_FILE: pidFile, ...extraEnv },
	});
	return { promise, pidFile };
}

test("probeStdioServer runs initialize + tools/list + calls", async () => {
	const { serverInfo, tools, callResults } = await probeStdioServer(
		process.execPath,
		[FIXTURE],
		{
			serverName: "fixture-server",
			tools: ["get_thing", "list_things"],
			calls: [{ name: "get_thing", arguments: { id: "x" } }],
		},
	);
	assert.equal(serverInfo.name, "fixture-server");
	assert.equal(tools.length, 2);
	assert.equal(callResults.length, 1);
	const text = callResults[0]?.content?.[0]?.text;
	assert.match(text, /"get_thing"/);
});

test("probeStdioServer rejects a tool-set mismatch", async () => {
	await assert.rejects(
		probeStdioServer(process.execPath, [FIXTURE], {
			serverName: "fixture-server",
			tools: ["only_this"],
		}),
		/tools\/list mismatch/,
	);
});

test("probeStdioServer rejects a wrong server name", async () => {
	await assert.rejects(
		probeStdioServer(process.execPath, [FIXTURE], { serverName: "impostor" }),
		/expected "impostor"/,
	);
});

test("stdio correlates ids and rejects JSON-RPC errors", async (t) => {
	const wrong = runAdversarial(t, "wrong-id");
	await assert.rejects(wrong.promise, /response id mismatch/);
	const errored = runAdversarial(t, "error");
	await assert.rejects(errored.promise, /initialize JSON-RPC error/);
	const toolError = runAdversarial(t, "tool-error");
	await assert.rejects(toolError.promise, /tools\/call returned isError:true/);
});

test("stdio handles interleaved notifications and split UTF-8", async (t) => {
	const interleaved = runAdversarial(t, "interleaved");
	assert.equal((await interleaved.promise).serverInfo.name, "fixture-server");
	const split = runAdversarial(t, "split-utf8");
	const result = await split.promise;
	assert.match(result.callResults[0].content[0].text, /café/);
});

test("stdio rejects malformed frames and early child exit promptly", async (t) => {
	const malformed = runAdversarial(t, "malformed");
	await assert.rejects(malformed.promise, /malformed JSON/);
	const early = runAdversarial(t, "early-exit");
	await assert.rejects(early.promise, /exited early/);
	const started = Date.now();
	await assert.rejects(probeStdioServer("/definitely/missing/mcp-kit-server", [], { timeoutMs: 200 }), /failed to spawn/);
	assert.ok(Date.now() - started < 1500);
});

test("stdio escalates shutdown for child that ignores SIGTERM", async (t) => {
	const { promise, pidFile } = runAdversarial(t, "ignore-term");
	const started = Date.now();
	await promise;
	assert.ok(Date.now() - started < 2000);
	assert.equal(existsSync(pidFile), true);
	const pid = Number(readFileSync(pidFile, "utf8"));
	await delay(50);
	assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("collectCallOutcomes keeps the raw reply of a failed call and goes on", async () => {
	const server = `
		process.stdin.on("data", (data) => { for (const line of String(data).trim().split("\\n")) {
			const { id, method, params } = JSON.parse(line);
			if (id === undefined) continue;
			const call = { ok: { result: { content: [] } }, tool: { result: { isError: true, content: [] } }, rpc: { error: { code: 1, message: "no" } } };
			const reply = method === "initialize" ? { result: { serverInfo: { name: "s" } } } : method === "tools/list" ? { result: { tools: [] } } : call[params.name];
			process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...reply }) + "\\n");
		} });`;
	const { callOutcomes, callResults } = await probeStdioServer(process.execPath, ["-e", server], {
		collectCallOutcomes: true, calls: [{ name: "tool" }, { name: "rpc" }, { name: "ok" }],
	});
	assert.equal(callResults, undefined);
	assert.deepEqual(callOutcomes[0], { result: { isError: true, content: [] } });
	assert.match(callOutcomes[1].error.message, /JSON-RPC error/);
	assert.deepEqual(callOutcomes[2], { result: { content: [] } });
});

test("a request from the server is answered, and a late reply does not spoil the next call", async () => {
	const server = `
		const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
		let call;
		process.stdin.on("data", (data) => { for (const line of String(data).trim().split("\\n")) {
			const { id, method, params, result, error } = JSON.parse(line);
			if (method === "initialize") send({ id, result: { serverInfo: { name: "s" } } });
			else if (method === "tools/list") send({ id, result: { tools: [] } });
			else if (method === "tools/call" && params.name === "slow") setTimeout(() => send({ id, result: { content: ["late"] } }), 700);
			else if (method === "tools/call") { call = id; send({ id: 4, method: "ping" }); send({ id: "r", method: "roots/list" }); }
			else if (id === "r") setTimeout(() => send({ id: call, result: { content: [error.code] } }), 300);
		} });`;
	const { callOutcomes } = await probeStdioServer(process.execPath, ["-e", server], {
		collectCallOutcomes: true, timeoutMs: 500, calls: [{ name: "slow" }, { name: "asks" }],
	});
	assert.match(callOutcomes[0].error.message, /timed out/);
	assert.deepEqual(callOutcomes[1], { result: { content: [-32601] } });
});

test("aborting ends the probe, before or after the start", async () => {
	const signal = AbortSignal.timeout(100);
	const expect = { signal, timeoutMs: 20_000 };
	await assert.rejects(probeStdioServer(process.execPath, ["-e", "setInterval(() => {}, 1000)"], expect), /probe aborted/);
	// Neither an aborted signal nor a wrong value may start a server at all.
	const dir = mkdtempSync(join(tmpdir(), "mcp-kit-stdio-"));
	const started = join(dir, "started");
	const server = ["-e", `require("node:fs").writeFileSync(${JSON.stringify(started)}, "")`];
	await assert.rejects(probeStdioServer(process.execPath, server, expect), /probe aborted/);
	for (const wrong of [null, {}, true, new AbortController()]) {
		await assert.rejects(probeStdioServer(process.execPath, server, { signal: wrong }), /must be an AbortSignal/);
	}
	await delay(200);
	assert.equal(existsSync(started), false);
	rmSync(dir, { recursive: true });
});

const gone = (pid) => { try { process.kill(pid, 0); return false; } catch (error) { return error.code === "ESRCH"; } };
async function waitFor(what, ms = 5000) {
	for (const end = Date.now() + ms; Date.now() < end; await delay(20)) if (what()) return;
	assert.fail("took too long");
}

test("a server behind a shell is ended, also when it ignores SIGTERM", { skip: process.platform === "win32" }, async (t) => {
	for (const mode of ["", "ignore-term"]) {
		const dir = mkdtempSync(join(tmpdir(), "mcp-kit-stdio-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const pidFile = join(dir, "pid");
		// Runs in its own process, which must be able to end: nothing may hold it open.
		const code = `import { probeStdioServer } from ${JSON.stringify(new URL("../lib/stdio-probe.mjs", import.meta.url).href)};
			await probeStdioServer("sh", ["-c", '"$0" "$1"; true', process.execPath, ${JSON.stringify(ADVERSARIAL)}], { calls: [{ name: "echo" }] });
			console.log("done");`;
		const runner = spawn(process.execPath, ["--input-type=module", "-e", code], {
			env: { ...process.env, PROBE_MODE: mode, PROBE_PID_FILE: pidFile }, stdio: ["ignore", "pipe", "inherit"],
		});
		const timer = setTimeout(() => runner.kill("SIGKILL"), 10_000);
		let said = "";
		runner.stdout.on("data", (data) => { said += data; });
		const [exitCode] = await once(runner, "close");
		clearTimeout(timer);
		const pid = Number(readFileSync(pidFile, "utf8"));
		t.after(() => { if (!gone(pid)) process.kill(pid, "SIGKILL"); });
		assert.deepEqual([exitCode, said], [0, "done\n"], mode);
		await waitFor(() => gone(pid));
	}
});

test("a signal that stops the probing process ends the server too", { skip: process.platform === "win32" }, async (t) => {
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
		const dir = mkdtempSync(join(tmpdir(), "mcp-kit-stdio-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const pidFile = join(dir, "pid");
		const server = `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`;
		const code = `import { probeStdioServer } from ${JSON.stringify(new URL("../lib/stdio-probe.mjs", import.meta.url).href)};
			await probeStdioServer(process.execPath, ["-e", ${JSON.stringify(server)}], { timeoutMs: 60000 });`;
		const runner = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: "ignore" });
		await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, "utf8") !== "");
		const pid = Number(readFileSync(pidFile, "utf8"));
		t.after(() => { if (!gone(pid)) process.kill(pid, "SIGKILL"); });
		runner.kill(signal);
		assert.deepEqual(await once(runner, "exit"), [null, signal]);
		await waitFor(() => gone(pid));
	}
});
