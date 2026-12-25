import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { countVerdicts, dockerRunArgs, judge, matches, readAnswer, validateQuestions } from "../examples/correctness-exam/exam.mjs";
import { runExam } from "../examples/correctness-exam/run.mjs";

const path = (name) => fileURLToPath(new URL(`../examples/correctness-exam/${name}`, import.meta.url));
const load = (name) => JSON.parse(readFileSync(path(name), "utf8"));
const homemade = [process.execPath, path("homemade-server.mjs")];
const ID = `sha256:${"a".repeat(64)}`;
const EXACT = { kind: "exact" };
const [LEAP] = load("homemade-questions.json").questions;
const fileWith = (...changes) => ({ ...load("homemade-questions.json"), questions: changes.map((change, i) => ({ ...LEAP, id: `q${i}`, ...change })) });
const verdicts = (report) => report.results.map((result) => result.verdict);

test("the exam catches the planted wrong answer and nothing else", async () => {
	const report = await runExam(load("homemade-questions.json"), { command: homemade });
	assert.deepEqual(verdicts(report), ["right", "wrong", "right", "thrown out"]);
	assert.deepEqual(report.totals, { right: 2, wrong: 1, "thrown out": 1, "no answer": 0, "not tested": 0, asked: 3 });
	const wrong = report.results[1];
	assert.equal(wrong.id, "leap-1900");
	assert.equal(wrong.answer, true);
	assert.equal(wrong.expected, false);
	assert.equal(wrong.version, "1.0.0");
	assert.equal(wrong.sources.length, 2);
	assert.deepEqual(wrong.raw_reply.structuredContent, { leap: true });
	assert.equal(report.run.network, "not restricted");
	assert.deepEqual(report.reported_by_server, { name: "homemade", version: "1.0.0" });
});

test("a hang, a crash and a reported error are no answer, and do not spoil the next question", async () => {
	const report = await runExam(fileWith(
		{ tool: "hang" }, { tool: "crash" }, { tool: "divide", arguments: { a: 1, b: 0 } }, {},
	), { command: homemade, timeoutMs: 1500 });
	assert.deepEqual(verdicts(report), ["no answer", "no answer", "no answer", "right"]);
	assert.equal(report.results[2].raw_reply.content[0].text, "division by zero");
});

test("a server that does not start, or lacks the tool, is not tested and never wrong", async () => {
	for (const command of [["/nonexistent/server"], [process.execPath, "-e", "process.exit(1)"]]) {
		const report = await runExam(fileWith({}), { command });
		assert.deepEqual(verdicts(report), ["not tested"]);
		assert.equal(report.totals.asked, 0);
	}
	assert.deepEqual(verdicts(await runExam(fileWith({ tool: "absent" }), { command: homemade })), ["not tested"]);
});

test("runExam wants exactly one of image and command", async () => {
	await assert.rejects(runExam(fileWith({}), {}), /either an image or a command/);
	await assert.rejects(runExam(fileWith({}), { command: [] }), /either an image or a command/);
	await assert.rejects(runExam(fileWith({}), { image: ID, command: homemade }), /either an image or a command/);
});

test("dockerRunArgs closes the network, the disk and extra rights", () => {
	const args = dockerRunArgs(ID, { name: "exam-1", command: ["serve"] });
	assert.deepEqual(args, [
		"run", "-i", "--rm", "--init", "--pull", "never", "--name", "exam-1",
		"--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
		"--read-only", "--tmpfs", "/tmp", "--env", "HOME=/tmp", "--user", "65534:65534",
		"--memory", "1g", "--cpus", "1", "--pids-limit", "256",
		ID, "serve",
	]);
	assert.notDeepEqual(dockerRunArgs(ID), dockerRunArgs(ID));
});

test("dockerRunArgs takes only a full image ID and a plain name", () => {
	for (const image of ["node", "node:22", "sha256:abc", `${ID} --network host`, `--privileged`, ""]) {
		assert.throws(() => dockerRunArgs(image), /full ID/);
	}
	assert.throws(() => dockerRunArgs(ID, { name: "--privileged" }), /container name/);
});

test("matches keeps types and tolerances strict", () => {
	const relative = { kind: "relative", value: 1e-9 };
	const absolute = { kind: "absolute", value: 0.01 };
	assert.equal(matches(14, 14, EXACT), true);
	assert.equal(matches("14", 14, EXACT), false);
	assert.equal(matches(true, 1, EXACT), false);
	assert.equal(matches(true, 1, absolute), false);
	assert.equal(matches(null, 0, absolute), false);
	assert.equal(matches(Number.NaN, 1, absolute), false);
	assert.equal(matches(1e9 + 1, 1e9, relative), true);
	assert.equal(matches(1e9 + 2, 1e9, relative), false);
	assert.equal(matches(4.48, 4.4781, absolute), true);
	assert.equal(matches(4.5, 4.4781, absolute), false);
	assert.equal(matches([[1, 2], [3, 4]], [[1, 2], [3, 4]], relative), true);
	assert.equal(matches([[1, 2], [3]], [[1, 2], [3, 4]], relative), false);
	assert.equal(matches([1, 2, 3], [1, 2], EXACT), false);
	assert.equal(matches([], [1], EXACT), false);
	assert.equal(matches(1, [1], EXACT), false);
});

test("readAnswer finds the answer or throws", () => {
	const text = (value) => ({ content: [{ type: "text", text: value }] });
	assert.equal(readAnswer({ structuredContent: { a: [5] } }, { from: "structured", path: ["a", 0] }), 5);
	assert.equal(readAnswer(text('{"a":false}'), { from: "json", path: ["a"] }), false);
	assert.equal(readAnswer(text("11.02 lbs"), { from: "text", pattern: "^(\\S+) lbs$", as: "number" }), 11.02);
	assert.deepEqual(readAnswer(text('"a" at 0, "b" at 4'), { from: "text", pattern: '"(.)" at (\\d)', all: true }), [["a", "0"], ["b", "4"]]);
	for (const [result, read] of [
		[{}, { from: "structured", path: ["a"] }],
		[{ structuredContent: { a: null } }, { from: "structured", path: ["a"] }],
		[{ structuredContent: {} }, { from: "structured", path: ["toString"] }],
		[{ content: [] }, { from: "text" }],
		[{ content: [...text("1").content, ...text("2").content] }, { from: "text" }],
		[text("nothing"), { from: "text", pattern: "(\\d)" }],
		[text("nothing"), { from: "text", pattern: "(\\d)", all: true }],
		[text(""), { from: "text", as: "number" }],
		[text("0x10"), { from: "text", as: "number" }],
		[{ structuredContent: { a: true } }, { from: "structured", path: ["a"], as: "number" }],
	]) assert.throws(() => readAnswer(result, read));
});

test("judge never calls an unusable reply right or wrong", () => {
	const answer = { structuredContent: { leap: true } };
	assert.equal(judge(LEAP, { result: answer }).verdict, "right");
	for (const outcome of [
		{ error: new Error("timed out") }, { result: undefined }, { result: null }, { result: [] }, { result: {} },
		{ result: { ...answer, isError: true } }, { result: { structuredContent: {} } },
	]) assert.equal(judge(LEAP, outcome).verdict, "no answer");
	assert.equal(countVerdicts([]).asked, 0);
});

test("validateQuestions refuses questions that could not be judged fairly", () => {
	const relative = { kind: "relative", value: 1e-9 };
	for (const [change, message] of [
		[{ sources: ["one"] }, /two different sources/], [{ sources: ["same", "same"] }, /two different sources/], [{ sources: undefined }, /two different sources/],
		[{ rule: "" }, /documented rule/], [{ thrown_out: "" }, /must say why/], [{ thrown_out: null }, /must say why/],
		[{ expected: undefined }, /comparison cannot use/], [{ expected: null }, /comparison cannot use/], [{ expected: [] }, /empty list/],
		[{ expected: true, tolerance: relative }, /comparison cannot use/], [{ expected: "1", tolerance: relative }, /comparison cannot use/],
		[{ expected: 0, tolerance: relative }, /expected 0/], [{ expected: [[1, 0]], tolerance: relative }, /expected 0/],
		[{ tolerance: undefined }, /tolerance must be/], [{ expected: 1, tolerance: { kind: "relative", value: 0.1 } }, /tolerance must be/],
		[{ expected: 1, tolerance: { kind: "absolute", value: true } }, /tolerance must be/], [{ expected: 1, tolerance: { kind: "absolute" } }, /tolerance must be/],
		[{ read: undefined }, /read.from/], [{ read: { from: "text", path: ["a"] } }, /read.path/], [{ read: { from: "text", all: true } }, /read.all/],
		[{ arguments: undefined }, /arguments are required/], [{ id: "" }, /present and unique/],
	]) assert.throws(() => validateQuestions(fileWith(change)), message, JSON.stringify(change));
	assert.throws(() => validateQuestions(fileWith({ id: "a" }, { id: "a" })), /unique/);
	assert.throws(() => validateQuestions({ ...fileWith({}), questions: [] }), /non-empty/);
	assert.throws(() => validateQuestions({ ...fileWith({}), version: "" }), /version is required/);
	validateQuestions(load("network-questions.json"));
});

test("the command line writes results and says when nothing was tested", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "mcp-kit-exam-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const out = join(dir, "results.json");
	const run = (...args) => new Promise((resolve) => {
		execFile(process.execPath, [path("run.mjs"), ...args], (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
	});
	const questions = path("homemade-questions.json");
	assert.equal((await run("--questions", questions, "--out", out, "--", ...homemade)).code, 0);
	assert.equal(JSON.parse(readFileSync(out, "utf8")).totals.wrong, 1);
	assert.equal((await run("--questions", questions, "--out", out, "--", "/nonexistent/server")).code, 3);
	assert.equal((await run("--questions", questions, "--out", out)).code, 2);
	assert.equal((await run("--questions", questions, "--out", out, "--timeout-ms", "0", "--", ...homemade)).code, 2);
	writeFileSync(join(dir, "bad.json"), "{}");
	assert.equal((await run("--questions", join(dir, "bad.json"), "--out", out, "--", ...homemade)).code, 2);
});

test("with an image, every question gets its own container, and each is removed", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "mcp-kit-exam-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	// Stands in for the docker client: writes down its arguments and runs the homemade server.
	writeFileSync(join(dir, "docker"), `#!/bin/sh\necho "$@" >> "${dir}/log"\n[ "$1" = rm ] && exit 0\nexec "${homemade[0]}" "${homemade[1]}"\n`);
	chmodSync(join(dir, "docker"), 0o755);
	const out = join(dir, "results.json");
	await new Promise((resolve, reject) => {
		execFile(process.execPath, [path("run.mjs"), "--questions", path("homemade-questions.json"), "--out", out, "--image", ID],
			{ env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } }, (error) => (error ? reject(error) : resolve()));
	});
	const report = JSON.parse(readFileSync(out, "utf8"));
	assert.deepEqual(verdicts(report), ["right", "wrong", "right", "thrown out"]);
	assert.deepEqual({ image: report.run.image, network: report.run.network }, { image: ID, network: "none" });
	const calls = readFileSync(join(dir, "log"), "utf8").trim().split("\n").map((line) => line.split(" "));
	const started = calls.filter((call) => call[0] === "run");
	assert.equal(started.length, 3);
	const names = started.map((call) => call[call.indexOf("--name") + 1]);
	assert.equal(new Set(names).size, 3);
	assert.deepEqual(started[0], dockerRunArgs(ID, { name: names[0] }));
	assert.deepEqual(calls.filter((call) => call[0] === "rm"), names.map((name) => ["rm", "--force", name]));
});
