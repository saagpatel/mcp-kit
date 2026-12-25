// Judging for the correctness exam: pure functions, no processes.
import { randomUUID } from "node:crypto";

export const VERDICTS = ["right", "wrong", "thrown out", "no answer", "not tested"];
// A wider tolerance could hide a wrong answer, so a questions file cannot ask for one.
const MAX_TOLERANCE = { relative: 1e-6, absolute: 0.01 };
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

const isText = (value) => typeof value === "string" && value.trim() !== "";
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function assertComparable(value, exact, where) {
	if (Array.isArray(value)) {
		if (value.length === 0) throw new Error(`${where}: expected must not be an empty list`);
		for (const item of value) assertComparable(item, exact, where);
	} else if (exact ? !["string", "boolean", "number"].includes(typeof value) : typeof value !== "number") {
		throw new Error(`${where}: expected has a value that ${exact ? "exact" : "numeric"} comparison cannot use`);
	}
	if (typeof value === "number" && !Number.isFinite(value)) throw new Error(`${where}: expected must be finite`);
}

function validateRead(read, where) {
	if (!isObject(read) || !["structured", "json", "text"].includes(read.from)) {
		throw new Error(`${where}: read.from must be structured, json or text`);
	}
	if (read.path !== undefined && (read.from === "text" || !Array.isArray(read.path))) {
		throw new Error(`${where}: read.path must be a list and needs structured or json`);
	}
	if (read.pattern !== undefined) new RegExp(read.pattern, "u");
	if (read.all !== undefined && (typeof read.all !== "boolean" || !read.pattern)) {
		throw new Error(`${where}: read.all must be true or false and needs a pattern`);
	}
	if (read.as !== undefined && (read.as !== "number" || read.all)) {
		throw new Error(`${where}: read.as can only be "number", without read.all`);
	}
}

/** Refuse a questions file that could not be judged fairly. */
export function validateQuestions(file) {
	if (!isObject(file) || file.schema !== "correctness-questions/1") throw new Error("schema must be correctness-questions/1");
	for (const key of ["server", "registry", "package", "version"]) {
		if (!isText(file[key])) throw new Error(`${key} is required`);
	}
	if (!Array.isArray(file.questions) || file.questions.length === 0) throw new Error("questions must be a non-empty list");
	const seen = new Set();
	for (const question of file.questions) {
		const where = `question ${question?.id}`;
		if (!isObject(question) || !isText(question.id) || seen.has(question.id)) throw new Error(`${where}: id must be present and unique`);
		seen.add(question.id);
		if (!isText(question.tool) || !isObject(question.arguments)) throw new Error(`${where}: tool and arguments are required`);
		if (!isText(question.rule)) throw new Error(`${where}: name the documented rule it rests on`);
		if (question.thrown_out !== undefined) {
			if (!isText(question.thrown_out)) throw new Error(`${where}: thrown_out must say why`);
			continue;
		}
		const sources = question.sources;
		if (!Array.isArray(sources) || !sources.every(isText) || new Set(sources).size < 2) throw new Error(`${where}: two different sources are required`);
		const { kind, value } = question.tolerance ?? {};
		if (kind !== "exact" && !(Object.hasOwn(MAX_TOLERANCE, kind ?? "") && typeof value === "number" && value > 0 && value <= MAX_TOLERANCE[kind])) {
			throw new Error(`${where}: tolerance must be exact, relative up to ${MAX_TOLERANCE.relative} or absolute up to ${MAX_TOLERANCE.absolute}`);
		}
		assertComparable(question.expected, kind === "exact", where);
		if (kind === "relative" && [question.expected].flat(Infinity).includes(0)) throw new Error(`${where}: a relative tolerance cannot judge an expected 0`);
		validateRead(question.read, where);
	}
	return file;
}

/** Take the answer out of a raw tools/call result. Throws when it is not there. */
export function readAnswer(result, read) {
	let value;
	if (read.from === "structured") value = result.structuredContent;
	else {
		const texts = (Array.isArray(result.content) ? result.content : []).filter((part) => part?.type === "text");
		if (texts.length !== 1 || typeof texts[0].text !== "string") throw new Error(`expected one text part, got ${texts.length}`);
		value = read.from === "json" ? JSON.parse(texts[0].text) : texts[0].text;
	}
	for (const key of read.path ?? []) {
		if (value === null || typeof value !== "object" || !Object.hasOwn(value, key)) throw new Error(`the reply has no ${read.path.join(".")}`);
		value = value[key];
	}
	if (value === undefined || value === null) throw new Error("the reply holds no value there");
	if (read.pattern) {
		if (typeof value !== "string") throw new Error("the reply is not text there");
		if (read.all) {
			const found = [...value.matchAll(new RegExp(read.pattern, "gu"))].map((match) => match.slice(1));
			if (found.length === 0) throw new Error("the reply does not have the known form");
			return found;
		}
		const match = new RegExp(read.pattern, "u").exec(value);
		if (match?.[1] === undefined) throw new Error("the reply does not have the known form");
		value = match[1];
	}
	if (read.as === "number" && typeof value !== "number") {
		if (typeof value !== "string" || !NUMBER.test(value.trim())) throw new Error("the reply is not a number there");
		value = Number(value);
	}
	return value;
}

/** Compare one answer with the expected one. Types must match: true is not 1, "14" is not 14. */
export function matches(answer, expected, tolerance) {
	if (Array.isArray(expected)) {
		return Array.isArray(answer) && answer.length === expected.length && expected.every((item, i) => matches(answer[i], item, tolerance));
	}
	if (typeof answer !== typeof expected) return false;
	if (tolerance.kind === "exact") return answer === expected;
	if (!Number.isFinite(answer)) return false;
	const allowed = tolerance.kind === "relative" ? tolerance.value * Math.abs(expected) : tolerance.value;
	return Math.abs(answer - expected) <= allowed;
}

/** Judge one call outcome from probeStdioServer({ collectCallOutcomes: true }). */
export function judge(question, outcome) {
	if (outcome.error) return { verdict: "no answer", note: outcome.error.message, raw_reply: null };
	const reply = { raw_reply: outcome.result ?? null };
	if (!isObject(outcome.result)) return { verdict: "no answer", note: "the reply is not an object", ...reply };
	if (outcome.result.isError) return { verdict: "no answer", note: "the server reported an error", ...reply };
	let answer;
	try { answer = readAnswer(outcome.result, question.read); }
	catch (error) { return { verdict: "no answer", note: `could not read the reply: ${error.message}`, ...reply }; }
	return { verdict: matches(answer, question.expected, question.tolerance) ? "right" : "wrong", answer, ...reply };
}

/** `asked` leaves out what was thrown out or never put to a running server. */
export function countVerdicts(results) {
	const totals = Object.fromEntries(VERDICTS.map((verdict) => [verdict, results.filter((result) => result.verdict === verdict).length]));
	return { ...totals, asked: totals.right + totals.wrong + totals["no answer"] };
}

/**
 * Arguments for `docker` that run one image without a network, extra rights or a
 * writable disk. The image must be a full local ID, so the tested bytes are fixed.
 */
export function dockerRunArgs(imageId, { name = `correctness-exam-${randomUUID()}`, command = [] } = {}) {
	if (!/^sha256:[0-9a-f]{64}$/.test(imageId)) throw new Error("the image must be a full ID: sha256: and 64 hex digits");
	if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/.test(name)) throw new Error("invalid container name");
	return [
		"run", "-i", "--rm", "--init", "--pull", "never", "--name", name,
		"--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
		"--read-only", "--tmpfs", "/tmp", "--env", "HOME=/tmp", "--user", "65534:65534",
		"--memory", "1g", "--cpus", "1", "--pids-limit", "256",
		imageId, ...command,
	];
}
