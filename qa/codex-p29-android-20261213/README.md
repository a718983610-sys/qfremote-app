# P29 and Android task receipts

Task QFR-300-CODEX-P29-ANDROID-20261213-001.
Base 14cb8a52a77d62977cb70edc9c478bcfc672ded5.
Supplied P29 patch SHA-256 64e8d28da6a2d81d1c05e0ba8b8dee338ebc0d249b7921e3822bf0a483087433.

P29 source was applied from the supplied 7f87309 patch without product changes.
node server/gateway/tests/run.mjs used P29_OUT outside the repository and passed 38 cases / 381 assertions.
CLI first ran from the repository root and timed out because it launches src/cli.mjs relative to cwd. The retry from server/gateway passed 13 assertions. Both receipts are retained.
P29_INT_OUT was outside the repository. The additive integration suite passed 13 cases / 81 assertions.
The historical joint script was not supplied. tests/joint-contract.mjs is an explicitly identified additive contract check for J01–J07. It passed 7 checks after its fixture provisioning was corrected. The initial setup failure is retained.
fixture-smoke.log ran the actual embedded watchdog JS in headless Chromium against the updated fixture DOM. It is separate from native Android emulator verification.
Flutter is not installed in this local executor. The screenshot workflow runs analysis and targeted Dart tests, then builds and tests in the emulator.

Commands and outcomes correspond to these source files. Later CI results are recorded in the task delivery report.

| File | SHA-256 |
|---|---|
| server/gateway/README.md | a1aeb6fbdf228cde20bf01eadf073ccbdcf26162f7ce365f22228026f1834c1c |
| server/gateway/docs/ADAPTER-CONTRACT.md | db57fe810af8e9006a1f9e412e3e1bb9df23395ed3898b439ff871d100dfc04e |
| server/gateway/docs/DESIGN.md | 4cce4cfd8220c432cadb20ec8005fe38cb8a504b448622f19ffdb96acd249abc |
| server/gateway/docs/PE1-GAPD-INTEGRATION.md | a5a5558f21e4e82689d49ba0a0c9ce4e19e341c04dae319e8366d8401d92e542 |
| server/gateway/docs/QUESTIONS-AND-INTEGRATION-GATES.md | aec2419434aa0d9f02e37236f7f2960ddafe6e2cf6776dbd4eeb0e1d7089c849 |
| server/gateway/package.json | a17c57378d29edf233765dfa3c497db6cf869325c1a7e465764f4ef79d9e65f5 |
| server/gateway/src/bridge-adapter.mjs | 24735eafb89f65c825b097269520e59b8ea9356a5f52ccc5ae8913dd0459f0d7 |
| server/gateway/src/causal-chain.mjs | ef0bf1309b6549a05f8035fddf9e86cdd303ecbd00f81c325b935767c881946a |
| server/gateway/src/cli.mjs | cfc79bdf751267638621104e3fe8514e7e837da3a24267ee86ed5f3dc3f0502c |
| server/gateway/src/gateway.mjs | 1d290d367b589185c2fa3283ede945412e5aa22a915c1d5607862fd3fd366db7 |
| server/gateway/src/http.mjs | aa20d387e1331dd591502e101ccd26aed2cf0e94634a4a1350021c6a850e893a |
| server/gateway/src/pe1-adapter.mjs | 17254671e94ddef291ebdb6981acbbec853de3b030f593dd4817a47e081e0fb7 |
| server/gateway/src/storage.mjs | 7731f84bb6c0da8ef1decf2f17e406875a7cb69f35d5511ba23cffa12385f9ce |
| server/gateway/src/synthetic-adapter.mjs | 39b7ee0523409c21d9bab86df33e45e9f03fbb9eb93713b38ecbe096fb677f9a |
| server/gateway/tests/cli-smoke.mjs | cdafa9cc5243631ed20dd23a9a6a9bb109703e164294249e320c3d84727d7940 |
| server/gateway/tests/integration-p29.mjs | eeb70315bd545d94b1427ab83266df4feb668544b39c631f0562ff95e9a047ec |
| server/gateway/tests/joint-contract.mjs | 4a97cf9bddf85b9d5348596bb5af4b72e0de344181b19f02e8978ae7dfedf810 |
| server/gateway/tests/run.mjs | 6f2f38c2e0d3f57bb91fe55ee0f9bbef110570f0bc726bdfff924c5f59646c18 |
