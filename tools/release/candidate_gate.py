"""Fail closed on absent or non-success dependencies of one GitHub Actions run."""
import json, os, re, sys
REQUIRED={'windows','android','apple','web_server','contract','website','version'}
def main():
    sha=os.environ['GITHUB_SHA']; results=json.loads(os.environ['CANDIDATE_NEEDS'])
    if not re.fullmatch('[0-9a-f]{40}',sha): raise ValueError('invalid SHA')
    if not isinstance(results,dict) or set(results)!=REQUIRED: raise ValueError('matrix mismatch')
    for name in sorted(REQUIRED):
        print(name,results[name]['result'],sha)
    if any(results[n]['result']!='success' for n in REQUIRED): raise ValueError('missing, skipped or unsuccessful required job')
if __name__=='__main__':
    try: main()
    except (KeyError,ValueError,TypeError) as e: sys.exit('CANDIDATE BLOCKED: '+str(e))
