# Changelog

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
