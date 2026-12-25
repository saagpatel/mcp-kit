#!/usr/bin/env node
// Put a questions file to one stdio MCP server and write one result per question.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { probeStdioServer } from "../../lib/stdio-probe.mjs";
import { countVerdicts, dockerRunArgs, judge, validateQuestions } from "./exam.mjs";

const USAGE = "usage: run.mjs --questions FILE --out FILE [--timeout-ms N] (--image sha256:ID | -- COMMAND [ARG...])";

/** Remove a container that outlived its client, for example one stuck in a loop. */
async function removeContainer(name) {
	try { await promisify(execFile)("docker", ["rm", "--force", name], { timeout: 30_000 }); }
	catch (error) {
		if (!/no such container/i.test(error.stderr ?? "")) console.error(`could not remove container ${name}: ${error.message}`);
	}
}

/**
 * Every question gets its own server process, so a hang or crash cannot spoil the
 * next one. `image` runs in a container without a network. `command` runs right
 * here with your environment: use it only for code you trust.
 */
export async function runExam(file, { image, command, timeoutMs = 30_000 }) {
	validateQuestions(file);
	if (Boolean(image) === Boolean(command?.length)) throw new Error("give either an image or a command");
	let reported = null;
	const ask = async (question) => {
		if (question.thrown_out) return { verdict: "thrown out", note: question.thrown_out, raw_reply: null };
		const name = `correctness-exam-${randomUUID()}`;
		const [program, args] = image ? ["docker", dockerRunArgs(image, { name })] : [command[0], command.slice(1)];
		try {
			const session = await probeStdioServer(program, args, {
				requireReadOnly: false, collectCallOutcomes: true, timeoutMs,
				calls: [{ name: question.tool, arguments: question.arguments }],
			});
			reported ??= { name: session.serverInfo.name ?? null, version: session.serverInfo.version ?? null };
			if (!session.tools.some((tool) => tool?.name === question.tool)) {
				return { verdict: "not tested", note: `the server does not list the tool ${question.tool}`, raw_reply: null };
			}
			return judge(question, session.callOutcomes[0]);
		} catch (error) {
			// probeStdioServer only throws here when the server did not start.
			return { verdict: "not tested", note: `the server did not start: ${error.message}`, raw_reply: null };
		} finally {
			if (image) await removeContainer(name);
		}
	};
	const results = [];
	for (const question of file.questions) {
		results.push({
			id: question.id, server: file.server, version: file.version, tool: question.tool, arguments: question.arguments,
			expected: question.expected ?? null, tolerance: question.tolerance ?? null,
			sources: question.sources ?? [], rule: question.rule, ...await ask(question),
		});
	}
	return {
		schema: "correctness-results/1",
		server: file.server, registry: file.registry, package: file.package, version: file.version,
		reported_by_server: reported,
		run: { finished_at: new Date().toISOString(), image: image ?? null, network: image ? "none" : "not restricted" },
		totals: countVerdicts(results), results,
	};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		const { values, positionals } = parseArgs({
			allowPositionals: true,
			options: { questions: { type: "string" }, out: { type: "string" }, image: { type: "string" }, "timeout-ms": { type: "string", default: "30000" } },
		});
		const timeoutMs = Number(values["timeout-ms"]);
		if (!values.questions || !values.out || !Number.isInteger(timeoutMs) || timeoutMs <= 0) throw new Error(USAGE);
		const file = JSON.parse(await readFile(values.questions, "utf8"));
		const report = await runExam(file, { image: values.image, command: positionals, timeoutMs });
		await writeFile(values.out, `${JSON.stringify(report, null, 2)}\n`);
		console.log(`${report.package} ${report.version}: ${JSON.stringify(report.totals)}`);
		if (report.totals.asked === 0) process.exitCode = 3;
	} catch (error) {
		console.error(error.message);
		process.exitCode = 2;
	}
}
