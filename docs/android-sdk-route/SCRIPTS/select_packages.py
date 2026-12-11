import xml.etree.ElementTree as E,json,pathlib,hashlib
p=pathlib.Path('/workspace/work/evidence/repository2-1.xml')
r=E.fromstring(p.read_bytes()); candidates=[]
for x in r.findall('remotePackage'):
 if x.get('path') not in ['platform-tools','platforms;android-36','build-tools;36.0.0']: continue
 rev=x.find('revision'); parts=[int(rev.findtext(k,'0')) for k in ['major','minor','micro']]
 preview=rev.find('preview')
 archives=[]
 for a in x.findall('archives/archive'):
  if a.findtext('host-os') not in [None,'linux']: continue
  c=a.find('complete');checksum=c.findtext('checksum')
  archives.append(dict(url='https://dl.google.com/android/repository/'+c.findtext('url'),bytes=int(c.findtext('size')),official_checksum=checksum,official_checksum_length=len(checksum),checksum_type=c.find('checksum').get('type','sha1')))
 candidates.append(dict(package=x.get('path'),revision='.'.join(map(str,parts)),preview=preview.text if preview is not None else None,channel=x.find('channelRef').get('ref'),display_name=x.findtext('display-name'),archives=archives))
selected=[]
for pkg in ['platform-tools','platforms;android-36','build-tools;36.0.0']:
 options=[c for c in candidates if c['package']==pkg and c['channel']=='channel-0' and c['preview'] is None and '-ext' not in c['display_name']]
 assert options, pkg
 choice=max(options,key=lambda c:tuple(map(int,c['revision'].split('.'))))
 for a in choice['archives']:
  assert len(a['official_checksum'])==40 and all(c in '0123456789abcdef' for c in a['official_checksum']), 'Malformed official SHA1: stop'
 selected.append(choice)
out=dict(manifest_url='https://dl.google.com/android/repository/repository2-1.xml',manifest_bytes=p.stat().st_size,manifest_sha256=hashlib.sha256(p.read_bytes()).hexdigest(),selected=selected,candidates=candidates,binaries_downloaded=False,installation_attempts=0)
pathlib.Path('/workspace/work/evidence/PACKAGE-LOCK.json').write_text(json.dumps(out,ensure_ascii=False,indent=2)+'\n')
print(json.dumps(out,ensure_ascii=False,indent=2))
