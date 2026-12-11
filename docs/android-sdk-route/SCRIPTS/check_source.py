import subprocess,json,hashlib,pathlib
repo=pathlib.Path('/workspace/work/qfremote-app')
base='d0a08ed3a70fccd26eb278b50bace4c266a77e1f'
def git(*args):
 return subprocess.check_output(['git',*args],cwd=repo)
assert git('rev-parse','origin/3.0').decode().strip()==base
assert git('branch','--show-current').decode().strip()=='ci/android-sdk-route'
assert git('diff',base,'--','android-app')==b''
assert git('diff','--cached',base,'--','android-app')==b''
changed=git('diff','--name-only',base).decode().splitlines()
assert all(p.startswith('docs/android-sdk-route/') for p in changed), changed
untracked=git('ls-files','--others','--exclude-standard').decode().splitlines()
assert all(p.startswith('docs/android-sdk-route/') for p in untracked), untracked
entries=git('ls-tree','-r','--name-only',base,'--','android-app').decode().splitlines()
results=[]
for name in entries:
 original=git('show',base+':'+name)
 current=(repo/name).read_bytes()
 assert original==current, name
 results.append(dict(path=name,bytes=len(current),sha256=hashlib.sha256(current).hexdigest()))
print(json.dumps(dict(base=base,branch='ci/android-sdk-route',android_tree=git('rev-parse',base+':android-app').decode().strip(),android_files=len(results),android_bytes=sum(p['bytes'] for p in results),changed_product_files=0,all_android_bytes_equal=True,files=results),ensure_ascii=False,indent=2))
