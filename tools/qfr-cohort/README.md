# Local offline Web/server cohort checks

In a committed candidate checkout, run `bash tools/qfr-cohort/check-readonly-candidates.sh`.
It builds in a disposable local checkout, compares repeat archives, independently verifies
the pair, and exercises rejection. It never infers a production release state. The only
service start is the existing standalone smoke test on loopback. Requires Git, Python 3,
Bash, Node.js, and Linux zip/unzip and coreutils.

Use `python3 tools/qfr-cohort/verify-readonly-pair.py --help` for received archives.
For real intake, supply both archive digests and the full candidate commit from the
independent approval record, not from the incoming bundle. A successful check only
establishes artifact provenance. It does not grant authority or run any server.

In the regression command only, sample digests are computed from the local artifacts.
There is no publishing, runtime provisioning, or production configuration change.

## Four-client clipboard receipt regression (local fixtures)

Run `bash tools/qfr-cohort/check-client-receipts.sh /absolute/new-log-directory`
from a candidate with no tracked modifications. Prepare offline dependencies first:
Node.js and Playwright/Chromium (set `CHROMIUM` to use a local installed binary),
cached Flutter packages, and a local Swift compiler (`SWIFTC` optional).
`QFR_OFFLINE_FLUTTER` can select an executable wrapper for an existing offline
Flutter SDK; it must accept the normal `flutter test --no-pub` arguments.
A failing or missing lane yields a nonzero exit but other lanes are still checked.
Reports record the exact source commit. An offline PASS is not a real authority,
OS clipboard, desktop, or iPhone/iPad end-to-end result.

The known legacy-transport check for the allow-listed Web candidate includes SVG
and alternate HTML extensions as well as HTML, CSS and JS. Duplicate ZIP member
names make the inspection ambiguous and are rejected. The Android APK audit
also inspects packaged SVG. These are local artifact checks, not runtime traffic,
installation, signing, or a repository-wide removal certificate.

When the exact-source ordinary Android entry check refuses a candidate, the CI
job remains failed before Java/Flutter setup. Its separate
`android-ordinary-entry-blocked-<revision>` artifact contains only the checker JSON.
It is evidence of a blocked source preflight and never an APK, build approval,
or device receipt. The independently named lab workflow is unaffected.
