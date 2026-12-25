import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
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
	assert.deepEqual([wrong.id, wrong.answer, wrong.expected, wrong.version, wrong.sources.length], ["leap-1900", true, false, "1.0.0", 2]);
	assert.deepEqual(wrong.raw_reply.structuredContent, { leap: true });
	assert.deepEqual(report.results.map(({ read }) => read), load("homemade-questions.json").questions.map(({ read }) => read ?? null));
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
	for (const how of [{}, { command: [] }, { image: ID, command: homemade }]) {
		await assert.rejects(runExam(fileWith({}), how), /either an image or a command/);
	}
});

test("dockerRunArgs closes the network, the disk and extra rights", () => {
	const args = dockerRunArgs(ID, { name: "exam-1", command: ["serve"] });
	assert.deepEqual(args, [
		"run", "-i", "--rm", "--init", "--pull", "never", "--name", "exam-1",
		"--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
		"--read-only", "--tmpfs", "/tmp", "--env", "HOME=/tmp",
		...["HTTP", "HTTPS", "FTP", "ALL", "NO"].flatMap((name) => ["--env", `${name}_PROXY=`, "--env", `${name.toLowerCase()}_proxy=`]),
		"--user", "65534:65534",
		"--log-driver", "none", "--memory", "1g", "--memory-swap", "1g", "--cpus", "1", "--pids-limit", "256",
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
	for (const answer of [[1, 2, 3], [], 1]) assert.equal(matches(answer, [1, 2], EXACT), false);
});

test("readAnswer finds the answer or throws", () => {
	const text = (value) => ({ content: [{ type: "text", text: value }] });
	assert.equal(readAnswer({ structuredContent: { a: [5] } }, { from: "structured", path: ["a", 0] }), 5);
	assert.equal(readAnswer(text('{"a":false}'), { from: "json", path: ["a"] }), false);
	assert.equal(readAnswer(text("11.02 lbs"), { from: "text", pattern: "^(\\S+) lbs$", as: "number" }), 11.02);
	assert.deepEqual(readAnswer(text('"a" at 0, "b" at 4'), { from: "text", pattern: '"(.)" at (\\d)', all: true, whole: '^("." at \\d(, |$))+$' }), [["a", "0"], ["b", "4"]]);
	for (const [result, read] of [
		[{}, { from: "structured", path: ["a"] }],
		[{ structuredContent: { a: null } }, { from: "structured", path: ["a"] }],
		[{ structuredContent: {} }, { from: "structured", path: ["toString"] }],
		[{ content: [] }, { from: "text" }],
		[{ content: [...text("1").content, ...text("2").content] }, { from: "text" }],
		[text("nothing"), { from: "text", pattern: "(\\d)" }],
		[text("nothing"), { from: "text", pattern: "(\\d)", all: true, whole: "^\\d+$" }],
		[text("ab"), { from: "text", pattern: "^(a)|b$" }],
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
	const number = { ...LEAP, expected: 365 };
	for (const leap of ["365", "Error: unsupported", false, { value: 365 }, [365], null]) {
		assert.equal(judge(number, { result: { structuredContent: { leap } } }).verdict, "no answer", JSON.stringify(leap));
	}
	assert.equal(judge(number, { result: { structuredContent: { leap: 366 } } }).verdict, "wrong");
	const say = (question, text) => judge(question, { result: { content: [{ type: "text", text }], structuredContent: { leap: text } } }).verdict;
	const pattern = "^(\\d{4}-\\d\\d-\\d\\d)$";
	for (const read of [{ from: "text", pattern }, { from: "structured", path: ["leap"], pattern }]) {
		const day = { ...LEAP, read, expected: "2024-02-29" };
		validateQuestions(fileWith(day));
		for (const [text, verdict] of [
			["2024-02-29", "right"], ["2024-02-29\n", "right"], ["2024-03-01", "wrong"],
			["", "no answer"], [" \n", "no answer"], ["2024-02", "no answer"], ["Error: service unavailable", "no answer"], ["2024-02-29 or 2024-03-01", "no answer"],
		]) assert.equal(say(day, text), verdict, JSON.stringify(text));
	}
	const list = { ...LEAP, expected: [["a", "0"], ["b", "1"]], read: { from: "text", pattern: "(\\w)@(\\d)", all: true, whole: "^(none|\\w@\\d( \\w@\\d)*)$" } };
	validateQuestions(fileWith(list));
	for (const [text, verdict] of [["a@0 b@1", "right"], ["a@0", "wrong"], ["none", "wrong"], ["a@0 b@", "no answer"], ["Error a@0 b@1", "no answer"]]) {
		assert.equal(say(list, text), verdict, text);
	}
	const matrix = { ...LEAP, expected: [[1, 2], [3, 4]] };
	for (const [leap, verdict] of [[[[1, 2], [3, 5]], "wrong"], [[], "no answer"], [[[1, 2]], "no answer"], [[[1, 2], [3]], "no answer"]]) {
		assert.equal(judge(matrix, { result: { structuredContent: { leap } } }).verdict, verdict);
	}
	const declined = { ...LEAP, read: { ...LEAP.read, declined: { path: ["reason"], pattern: "^not decided" } } };
	assert.equal(judge(declined, { result: { structuredContent: { leap: false, reason: "not decided: too large" } } }).verdict, "no answer");
	assert.equal(judge(declined, { result: { structuredContent: { leap: false, reason: "checked" } } }).verdict, "wrong");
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
		[{ read: undefined }, /read.from/], [{ read: { from: "text", path: ["a"] } }, /read.path/], [{ read: { from: "text", all: true, pattern: "(a)" } }, /read.all/],
		[{ expected: "a", read: { from: "text" } }, /needs read.pattern/], [{ expected: "a", read: LEAP.read }, /needs read.pattern/], [{ read: { ...LEAP.read, declined: {} } }, /read.declined/],
		[{ expected: 14, read: { from: "text", as: "number", declined: { path: ["a"], pattern: "b" } } }, /declined needs structured/],
		[{ expected: "a", read: { from: "text", pattern: "^(.+)$" } }, /service unavailable/], [{ expected: "a", read: { ...LEAP.read, pattern: "^(\\w+)$" } }, /"unknown"/],
		[{ expected: [["a"]], read: { from: "text", pattern: "(a)", all: true, whole: "^[^]*$" } }, /service unavailable/],
		// These find the expected answer inside an error text.
		...["^.*?(\\d+).*$", "^\\D*(\\d+)$", "^(\\d+).*$", "^\\D*(\\d+) km$", "^\\D*(\\d+)\\.$", "^\\D*(\\d+) km\\.$", "^\\D*(\\d+) °C$", "^.*?(\\d+\\.\\d\\d).*$"].map((pattern) => [{ expected: 14, read: { from: "text", as: "number", pattern } }, /would take "[^"]*14/]),
		[{ expected: "2024-02-29", read: { from: "text", pattern: "^[^]*?(\\d{4}-\\d\\d-\\d\\d)[^]*$" } }, /would take "Error 2024-02-29/],
		[{ expected: [["a", "1"]], read: { from: "text", pattern: "(\\w)@(\\d)", all: true, whole: "^\\D*\\d.*$" } }, /would take "Error 1/],
		[{ expected: 14, read: { from: "text" } }, /never give/], [{ expected: "14", read: { from: "text", pattern: "^(.*)$", as: "number" } }, /never give/],
		[{ expected: 14, read: { from: "text", pattern: "(\\d+)", all: true, whole: "^.*$" } }, /never give/], [{ expected: "a", read: { from: "text", pattern: "^a$" } }, /needs a group/],
		[{ expected: 14, read: { from: "text", pattern: "(\\d+)", as: "number" } }, /whole text/],
		[{ expected: 0.005, tolerance: { kind: "absolute", value: 0.01 } }, /too wide/], [{ expected: 100, tolerance: { kind: "absolute", value: 0.06 } }, /tolerance must be/],
		...[undefined, "", " ", true].map((source) => [{ expected: 100, tolerance: { kind: "absolute", value: 0.05, source } }, /tolerance.source/]), [{ expected: 2 ** 53 + 2 }, /compared exactly/],
		[{ arguments: undefined }, /arguments are required/], [{ id: "" }, /present and unique/],
	]) assert.throws(() => validateQuestions(fileWith(change)), message, JSON.stringify(change));
	for (const [file, message] of [
		[fileWith({ id: "a" }, { id: "a" }), /unique/], [{ ...fileWith({}), questions: [] }, /non-empty/], [{ ...fileWith({}), version: "" }, /version is required/],
	]) assert.throws(() => validateQuestions(file), message);
	validateQuestions(load("network-questions.json"));
	validateQuestions(fileWith({ expected: 14, read: { from: "text", as: "number", pattern: "^(?:about )?(\\d+) km$" } }));
	// Matching an error is fine when no answer comes out of it.
	validateQuestions(fileWith({ expected: 14, read: { from: "text", as: "number", pattern: "^(?:Value: (\\d+)|Error: cannot use \\d+)$" } }));
	validateQuestions(fileWith({ expected: 14, read: { from: "text", as: "number", pattern: "^(\\d+|Error: cannot use \\d+)$" } }));
	validateQuestions(fileWith({ expected: "Invalid", read: { from: "text", pattern: "^(Valid|Invalid)(?:: .+)?$" } }));
	for (const tolerance of [{ value: 0.05, source: "README: one decimal" }, { value: 0.01 }]) {
		validateQuestions(fileWith({ expected: 100, tolerance: { kind: "absolute", ...tolerance } }));
	}
});

test("a loose pattern is found wherever the answer is read, and odd rules are no trouble", () => {
	const number = { pattern: "^.*?(\\d+).*$", as: "number" };
	const list = { all: true, pattern: "(\\w)@(\\d)", whole: "^.*$" };
	const paths = [undefined, [], ["a"], ["results", 0, "value"], [0, 1], [1e9, "a"], [-1], ["0"], ["__proto__"], ["a", "__proto__", "constructor"], ["length"], [""]];
	for (const from of ["structured", "json"]) for (const path of paths) {
		const read = { from, path };
		const where = JSON.stringify(read);
		// Refused, also when another field would say that there is no answer.
		for (const declined of [undefined, { path: ["other"], pattern: "." }, { path: [...(path ?? []), "deeper"], pattern: "." }]) {
			assert.throws(() => validateQuestions(fileWith({ expected: 14, read: { ...read, ...number, declined } })), /would take "Error 14/, where);
		}
		assert.throws(() => validateQuestions(fileWith({ expected: "a", read: { ...read, pattern: "^(.*)$" } })), /would take/, where);
		assert.throws(() => validateQuestions(fileWith({ expected: [["a", "1"]], read: { ...read, ...list } })), /would take/, where);
		// Accepted: the same field says that there is no answer, the form is narrow, or no form is needed.
		if (path?.length) validateQuestions(fileWith({ expected: 14, read: { ...read, ...number, declined: { path, pattern: "[Ee]rror|not supported|cannot|unknown" } } }));
		for (const [expected, rule] of [
			[14, { pattern: "^(\\d+) km$", as: "number" }], [14, { as: "number" }], [14, {}], [0, {}], [true, {}], [[1, 2], {}], [[true, 14], {}],
			["a", { pattern: "^is (a|b)$" }], [[["a", "1"]], { ...list, whole: "^(none|\\w@\\d( \\w@\\d)*)$" }],
		]) validateQuestions(fileWith({ expected, read: { ...read, ...rule } }));
	}
	// The reader finds an own field of that name, so the check above looked at the right place.
	assert.equal(readAnswer({ structuredContent: JSON.parse('{"__proto__": "Error 14"}') }, { from: "structured", path: ["__proto__"], ...number }), 14);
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
	const failed = await run("--questions", questions, "--out", out, "--", "/nonexistent/server");
	assert.equal(failed.code, 3);
	assert.match(failed.stderr, /nonexistent/);
	assert.doesNotMatch(readFileSync(out, "utf8"), /nonexistent/);
	assert.equal((await run("--questions", questions, "--out", out, "--image", "--help")).code, 2);
	assert.equal((await run("--questions", questions, "--out", out)).code, 2);
	assert.equal((await run("--questions", questions, "--out", out, "--timeout-ms", "0", "--", ...homemade)).code, 2);
	writeFileSync(join(dir, "bad.json"), "{}");
	assert.equal((await run("--questions", join(dir, "bad.json"), "--out", out, "--", ...homemade)).code, 2);
});

test("with an image, every question gets its own container, and each is removed", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "mcp-kit-exam-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	// Stands in for the docker client: writes down its arguments and runs the homemade server.
	const label = join(dir, "label");
	writeFileSync(join(dir, "docker"), `#!/bin/sh\necho "$@" >> "${dir}/log"\n[ "$1" = image ] && exec cat "${label}"\n\nif [ "$1" = rm ]; then\n  kill "$(cat "${dir}/$3")" 2>/dev/null\n  [ -n "$RM_SAYS" ] || exit 0\n  [ -e "${dir}/$3.asked" ] && [ "$RM_SAYS" = busy ] && echo "Error: No such container: $3" >&2 && exit 1\n  touch "${dir}/$3.asked"\n  echo "removal of container $3 is already in progress" >&2\n  exit 1\nfi\necho $$ > "${dir}/$8"\nexec "${homemade[0]}" "${homemade[1]}"\n`);
	chmodSync(join(dir, "docker"), 0o755);
	const out = join(dir, "results.json");
	const log = () => readFileSync(join(dir, "log"), "utf8").trim().split("\n").map((line) => line.split(" "));
	const start = (questions, env = {}) => {
		writeFileSync(join(dir, "log"), "");
		const child = execFile(process.execPath, [path("run.mjs"), "--questions", questions, "--out", out, "--image", ID],
			{ env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ...env } });
		return { child, code: new Promise((resolve) => child.once("exit", resolve)) };
	};
	writeFileSync(label, "none:homemade-server@1.0.0\n");
	assert.equal(await start(path("homemade-questions.json")).code, 0);
	const report = JSON.parse(readFileSync(out, "utf8"));
	assert.deepEqual(verdicts(report), ["right", "wrong", "right", "thrown out"]);
	assert.deepEqual({ image: report.run.image, network: report.run.network }, { image: ID, network: "none" });
	const started = log().filter((call) => call[0] === "run");
	assert.equal(started.length, 3);
	const names = started.map((call) => call[call.indexOf("--name") + 1]);
	assert.equal(new Set(names).size, 3);
	assert.deepEqual(started[0], dockerRunArgs(ID, { name: names[0] }));
	assert.deepEqual(log().filter((call) => call[0] === "rm"), names.map((name) => ["rm", "--force", name]));

	// A container that is already being removed is fine. One that stays is reported.
	const single = join(dir, "single.json");
	writeFileSync(single, JSON.stringify(fileWith({})));
	assert.equal(await start(single, { RM_SAYS: "busy" }).code, 0);
	assert.equal(await start(single, { RM_SAYS: "stuck" }).code, 4);
	assert.equal(JSON.parse(readFileSync(out, "utf8")).run.containers_left.length, 1);

	// Stopping the runner during a hang ends that question, starts no other, and removes last.
	const hanging = join(dir, "hang.json");
	writeFileSync(hanging, JSON.stringify(fileWith({ tool: "hang" }, {})));
	rmSync(out);
	const stopped = start(hanging);
	while (!log().some((call) => call[0] === "run")) await delay(20);
	stopped.child.kill("SIGTERM");
	assert.equal(await stopped.code, 130);
	assert.equal(log().filter((call) => call[0] === "run").length, 1);
	assert.equal(log().at(-1)[0], "rm");
	assert.equal(existsSync(out), false);

	// A second signal does not wait for a container that Docker will not remove, but names it.
	const stuck = start(hanging, { RM_SAYS: "stuck" });
	let said = "";
	stuck.child.stderr.on("data", (chunk) => { said += chunk; });
	while (!log().some((call) => call[0] === "run")) await delay(20);
	stuck.child.kill("SIGINT");
	while (!log().some((call) => call[0] === "rm")) await delay(20);
	stuck.child.kill("SIGINT");
	assert.equal(await stuck.code, 130);
	assert.ok(said.includes(`stopped without removing container ${log().find((call) => call[0] === "rm")[2]}`), said);

	// An image of something else is refused before any question.
	writeFileSync(label, "npm:other@1.0.0\n");
	assert.equal(await start(path("homemade-questions.json")).code, 2);
	assert.equal(log().some((call) => call[0] === "run"), false);
});

for (const signals of [1, 2]) test(`stop signal ${signals} ends a server that was started directly`, async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "mcp-kit-exam-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const questions = join(dir, "hang.json");
	writeFileSync(questions, JSON.stringify(fileWith({ tool: "hang" }, {})));
	// Writes its process number, ignores a closed input, and never answers the question.
	const server = `
		require("node:fs").appendFileSync(${JSON.stringify(join(dir, "pids"))}, process.pid + "\\n");
		setInterval(() => {}, 1000);
		process.on("SIGTERM", () => require("node:fs").writeFileSync(${JSON.stringify(join(dir, "asked-to-stop"))}, ""));
		require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
			const { id, method } = JSON.parse(line);
			const result = { initialize: { serverInfo: { name: "s" } }, "tools/list": { tools: [{ name: "hang" }] } }[method];
			if (result) console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
			if (method === "tools/call") require("node:fs").writeFileSync(${JSON.stringify(join(dir, "asked"))}, "");
		});`;
	const child = execFile(process.execPath, [path("run.mjs"), "--questions", questions, "--out", join(dir, "out.json"), "--", process.execPath, "-e", server]);
	const code = new Promise((resolve) => child.once("exit", resolve));
	while (!existsSync(join(dir, "asked"))) await delay(20);
	child.kill("SIGINT");
	if (signals === 2) {
		while (!existsSync(join(dir, "asked-to-stop"))) await delay(5);
		child.kill("SIGINT");
	}
	assert.equal(await code, 130);
	await delay(50);
	const pids = readFileSync(join(dir, "pids"), "utf8").trim().split("\n");
	assert.equal(pids.length, 1);
	assert.throws(() => process.kill(Number(pids[0]), 0), { code: "ESRCH" });
	assert.equal(existsSync(join(dir, "out.json")), false);
});
