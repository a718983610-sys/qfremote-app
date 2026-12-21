# Candidate CI and release-line protection (proposal; no policy change applied)

Candidate verification runs on pushes/PRs to 3.0 and ci/parent-integration10-20261213 or an explicit manual run. No path filters. PRs test the synthetic merge SHA, not the topic SHA. Never substitute that run for a different merged/rebased release commit. All seven named dependency jobs must succeed within the same run; the final job fails on missing, skipped or cancelled jobs. Isolated Actions pass ≠ external X2/D3/W5 GO. Do not enable required checks until observed on real authorized runs. Existing production triggers are unchanged.

Proposed rules scoped to the two named branches: PR required, at least one independent approval; dismiss stale approvals and require approval after latest non-author push; require code-owner review for workflows and release checks, resolution of outstanding comments, up-to-date head or merge queue (add merge_group trigger before enabling a queue), block force pushes/deletion; trusted GitHub Actions App status candidate-matrix must succeed. Disable general bypass; narrowly restrict emergency bypass, ticket, identity, SHA, reason, retrospective independent audit. Test on isolated protected test refs first (missing, stale, skipped, refusal); read back active rules and enforcement after owner approval. No rule was applied by this patch.

## Windows acceptance: independent inputs

The Windows job only runs a presentation test and checks an external attestation. It does **not** download or run an installer. A green check verifies reported outcomes and identities, not the contents of a lab run or release approval.

For each exact candidate, the independent reviewer must first inspect the sealed installer, BOM and five raw outputs from isolated clean installation, upgrade from the approved prior release, uninstallation (including residue checks), cross-account UAC and rollback. Confirm each is for that same checkout and installer, and retain the original files under separate access controls. Configure the following non-secret Actions variables **outside** the repository:

- `QFR_WINDOWS_ACCEPTANCE_JSON`: compact JSON, at most 8192 UTF-8 bytes. Exact top-level keys: `candidate_sha` (full lowercase 40-hex Git commit), `installer_sha256`, `bom_sha256`, `cases`. The latter has exactly `install`, `upgrade`, `uninstall`, `cross_account_uac`, `rollback`. Each case has exactly `result` (literal string `PASS`) and `raw_receipt_sha256`. Use a distinct, nonempty original for each case. No raw logs, account data or secrets belong in these settings.
- `QFR_WINDOWS_ACCEPTANCE_PIN`: independently approved SHA-256 of the **exact UTF-8 bytes** of that JSON, without normalization, whitespace edits or a new trailing newline. Do not compute this value in the candidate workflow.
- **New rollout prerequisite**: `QFR_WINDOWS_INSTALLER_SHA256`, supplied independently by the build custodian from the actual sealed installer for this candidate, not copied from the acceptance JSON. All SHA-256 values are full lowercase 64-hex strings. An absent setting, stale commit, mismatched pin, duplicate key, unknown field, blank/zero identity, missing or non-PASS case blocks the job. The candidate check intentionally stays red until genuine matching evidence exists. Older three-case records need independent review of the two new runs and new approval of the full record; do not reuse receipt hashes or fabricate outcomes.

For PRs the tested merge commit must equal the checkout and the attested SHA. A rebase, repackage or signature that changes the commit or installer bytes requires a new matching review; do not reuse an unsigned receipt for different signed bytes. Repository variables do not prove reviewer independence: restrict their writers separately and retain a review trail. No trigger, permission, approval, production setting or branch rule is changed here.

## Offline frozen release verification

Before shipping, a separate release custodian mounts the sealed artifacts and source receipts read-only and checks out the exact frozen SHA in a clean tree. Supply the same independently reviewed `QFR_WINDOWS_ACCEPTANCE_JSON` and `QFR_WINDOWS_ACCEPTANCE_PIN` in the offline process environment. The signed official manifest must identify that commit by `candidate_sha`. Use existing files only (append `--portable <original-ZIP-path>` when applicable):

```sh
python3 tools/release/verify_frozen_release.py \
  --sha <40hex> --manifest <signed-release.json> \
  --windows <original-EXE-path> --android <original-APK-path> \
  --windows-bom <sealed-BOM-path> \
  --windows-install-receipt <original-install-output> \
  --windows-cross-account-uac-receipt <original-UAC-output> \
  --windows-upgrade-receipt <original-upgrade-output> \
  --windows-uninstall-receipt <original-uninstall-output> \
  --windows-rollback-receipt <original-rollback-output>
```

The existing byte count, digest, HTTPS URL and pinned-key signature checks still run. The independent offline installer digest comes from the staged EXE bytes verified against that signed manifest, not a duplicate environment entry. The verifier also hashes the BOM and all five raw outputs directly against the externally pinned record. Missing or changed bytes fail. No receipt or approval is created.

This does not replace platform signature checks, independent provenance and raw-log review, actual installation/upgrade/uninstallation/UAC/rollback, Apple testing, deployed-download collection or GO. Never replace the live 2.4.4 manifest with placeholders.
