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

With `--image`, the container gets no network, no extra rights, no writable disk
except `/tmp`, and limits on memory, processor and processes. The `docker` client
sees your environment; the server does not.

## Verdicts

| Verdict | Meaning | Counts as asked |
|---|---|---|
| right | The answer matches within the stated tolerance. | yes |
| wrong | The server gave a readable answer that does not match. | yes |
| no answer | The server started but reported an error, stopped, took too long, or gave a reply that the question cannot read. | yes |
| thrown out | The server's own rule is fair, or the question is unclear. It is never sent. | no |
| not tested | The server did not start, or does not list the tool. | no |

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
expression, or with `all` every group of every match. `as: "number"` reads text as
a number.

Tolerances are `exact`, `relative` (at most 1e-6) or `absolute` (at most 0.01).

The exit code is 0 when the exam ran, whatever the verdicts, 2 for bad input, and
3 when no question reached a running server.
