"""Test-sign a validated CI build under its own ID. No release keystore accepted."""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[2]
BRANCH = 'refs/heads/ci/qfr30-android-20261224'
PACKAGE = 'com.qfremote.android.candidate'
LAUNCHER = 'com.qfremote.android.MainActivityStandard'
IDENTITY_DIAGNOSTIC = ROOT / 'field-android-diagnostic.json'


def inspect_identity(badging):
    """Return expected/actual identity fields and every mismatch.

    A failed identity check must identify the field that differs without
    opening the gate or echoing the complete APK manifest into logs.
    """
    version = json.loads((ROOT / 'version.json').read_text(encoding='utf-8'))
    expected = {
        'packageName': PACKAGE,
        'versionCode': str(version['build']),
        'versionName': f"{version['version']}-candidate",
        'launchableActivities': [LAUNCHER],
        'debuggable': False,
    }
    package_line = re.compile(
        r"^package: name='([^']*)' versionCode='([^']*)' versionName='([^']*)'", re.M)
    anchored = package_line.match(badging)
    located = anchored or package_line.search(badging)
    package = located.groups() if located else (None, None, None)
    actual = {
        'packageName': package[0],
        'versionCode': package[1],
        'versionName': package[2],
        'launchableActivities': re.findall(
            r"^launchable-activity: name='([^']*)'", badging, re.M),
        'debuggable': 'application-debuggable' in badging,
    }
    issues = []
    if anchored is None:
        issues.append({
            'field': 'badgingPrefix',
            'expected': 'package line at start of aapt badging output',
            'actual': 'prefix missing or package line not first',
        })
    for field in ('packageName', 'versionCode', 'versionName', 'debuggable'):
        if actual[field] != expected[field]:
            issues.append({
                'field': field,
                'expected': expected[field],
                'actual': actual[field],
            })
    if LAUNCHER not in actual['launchableActivities']:
        issues.append({
            'field': 'launchableActivities',
            'expected': expected['launchableActivities'],
            'actual': actual['launchableActivities'],
        })
    return expected, actual, issues


def check_manifest(badging):
    expected, actual, issues = inspect_identity(badging)
    if issues:
        details = '; '.join(
            f"{issue['field']}: expected {issue['expected']!r}, actual {issue['actual']!r}"
            for issue in issues)
        error = ValueError('APK identity mismatch (' + details + ')')
        error.code = 'FIELD_CANDIDATE_IDENTITY_MISMATCH'
        error.fields = issues
        error.diagnostic = {
            'code': error.code,
            'expected': expected,
            'actual': actual,
            'fields': issues,
        }
        raise error


def check_provenance(report, commit, unsigned_hash):
    if not re.fullmatch('[a-f0-9]{40}', commit):
        raise ValueError('Expected exact Git revision')
    expected = dict(commit=commit, sha256_compare='full', variables_provisioned='yes',
                    apk_extracted_all_verified='yes', artifact_sha256=unsigned_hash)
    for key, value in expected.items():
        rows = [row for row in report.splitlines() if row.startswith(key + '=')]
        if rows != [key + '=' + value]:
            raise ValueError(f'Android build provenance mismatch: {key}')


def check_verification(verification, cert):
    rows = verification.splitlines()
    if not (re.fullmatch('[a-f0-9]{64}', cert) and 'Number of signers: 1' in rows
            and 'Verified using v2 scheme (APK Signature Scheme v2): true' in rows
            and f'Signer #1 certificate SHA-256 digest: {cert}' in rows):
        raise ValueError('APK does not verify with the expected ephemeral signer')


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    # A diagnostic from an earlier local run is never evidence for this run.
    IDENTITY_DIAGNOSTIC.unlink(missing_ok=True)
    if (os.environ.get('GITHUB_REF') != BRANCH or os.environ.get('GITHUB_EVENT_NAME') != 'push'
            or os.environ.get('GITHUB_REPOSITORY') != 'a718983610-sys/qfremote-app'):
        raise ValueError('Field test signing is restricted to the dedicated CI branch')
    commit = os.environ['GITHUB_SHA']
    if subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip() != commit:
        raise ValueError('Candidate checkout changed')
    dist = ROOT / 'dist-android'
    output = ROOT / 'field-android'
    apk, = dist.glob('*.apk')
    report = (dist / 'BUILD_PROVENANCE.txt').read_text()
    check_provenance(report, commit, sha(apk))
    sdk = Path(os.environ['ANDROID_HOME']) / 'build-tools'
    tools = max((p for p in sdk.iterdir() if re.fullmatch(r'\d+\.\d+\.\d+', p.name)),
                key=lambda p: tuple(map(int, p.name.split('.'))))
    signer = tools / 'apksigner'
    def inspect(path):
        try:
            check_manifest(subprocess.check_output([tools / 'aapt', 'dump', 'badging', path], text=True))
        except ValueError as error:
            if getattr(error, 'diagnostic', None):
                IDENTITY_DIAGNOSTIC.write_text(
                    json.dumps(error.diagnostic, ensure_ascii=False, indent=2) + '\n',
                    encoding='utf-8')
                print('FIELD_CANDIDATE_IDENTITY_DIAGNOSTIC=' +
                      json.dumps(error.diagnostic, ensure_ascii=False, sort_keys=True),
                      file=sys.stderr)
            raise
        subprocess.run([tools / 'zipalign', '-c', '-P', '16', '4', path], check=True)
    inspect(apk)
    if subprocess.run([signer, 'verify', apk], capture_output=True).returncode == 0:
        raise ValueError('Expected an unsigned input')
    with TemporaryDirectory() as scratch:
        store = Path(scratch) / 'field.p12'
        signed = Path(scratch) / 'QFRemote-v3.0.0-field.apk'
        # Supply a fresh one-run password via env, never the command line or logs.
        env = {**os.environ, 'FIELD_PASS': secrets.token_urlsafe(32)}
        common = ['-keystore', store, '-storepass:env', 'FIELD_PASS', '-alias', 'field']
        subprocess.run(['keytool', '-genkeypair', *common, '-storetype', 'PKCS12',
                        '-keyalg', 'RSA', '-keysize', '3072', '-validity', '365',
                        '-dname', 'CN=QFRemote Field Test Only'], env=env, check=True)
        cert = hashlib.sha256(subprocess.check_output(['keytool', '-exportcert', *common], env=env)).hexdigest()
        subprocess.run([signer, 'sign', '--ks', store, '--ks-pass', 'env:FIELD_PASS',
                        '--ks-key-alias', 'field', '--v2-signing-enabled', 'true',
                        '--v4-signing-enabled', 'false', '--out', signed, apk], env=env, check=True)
        verification = subprocess.check_output(
            [signer, 'verify', '--verbose', '--print-certs', signed], text=True)
        check_verification(verification, cert)
        inspect(signed)
        subprocess.run(['python3', ROOT / 'tools/qfr-cohort/check-android-legacy-payload.py', signed], check=True)
        digest = sha(signed)
        output.mkdir()
        (output / 'UNSIGNED_BUILD_PROVENANCE.txt').write_text(report)
        (output / 'FIELD_PROVENANCE.txt').write_text(
            f'commit={commit}\npackage={PACKAGE}\nsigning=ephemeral-test-only\nrelease=false\n'
            f'device_tested=false\nartifact_sha256={digest}\nartifact_bytes={signed.stat().st_size}\n'
            f'unsigned_sha256={sha(apk)}\n{verification}\n')
        (output / 'SHA256SUMS.txt').write_text(f'{digest}  {signed.name}\n')
        shutil.copyfile(signed, output / signed.name)
        print(f'Field candidate verified: {commit} {digest} {signed.stat().st_size} bytes')


if __name__ == '__main__':
    main()
