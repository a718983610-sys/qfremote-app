"""Offline, read-only validation of a signed staged Windows/Android distribution.
No networking, signing, artifact execution, key overrides or receipt generation."""
import argparse, json, re, subprocess, sys
from pathlib import Path
from verify_candidate_artifacts import verify
ROOT = Path(__file__).resolve().parents[2]

def main():
    p = argparse.ArgumentParser(description=__doc__)
    for name in ('sha','manifest','windows','android'):
        p.add_argument('--'+name, required=True)
    p.add_argument('--portable')
    a = p.parse_args()
    head = subprocess.check_output(['git','rev-parse','HEAD'], cwd=ROOT,text=True).strip()
    if not re.fullmatch('[0-9a-f]{40}', a.sha) or a.sha != head:
        raise ValueError('frozen SHA must equal checked-out commit')
    doc = json.loads(Path(a.manifest).read_bytes())
    if doc.get('_pending') or doc.get('candidate_sha') != a.sha:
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
    print('Signed Windows/Android manifest and staged bytes match the frozen commit claim; not install, GO or deployment.')
if __name__=='__main__':
    try: main()
    except (ValueError,OSError,subprocess.CalledProcessError) as e:
        sys.exit('RELEASE BLOCKED: '+str(e))
