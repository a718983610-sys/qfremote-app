# K2 prep (isolated wiring contracts, 2026-12-12)
Not real-backend wiring and NOT K2 PASS evidence. Each module is the
contract the real transport/engine must satisfy; injection points are
where staging/test-account wiring plugs in (K2.md items 1-5, 7).
guard.mjs refuses production/non-isolated endpoints.
Run: node --test qa/k2-prep/k2.test.mjs
Aligned with server/k2-wiring on ci/parent-k2-real-20261212 (integration4
base): snapshot.mjs frame contract, snapshot-tdz.test.mjs,
alignment.test.mjs (cross-surface pins; X2R4-FIX aligns ordinary 2+2 and Pro UNLIMITED with the current candidate),
STAGING-INJECTION.md (injection points + staging checklist).
Run all: node --test qa/k2-prep/*.test.mjs
