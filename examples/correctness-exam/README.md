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
server does not. Proxy settings that the client would copy into the container are set
to empty. The image must carry the label `correctness.package`, for example
`npm:some-server@1.2.3`, and the label must match the questions file.

The tests check these arguments with a stand-in for `docker`. To see that a container has
no way out, build the `Dockerfile` here and run `network-questions.json` against it. Then
start the same image with a network and ask again: it must now reach the outside. Without
that second step, a machine that is offline would pass too.

## Verdicts

| Verdict | Meaning | Counts as asked |
|---|---|---|
| right | The answer matches within the stated tolerance. | yes |
| wrong | The server gave an answer in exactly the known form, with another value. | yes |
| no answer | The server started but reported an error, stopped, took too long, or replied in another form than the known one: blank, prose, cut off, or text where a number belongs. | yes |
| thrown out | The server's own rule is fair, or the question is unclear. It is never sent. | no |
| not tested | The server did not get ready, or its tool list lacks the tool. | no |

The first reply to a call counts. What a server writes after it, or a crash after it, isn't
judged. A line that is not JSON, or a reply with an id that was never used, makes it "no
answer" when it comes before the answer. A late reply to a call that already timed out is
ignored.

A wrong verdict is a reason to check by hand. It is not proof of a fault: the
question can be wrong too.

Each result repeats what was asked: the arguments, the expected answer, the tolerance, the
sources, the rule and `read`, the way the answer was taken out of the reply. So a later
change of the questions file can be noticed.

## Questions file

See `homemade-questions.json`. Each question names the tool, its arguments, where
the answer is in the reply (`read`), the expected answer, a tolerance, the
documented rule it rests on, and two different sources for the expected answer.
The runner checks that two sources are named. It cannot check that they are
independent. That is the author's job.

`read.from` is `structured` (the structured content), `json` (JSON in the text) or
`text`. `path` walks into the value.

- `pattern` is the known form of a text answer, spanning the whole text. Its first group
  is the answer. Text answers need one: prose or half a date is "no answer", not "wrong".
  A pattern that would take "Error: service unavailable" for an answer is refused, and so
  is one that finds the expected answer inside an error, such as "Error 14: service
  unavailable". The check tries a few made-up error texts. A loose rule can still pass, so
  keep patterns narrow. A pattern with many nested repeats can make the check slow.
- `all` takes every group of every match. It needs `whole`, the form of the whole reply.
  `pattern` must match every item that `whole` allows. An item that it misses would be
  left out without a word, and the answer could count as wrong.
- `as: "number"` reads text as a number.
- `declined`: the `path` and `pattern` with which a server says that it has no answer.
  Only for `structured` and `json`.

Tolerances are `exact`, `relative` (at most 1e-6) or `absolute` (at most 0.05, and
at most a hundredth of the expected number). A tolerance above 0.01
needs `tolerance.source`: where the server documents that precision.

The exit code is 0 when the exam ran, whatever the verdicts, 2 for bad input, 3
when no question counts as asked, and 4 when a container could not be removed.

Interrupting the runner (Ctrl-C) ends the current question and its process or container,
and writes no results. A second interrupt exits at once and names a container that may
still be there. Both exit with code 130.
