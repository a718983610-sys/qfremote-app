"""Verify compact, read-only acceptance attestation from protected CI variables.
Never installs, launches, downloads or rebuilds a Windows product."""
import hashlib,json,os,re,sys
CASES={'install','cross_account_uac','rollback'}
def check(raw,pin,sha):
    if not re.fullmatch('[0-9a-f]{40}',sha):raise ValueError('invalid candidate SHA')
    if not raw or not re.fullmatch('[0-9a-f]{64}',pin) or hashlib.sha256(raw.encode()).hexdigest()!=pin:
        raise ValueError('no matching independently pinned acceptance record')
    d=json.loads(raw)
    if d.get('candidate_sha')!=sha or set(d.get('cases',{}))!=CASES:raise ValueError('wrong candidate or missing cases')
    hashes=[d.get('installer_sha256',''),d.get('bom_sha256','')]
    for case in sorted(CASES):
        record=d['cases'][case]
        if record.get('result')!='PASS':raise ValueError(case+' not passed')
        hashes.append(record.get('raw_receipt_sha256',''))
    if any(not re.fullmatch('[0-9a-f]{64}',h) for h in hashes): raise ValueError('missing evidence identities')
if __name__=='__main__':
    try: check(os.environ.get('QFR_WINDOWS_ACCEPTANCE_JSON',''),os.environ.get('QFR_WINDOWS_ACCEPTANCE_PIN',''),os.environ['GITHUB_SHA'])
    except (ValueError,KeyError,TypeError,AttributeError) as e: sys.exit('WINDOWS EVIDENCE BLOCKED: '+str(e))
    print('Pinned external Windows acceptance record matches this SHA; source receipts must remain available to independent reviewer.')
