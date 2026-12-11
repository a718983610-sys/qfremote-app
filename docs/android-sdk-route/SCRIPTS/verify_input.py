import hashlib,re,pathlib,zipfile
p=pathlib.Path('/workspace/work/input')
archive=pathlib.Path('/workspace/attachments/0016cc7b-1d79-4734-9e0a-b5f0733e3b4a/codex-small-a1-android-sdk-route-20261211.zip')
print('INPUT_ZIP',archive.name,len(archive.read_bytes()),hashlib.sha256(archive.read_bytes()).hexdigest())
with zipfile.ZipFile(archive) as z:
 print('CRC_BAD_MEMBER',z.testzip(),'MEMBERS',len(z.infolist()))
n=0
for row in (p/'MANIFEST.md').read_text().splitlines():
 if re.match(r'\| 0[0-5] \|',row):
  c=[v.strip() for v in row.split('|')[1:-1]];data=(p/c[1]).read_bytes();actual=hashlib.sha256(data).hexdigest()
  ok=len(data)==int(c[2].replace(',','')) and actual==c[4] and data.count(b'\n')==int(c[3].replace(',',''))
  print(c[1],len(data),data.count(b'\n'),actual,'PASS' if ok else 'FAIL')
  if not ok: raise SystemExit(1)
  n+=1
assert n==6
print('6/6 PASS')
