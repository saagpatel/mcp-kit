// Judging for the correctness exam: pure functions, no processes.
import { randomUUID } from "node:crypto";

export const VERDICTS = ["right", "wrong", "thrown out", "no answer", "not tested"];
// A wider tolerance could hide a wrong answer, so a questions file cannot ask for one.
const MAX_TOLERANCE = { relative: 1e-6, absolute: 0.05 };
// Anything wider must name where the server documents that precision.
const SOURCE_ABOVE = 0.01;
// Replies that are no answer. A form that lets one of them through would call it wrong.
const NO_ANSWERS = ["Error: service unavailable", "Internal error", "unknown"];
/**
 * Error texts that hold the expected answer by chance. A form that takes one of them
 * would call an error right. `tail` is the plain text that the form ends with, like " km."
 */
const errorsAround = (answer, tail) => [
	`Error ${answer}: service unavailable`, `Error: ${answer} is not supported`, `Error: cannot use ${answer}`,
	`Error: no result after ${answer}${tail}`, `${answer} errors, no result`, `unknown ${answer}`,
];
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
	if (typeof value === "number" && (!Number.isFinite(value) || (exact && Math.abs(value) > Number.MAX_SAFE_INTEGER))) {
		throw new Error(`${where}: expected is not a number that can be compared exactly`);
	}
}

/** An absolute tolerance must stay small next to the expected number. */
function assertAbsoluteFits(expected, value, where) {
	for (const number of [expected].flat(Infinity)) {
		if (value > (number === 0 ? 1e-6 : Math.abs(number) / 100)) throw new Error(`${where}: the absolute tolerance is too wide for ${number}`);
	}
}

function validateRead(read, expected, where) {
	if (!isObject(read) || !["structured", "json", "text"].includes(read.from)) {
		throw new Error(`${where}: read.from must be structured, json or text`);
	}
	if (read.path !== undefined && (read.from === "text" || !Array.isArray(read.path))) {
		throw new Error(`${where}: read.path must be a list and needs structured or json`);
	}
	if (read.all !== undefined && (typeof read.all !== "boolean" || !read.whole)) {
		throw new Error(`${where}: read.all must be true or false and needs read.whole`);
	}
	if (read.as !== undefined && (read.as !== "number" || read.all)) {
		throw new Error(`${where}: read.as can only be "number", without read.all`);
	}
	const { path: at, pattern: declined } = read.declined ?? { path: ["-"], pattern: "-" };
	if (read.declined !== undefined && read.from === "text") throw new Error(`${where}: read.declined needs structured or json`);
	if (!Array.isArray(at) || at.length === 0 || !isText(declined)) throw new Error(`${where}: read.declined needs a path and a pattern`);
	for (const pattern of [read.pattern ?? "()", read.whole ?? "^$", declined]) {
		if (!isText(pattern)) throw new Error(`${where}: patterns must be text`);
		new RegExp(pattern, "u");
	}
	// Without the known form of a reply, prose or half an answer would count as wrong.
	if (read.pattern === undefined && [expected].flat(Infinity).some((part) => typeof part === "string")) throw new Error(`${where}: an answer in text needs read.pattern`);
	const groups = new RegExp(`${read.pattern ?? "()"}|`, "u").exec("").length - 1;
	if (groups === 0) throw new Error(`${where}: read.pattern needs a group`);
	if (!/^\^.*\$$/su.test(read.all ? read.whole : (read.pattern ?? "^$"))) throw new Error(`${where}: the pattern must span the whole text, ^ to $`);
	// The way of reading must be able to give the kind of answer that is expected.
	const possible = read.all
		? Array.isArray(expected) && expected.every((item) => Array.isArray(item) && item.length === groups && item.every((part) => typeof part === "string"))
		: read.as === "number" ? typeof expected === "number"
			: read.pattern !== undefined ? isText(expected) && expected === expected.trim() : read.from !== "text";
	if (!possible) throw new Error(`${where}: read can never give the expected kind of answer`);
	if (read.pattern === undefined) return;
	const tail = (/\)((?:[^\\()[\]{}|?*+.^$]|\\[^\w\s])+)\$$/u.exec(read.all ? read.whole : read.pattern)?.[1] ?? "").replace(/\\(.)/gu, "$1");
	const answers = [expected].flat(Infinity).flatMap((part) => typeof part === "number" ? [String(part), ...[1, 2, 3].map((digits) => part.toFixed(digits))] : [String(part)]);
	const loose = [...NO_ANSWERS, ...answers.flatMap((answer) => errorsAround(answer, tail))].find((text) => givesAnswer(text, read, expected));
	if (loose !== undefined) throw new Error(`${where}: the pattern would take "${loose}" for an answer`);
}

/** Whether judging would take an answer, right or wrong, out of this text where the answer belongs. */
function givesAnswer(text, read, expected) {
	// An object at every level, also for a number: reading looks for own keys and accepts both.
	const place = (read.path ?? []).reduceRight((value, key) => ({ [key]: value }), text);
	const reply = read.from === "structured" ? { structuredContent: place }
		: { content: [{ type: "text", text: read.from === "json" ? JSON.stringify(place) : text }] };
	try { return sameKind(readAnswer(reply, read), expected, read.all); }
	catch { return false; }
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
		const { kind, value, source } = question.tolerance ?? {};
		if (kind !== "exact" && !(Object.hasOwn(MAX_TOLERANCE, kind ?? "") && typeof value === "number" && value > 0 && value <= MAX_TOLERANCE[kind])) {
			throw new Error(`${where}: tolerance must be exact, relative up to ${MAX_TOLERANCE.relative} or absolute up to ${MAX_TOLERANCE.absolute}`);
		}
		if (value > SOURCE_ABOVE && !isText(source)) throw new Error(`${where}: a tolerance above ${SOURCE_ABOVE} must say in tolerance.source where the server documents it`);
		assertComparable(question.expected, kind === "exact", where);
		if (kind === "relative" && [question.expected].flat(Infinity).includes(0)) throw new Error(`${where}: a relative tolerance cannot judge an expected 0`);
		if (kind === "absolute") assertAbsoluteFits(question.expected, value, where);
		validateRead(question.read, question.expected, where);
	}
	return file;
}

/** Match the whole text or throw. An alternation such as ^a|b$ must not get by with a part. */
function matchWhole(pattern, text) {
	const match = new RegExp(pattern, "u").exec(text);
	if (match?.[0].length !== text.length) throw new Error("the reply does not have the known form");
	return match;
}

function follow(value, path) {
	for (const key of path) {
		if (value === null || typeof value !== "object" || !Object.hasOwn(value, key)) return undefined;
		value = value[key];
	}
	return value;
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
	if (read.declined) {
		const said = follow(value, read.declined.path);
		if (typeof said === "string" && new RegExp(read.declined.pattern, "u").test(said)) throw new Error("the server says that it has no answer");
	}
	value = follow(value, read.path ?? []);
	if (value === undefined || value === null) throw new Error("the reply holds no value there");
	if (typeof value === "string") value = value.trim();
	if (value === "") throw new Error("the reply is blank");
	if (read.pattern) {
		if (typeof value !== "string") throw new Error("the reply is not text there");
		if (read.all) {
			matchWhole(read.whole, value);
			return [...value.matchAll(new RegExp(read.pattern, "gu"))].map((match) => match.slice(1));
		}
		value = matchWhole(read.pattern, value)[1];
		if (value === undefined) throw new Error("the reply does not have the known form");
	}
	if (read.as === "number" && typeof value !== "number") {
		if (typeof value !== "string" || !NUMBER.test(value)) throw new Error("the reply is not a number there");
		value = Number(value);
	}
	return value;
}

/**
 * Whether an answer is of the expected kind at all. true is not 1, "14" is not 14, and
 * a list must have the expected shape. Only a list of matches may be longer or shorter.
 */
export function sameKind(answer, expected, anyLength = false) {
	if (Array.isArray(expected)) {
		return Array.isArray(answer) && (anyLength || answer.length === expected.length)
			&& answer.every((item, i) => sameKind(item, expected[Math.min(i, expected.length - 1)]));
	}
	return typeof answer === typeof expected && (typeof answer !== "number" || Number.isFinite(answer));
}

/** Compare one answer with the expected one. */
export function matches(answer, expected, tolerance) {
	if (!sameKind(answer, expected)) return false;
	if (Array.isArray(expected)) {
		return answer.length === expected.length && expected.every((item, i) => matches(answer[i], item, tolerance));
	}
	if (tolerance.kind === "exact") return answer === expected;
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
	if (!sameKind(answer, question.expected, question.read.all)) return { verdict: "no answer", note: "the reply holds another kind of value", answer, ...reply };
	return { verdict: matches(answer, question.expected, question.tolerance) ? "right" : "wrong", answer, ...reply };
}

/** `asked` leaves out what was thrown out or never put to a running server. */
export function countVerdicts(results) {
	const totals = Object.fromEntries(VERDICTS.map((verdict) => [verdict, results.filter((result) => result.verdict === verdict).length]));
	return { ...totals, asked: totals.right + totals.wrong + totals["no answer"] };
}

/** What the image must say about itself in its LABEL correctness.package. */
export const packageLabel = (file) => `${file.registry}:${file.package}@${file.version}`;

export function assertImageId(image) {
	if (!/^sha256:[0-9a-f]{64}$/.test(image)) throw new Error("the image must be a full ID: sha256: and 64 hex digits");
}

// The docker client would copy proxy settings from its configuration into the container.
const NO_PROXY = ["HTTP_PROXY", "HTTPS_PROXY", "FTP_PROXY", "ALL_PROXY", "NO_PROXY"]
	.flatMap((name) => ["--env", `${name}=`, "--env", `${name.toLowerCase()}=`]);

/**
 * Arguments for `docker` that run one image without a network, extra rights or a
 * writable disk. The image must be a full local ID, so the tested bytes are fixed.
 */
export function dockerRunArgs(imageId, { name = `correctness-exam-${randomUUID()}`, command = [] } = {}) {
	assertImageId(imageId);
	if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/.test(name)) throw new Error("invalid container name");
	return [
		"run", "-i", "--rm", "--init", "--pull", "never", "--name", name,
		"--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
		"--read-only", "--tmpfs", "/tmp", "--env", "HOME=/tmp", ...NO_PROXY, "--user", "65534:65534",
		"--log-driver", "none", "--memory", "1g", "--memory-swap", "1g", "--cpus", "1", "--pids-limit", "256",
		imageId, ...command,
	];
}
