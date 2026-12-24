"""Test-sign a validated CI build under its own ID. No release keystore accepted."""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[2]
BRANCH = 'refs/heads/ci/qfr30-android-20261224'
PACKAGE = 'com.qfremote.android.candidate'


def check_manifest(badging):
    version = json.loads((ROOT / 'version.json').read_text())
    expected = f"package: name='{PACKAGE}' versionCode='{version['build']}' versionName='{version['version']}-candidate'"
    if not (badging.startswith(expected) and
            "launchable-activity: name='com.qfremote.android.MainActivityStandard'" in badging
            and "application-debuggable" not in badging):
        raise ValueError('Unexpected package, version or launcher, or APK is debuggable')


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
        check_manifest(subprocess.check_output([tools / 'aapt', 'dump', 'badging', path], text=True))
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
