#!/usr/bin/env node
// Our own tiny MCP server for testing the exam runner. It has one planted wrong
// answer: is_leap_year forgets that 1900 was not a leap year.
import { connect } from "node:net";
import { createInterface } from "node:readline";

const text = (value) => ({ content: [{ type: "text", text: value }] });
const TOOLS = {
	is_leap_year: ({ year }) => ({ structuredContent: { leap: year % 4 === 0 }, ...text(String(year % 4 === 0)) }),
	divide: ({ a, b }) => (b === 0 ? { ...text("division by zero"), isError: true } : text(`result: ${a / b}`)),
	hang: () => new Promise(() => {}),
	crash: () => process.exit(1),
	// Says whether an address outside this machine answers. Must be false in the container.
	outside_reachable: () => new Promise((resolve) => {
		const socket = connect({ host: "1.1.1.1", port: 443, timeout: 5000 });
		const done = (reachable) => { socket.destroy(); resolve({ structuredContent: { reachable }, ...text(String(reachable)) }); };
		socket.once("connect", () => done(true)).once("error", () => done(false)).once("timeout", () => done(false));
	}),
};

createInterface({ input: process.stdin }).on("line", async (line) => {
	if (!line.trim()) return;
	const { id, method, params } = JSON.parse(line);
	if (id === undefined) return;
	let result;
	if (method === "initialize") {
		result = { protocolVersion: params.protocolVersion, serverInfo: { name: "homemade", version: "1.0.0" }, capabilities: { tools: {} } };
	} else if (method === "tools/list") {
		result = { tools: Object.keys(TOOLS).map((name) => ({ name, inputSchema: { type: "object" } })) };
	} else if (method === "tools/call" && Object.hasOwn(TOOLS, params.name)) {
		result = await TOOLS[params.name](params.arguments);
	}
	const reply = result ? { result } : { error: { code: -32601, message: "unknown method or tool" } };
	process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...reply })}\n`);
});
