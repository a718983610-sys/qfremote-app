# Historical browser control-transport fixture

The adjacent spec is preserved for audit, not active QFRemote 3.0 coverage.
It exercises a retired Web console socket and expects callable private helpers
that are no longer installed. Its original module location was
`server/webapp/tests/control-node-evidence.spec.mjs`. Do not run it against a
3.0 candidate or use its old assumptions to enable a fallback.

Current offline coverage checks the native QFCore directory/account boundary,
identity-change races, retry and denied access, and asserts that the retired
helpers are absent. Separate historical Windows snapshots are not release
evidence for the 3.0 product.
