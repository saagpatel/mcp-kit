# Correctness exam

Does a tool server give right answers? This example puts a file of questions with
known answers to one stdio MCP server and writes one result per question. It is
not part of the npm package.

```sh
# A server you do not trust: only from a prepared local image, by full ID.
node examples/correctness-exam/run.mjs --questions questions.json --out results.json --image sha256:<64 hex digits>

# Your own code: runs directly on this machine, with your environment.
node examples/correctness-exam/run.mjs --questions examples/correctness-exam/homemade-questions.json \
	--out results.json -- node examples/correctness-exam/homemade-server.mjs
```

With `--image`, each question gets a new container: no network, no extra rights, a
read-only disk except `/tmp` and any volume that the image declares, and limits on
memory, processor and processes. The `docker` client sees your environment; the
server does not. The image must carry the label `correctness.package`, for example
`npm:some-server@1.2.3`, and the label must match the questions file.

The tests check these arguments with a stand-in for `docker`. To see for yourself
that a container has no way out, build the `Dockerfile` here and run
`network-questions.json` against it. Then start the same image with a network and
ask again: it must now say that it can reach the outside. Without that second step,
a machine that is offline would pass too.

## Verdicts

| Verdict | Meaning | Counts as asked |
|---|---|---|
| right | The answer matches within the stated tolerance. | yes |
| wrong | The server gave a readable answer that does not match. | yes |
| no answer | The server started but reported an error, stopped, took too long, or gave a reply that the question cannot read, such as text where a number belongs. | yes |
| thrown out | The server's own rule is fair, or the question is unclear. It is never sent. | no |
| not tested | The server did not get ready, or its tool list lacks the tool. | no |

A wrong verdict is a reason to check by hand. It is not proof of a fault: the
question can be wrong too.

## Questions file

See `homemade-questions.json`. Each question names the tool, its arguments, where
the answer is in the reply (`read`), the expected answer, a tolerance, the
documented rule it rests on, and two different sources for the expected answer.
The runner checks that two sources are named. It cannot check that they are
independent. That is the author's job.

`read.from` is `structured` (the structured content), `json` (JSON in the text) or
`text`. `path` walks into the value. `pattern` takes the first group of a regular
expression that spans the whole text, or with `all` every group of every match. `as: "number"` reads text as
a number.

Tolerances are `exact`, `relative` (at most 1e-6) or `absolute` (at most 0.01, and
at most a hundredth of the expected number).

The exit code is 0 when the exam ran, whatever the verdicts, 2 for bad input, 3
when no question counts as asked, and 4 when a container could not be removed.
