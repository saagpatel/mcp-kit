import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const folder = new URL("../.github/workflows/", import.meta.url);

/**
 * Every `run` value of a workflow with the shell that it gets: from its step, else from the
 * defaults of its job, else from those of the workflow. Reads only the layout used here,
 * two spaces per level; the test below fails when it finds fewer steps than there are.
 */
function runSteps(text) {
	const steps = [];
	const shells = { workflow: undefined, job: undefined };
	let step;
	let inDefaults;
	let inRun = false;
	for (const line of text.split("\n")) {
		const indent = line.search(/\S/);
		if (indent === -1) continue;
		if (inRun && indent > 8) { step.run += `\n${line}`; continue; }
		inRun = false;
		if (line.trim().startsWith("#")) continue;
		if (indent === 0) inDefaults = line.startsWith("defaults:") ? "workflow" : undefined;
		if (indent === 2 && inDefaults !== "workflow") [shells.job, step, inDefaults] = [{}, undefined, undefined];
		if (indent === 4) inDefaults = line.trim() === "defaults:" ? "job" : inDefaults === "workflow" ? inDefaults : undefined;
		const shell = /^\s+shell:\s*(.+?)\s*(?:#.*)?$/.exec(line)?.[1];
		if (shell && inDefaults === "workflow") shells.workflow = shell;
		else if (shell && inDefaults === "job") shells.job.shell = shell;
		if (/^ {6}- /.test(line)) steps.push(step = { job: shells.job });
		const run = /^(?: {6}- | {8})run:\s*(.*)$/.exec(line);
		if (run && step) [step.run, inRun] = [/^[|>][+-]?$/.test(run[1]) ? "" : run[1], true];
		else if (shell && step && /^ {8}\S|^ {6}- /.test(line)) step.shell = shell;
	}
	return steps.filter(({ run }) => run !== undefined).map(({ run, shell, job }) => ({ run, shell: shell ?? job?.shell ?? shells.workflow }));
}

const hasPipe = (run) => run.split("\n").some((line) => line.replace(/(^|\s)#.*$/, "").replaceAll("||", "").includes("|"));

test("the shell of a step comes from the step, then its job, then the workflow", () => {
	const flow = (top, job, step) => `on: push # a | b
${top ? `defaults:\n  run:\n    shell: ${top}\n` : ""}jobs:
  other:
    defaults:
      run:
        shell: zsh
    steps:
      - run: echo other
  one:
${job ? `    defaults:\n      run:\n        shell: ${job}\n` : ""}    steps:
      - name: a | b
        run: |
          echo shell: none
          a | b
${step ? `        shell: ${step}\n` : ""}      - run: c || d # | e
`;
	for (const [given, expected] of [
		[[], [undefined, undefined]], [["bash"], ["bash", "bash"]], [["bash", "sh"], ["sh", "sh"]],
		[["bash", "sh", "pwsh"], ["pwsh", "sh"]], [[undefined, "bash"], ["bash", "bash"]],
	]) {
		const steps = runSteps(flow(...given));
		assert.deepEqual(steps.map(({ shell }) => shell), ["zsh", ...expected], String(given));
		assert.deepEqual(steps.map(({ run }) => hasPipe(run)), [false, true, false]);
	}
});

// Without `shell: bash`, GitHub runs `bash -e`, and a pipe hides that its first command failed.
test("a step with a pipe stops when any command in the pipe fails", () => {
	const piped = [];
	for (const name of readdirSync(folder).filter((file) => /\.ya?ml$/.test(file))) {
		const text = readFileSync(new URL(name, folder), "utf8");
		const steps = runSteps(text);
		assert.equal(steps.length, text.match(/^ *(?:- )?run: *\S/gm).length, `${name}: a step was not read`);
		for (const { run, shell } of steps.filter((step) => hasPipe(step.run))) {
			piped.push(run);
			assert.equal(shell, "bash", `${name}: ${run}`);
		}
	}
	assert.ok(piped.some((run) => /sha256sum .*\| tee supply-chain\/SHA256SUMS/.test(run)), "the checksum step was not found");
});
