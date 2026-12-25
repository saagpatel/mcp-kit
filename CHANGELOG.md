# Changelog

## 0.3.0 (unreleased)

- `probeStdioServer` accepts `collectCallOutcomes: true`. It keeps the raw reply
  of a tool call that reports an error, and does not stop at the first failure.
- `probeStdioServer` accepts an `AbortSignal` as `signal`. Aborting ends the server
  process.
- `probeStdioServer` starts each server in its own process group and signals the whole
  group, so a server behind `sh -c` ends too. A process that outlives the server, for
  example because it ignores SIGTERM, is not ended, but no longer keeps the probing
  program from ending. Ctrl-C in a terminal no longer reaches the server directly: when
  it ends the probing program at once, the server only sees that its input closes.
- `probeStdioServer` answers a server's `ping`, refuses its other requests, and no
  longer takes them for replies. A reply that comes after its timeout is ignored.
- New example, not part of the npm package: `examples/correctness-exam`.

## 0.2.1

- Verification without an independent publisher key fails closed. This began in
  0.2.0, which is already on npm. Callers must pass `--trusted-pub` or
  `trustedPubPath`.
- No code change from 0.2.0. This is the first release published from GitHub
  with npm trusted publishing and provenance.

## 0.2.0

- **Breaking for callers that verified without a pin.** Supply an independently
  trusted publisher key with `--trusted-pub` for `mcp-kit-sign verify` and
  `verify-pinned`, or with `trustedPubPath` for `verifyManifest`.
- Verification rejects paths that alias the bundled public key, including
  symlinks and hard links. It compares the bundled key with the publisher pin
  before checking the manifest signature.

## 0.1.0

- Initial release with Ed25519 manifest signing, HTTP and stdio probes, version
  parity checks, Worker helpers, and a Wrangler smoke harness.
