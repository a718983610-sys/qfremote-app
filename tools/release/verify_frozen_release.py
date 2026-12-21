"""Offline, read-only validation of a signed staged Windows/Android distribution.
No networking, signing, artifact execution, key overrides or receipt generation."""
import argparse, json, re, subprocess, sys
from pathlib import Path
from verify_candidate_artifacts import MAX_MANIFEST_BYTES, unique_fields, verify
from windows_receipt_gate import CASES, check_environment, check_source_files
ROOT = Path(__file__).resolve().parents[2]

def main():
    p = argparse.ArgumentParser(description=__doc__)
    for name in ('sha','manifest','windows','android'):
        p.add_argument('--'+name, required=True)
    p.add_argument('--portable')
    # Check these after the existing artifact and signature checks; all are mandatory.
    p.add_argument('--windows-bom', type=Path, help='Original sealed BOM (required)')
    for case in sorted(CASES):
        p.add_argument('--windows-' + case.replace('_', '-') + '-receipt', type=Path,
                       help='Original sealed receipt (required)')
    a = p.parse_args()
    head = subprocess.check_output(['git','rev-parse','HEAD'], cwd=ROOT,text=True).strip()
    if not re.fullmatch('[0-9a-f]{40}', a.sha) or a.sha != head:
        raise ValueError('frozen SHA must equal checked-out commit')
    try:
        with Path(a.manifest).open('rb') as source:
            raw = source.read(MAX_MANIFEST_BYTES + 1)
        if len(raw) > MAX_MANIFEST_BYTES:
            raise ValueError('manifest exceeds size limit')
        doc = json.loads(raw.decode('utf-8'), object_pairs_hook=unique_fields)
        pending = [(doc, 0)]
        while pending:
            value, depth = pending.pop()
            if depth > 32:
                raise ValueError('manifest exceeds depth limit')
            if isinstance(value, dict):
                pending.extend((item, depth + 1) for item in value.values())
            elif isinstance(value, list):
                pending.extend((item, depth + 1) for item in value)
    except (OSError, ValueError, RecursionError) as exc:
        raise ValueError('malformed frozen manifest') from exc
    if not isinstance(doc, dict) or '_pending' in doc or doc.get('candidate_sha') != a.sha:
        raise ValueError('signed manifest must identify this frozen SHA and not be pending')
    files = {k:Path(getattr(a,k)).resolve(strict=True) for k in ('windows','android')}
    version = json.loads((ROOT/'version.json').read_bytes())['version']
    outcomes = verify(doc,files,version)
    if not all(v['status']=='PASS_ARTIFACT_IDENTITY_ONLY' for v in outcomes.values()):
        raise ValueError(str(outcomes))
    command = ['node',str(ROOT/'server/ext/make-release-json.js'),'--check',
               str(Path(a.manifest).resolve()),'--require-signature',
               '--expect-key-id','release-1',str(files['windows']),str(files['android'])]
    if a.portable: command.append(str(Path(a.portable).resolve(strict=True)))
    subprocess.run(command,check=True,cwd=ROOT)
    # verify() already checked this signed digest against the staged EXE bytes.
    record = check_environment(head, installer_sha256=doc['sha256'])
    check_source_files(record, a.windows_bom,
                       {case: getattr(a, 'windows_' + case + '_receipt') for case in CASES})
    print('Signed Windows/Android manifest and staged bytes match the frozen commit claim; not install, GO or deployment.')
if __name__=='__main__':
    try: main()
    except (ValueError,OSError,subprocess.CalledProcessError) as e:
        sys.exit('RELEASE BLOCKED: '+str(e))
