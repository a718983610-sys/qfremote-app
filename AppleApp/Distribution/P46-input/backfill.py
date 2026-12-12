"""Offline display-only backfill. Never builds/signs an IPA or touches a live page."""
from pathlib import Path
import argparse,copy,hashlib,html,json,plistlib,re,zipfile,datetime
from decimal import Decimal,ROUND_HALF_UP

BLOCKS=['apple-version','apple-changelog','apple-size','apple-sha','apple-requirements','apple-devices','apple-install','apple-renew','apple-troubleshooting','apple-history','apple-security']
SLOTS={
 'version':('F01','IPA_BUILD_REGISTER','artifact.version'),
 'system':('F06','IPA_BUILD_REGISTER','artifact.minimumSystem'),
 'filename':('F03','IPA_BUILD_REGISTER','artifact.fileName'),
 'size':('F04','IPA_BUILD_REGISTER','artifact.sizeBytes'),
 'sha256':('F05','IPA_BUILD_REGISTER','artifact.sha256'),
 'changelog':('F02','RELEASE_MANUAL','release.changelog.entries[]'),
 'install-compatibility':('F08','RELEASE_MANUAL','release.installCompatibility.value'),
 'data-retention':('F10','RELEASE_MANUAL','release.dataRetention.value'),
 'history-version':('F11','RELEASE_MANUAL','release.history.entries[].artifact.version'),
 'history-date':('F11','RELEASE_MANUAL','release.history.entries[].date'),
 'history-artifact':('F11','RELEASE_MANUAL','release.history.entries[].artifact')}
def canonical(value):return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':'))
def sha(b):return hashlib.sha256(b).hexdigest()
def version(value):
 if not isinstance(value,str) or not re.fullmatch(r'v?\d+(?:\.\d+)*(?:[-+][0-9A-Za-z.-]+)?',value):raise ValueError('invalid registered version')
 return value[1:] if value.startswith('v') else value
def size_text(n):
 if isinstance(n,bool) or not isinstance(n,int) or n<=0 or n>9007199254740991:raise ValueError('size must be a positive exact byte integer')
 mb=(Decimal(n)/Decimal(1048576)).quantize(Decimal('0.1'),rounding=ROUND_HALF_UP)
 return f'{n:,} B（{mb} MB）'
def date_text(s):
 if not isinstance(s,str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}',s):raise ValueError('date must use YYYY-MM-DD')
 if datetime.date.fromisoformat(s).isoformat()!=s:raise ValueError('invalid calendar date')
 return s
def artifact_shape(a,require_minimum=True):
 if not isinstance(a,dict) or a.get('type')!='ipa':raise ValueError('not an IPA registration')
 for k in ['version','fileName','sizeBytes','sha256']+(['minimumSystem'] if require_minimum else []):
  if a.get(k) is None:raise ValueError('missing core field: '+k)
 version(a['version']);size_text(a['sizeBytes'])
 if not isinstance(a['fileName'],str) or Path(a['fileName']).name!=a['fileName'] or not a['fileName'].lower().endswith('.ipa') or any(x in a['fileName'] for x in ['<','>','\n','\r']):raise ValueError('invalid measured IPA basename')
 if not isinstance(a['sha256'],str) or not re.fullmatch(r'[a-f0-9]{64}',a['sha256']):raise ValueError('SHA-256 must be its full lowercase 64-hex value')
 if require_minimum and (not isinstance(a['minimumSystem'],str) or not re.fullmatch(r'\d+(?:\.\d+)*',a['minimumSystem'])):raise ValueError('invalid measured deployment target')
 return a
def measured_artifact(ipa,field_map):
 p=Path(ipa)
 if not p.is_file() or p.suffix.lower()!='.ipa':raise ValueError('an existing real IPA file is required; no placeholder or guessed values')
 if not isinstance(field_map,dict):raise ValueError('producer field map is required; no default version/deployment-target keys')
 for k in ['plistPath','versionKey','minimumSystemKey','sourceReference']:
  if not isinstance(field_map.get(k),str) or not field_map[k].strip():raise ValueError('missing producer field mapping: '+k)
 if not re.fullmatch(r'Payload/[^/]+\.app/Info\.plist',field_map['plistPath']):raise ValueError('field map must point to the actual top-level app Info.plist')
 if 'swift' in field_map['minimumSystemKey'].lower():raise ValueError('a Swift language/toolchain version is not a deployment target')
 raw=p.read_bytes()
 with zipfile.ZipFile(p) as z:
  if z.testzip() is not None:raise ValueError('IPA archive CRC error')
  plist_bytes=z.read(field_map['plistPath']);metadata=plistlib.loads(plist_bytes)
  v=metadata.get(field_map['versionKey']);minimum=metadata.get(field_map['minimumSystemKey'])
 if not isinstance(v,str) or not isinstance(minimum,str):raise ValueError('mapped version/deployment target is absent or not a string')
 a=artifact_shape({'type':'ipa','version':v,'fileName':p.name,'sizeBytes':len(raw),'sha256':sha(raw),'minimumSystem':minimum})
 return {'schemaVersion':1,'artifact':a,'evidence':{'method':'actual-ipa-byte-measurement','fieldMap':field_map,'infoPlistSHA256':sha(plist_bytes),'signatureValidation':'NOT_VERIFIED','producerIdentityAuthentication':'NOT_VERIFIED'}}
def verified_record(ipa,field_map,record):
 actual=measured_artifact(ipa,field_map)
 if not isinstance(record,dict) or canonical(actual)!=canonical(record):raise ValueError('recomputed artifact registration differs from recorded values')
 return actual
def slot_replace(document,id,content):
 pattern=r'(<(?P<tag>span|p)\b[^>]*\bdata-placeholder="'+re.escape(id)+r'"[^>]*>)(.*?)(</(?P=tag)>)'
 def replace(m):
  start=m[1].replace('data-refill-state="NOT_PROVIDED"','data-refill-state="FILLED"')
  if id in ['filename','system','sha256','history-artifact'] and ' style=' not in start:start=start[:-1]+' style="overflow-wrap:anywhere">'
  return start+content+m[4]
 out,n=re.subn(pattern,replace,document,flags=re.S)
 if n!=1:raise ValueError('expected one refill slot: '+id)
 return out
def text(s):
 if not isinstance(s,str) or not s.strip():raise ValueError('required release text missing')
 return html.escape(s,quote=True)
def changelog_markup(entries):
 if not isinstance(entries,list) or not entries:raise ValueError('a nonempty reviewed changelog is required')
 out=[]
 for entry in entries:
  v=text(version(entry['version']));date=text(date_text(entry['date']));notes=entry.get('notes')
  if not isinstance(notes,list) or not notes:raise ValueError('changelog notes are required')
  out.append('<span role="group" style="display:block"><strong>'+v+'</strong> · <time datetime="'+date+'">'+date+'</time><span role="list" style="display:block">'+''.join('<span role="listitem" style="display:block">• '+text(n)+'</span>' for n in notes)+'</span></span>')
 return ''.join(out)
def history_record(entry):
 a=artifact_shape(entry['artifact'],require_minimum=False);date=date_text(entry['date'])
 ev=entry.get('measurementEvidence')
 if not isinstance(ev,dict) or ev.get('method')!='actual-ipa-byte-measurement' or not isinstance(ev.get('sourceReference'),str) or not ev['sourceReference'].strip():raise ValueError('each history group needs its actual measured-record reference')
 return {'version':html.escape(version(a['version'])),'date':html.escape(date),'artifact':html.escape(a['fileName']+' · '+size_text(a['sizeBytes'])+' · SHA-256 '+a['sha256'])}
def apply_display(document,data,actual):
 # Caller must use verified_record first; CLI provides the real file, record and explicit producer map.
 if actual.get('evidence',{}).get('method')!='actual-ipa-byte-measurement':raise ValueError('no actual measured record')
 a=artifact_shape(actual['artifact']);out=document;filled={'version','filename','size','sha256','system'}
 values={'version':version(a['version']),'filename':a['fileName'],'size':size_text(a['sizeBytes']),'sha256':a['sha256'],'system':'iOS / iPadOS '+a['minimumSystem']}
 for id,value in values.items():out=slot_replace(out,id,html.escape(value))
 release=data.get('release',{})
 for key,id in [('installCompatibility','install-compatibility'),('dataRetention','data-retention')]:
  row=release.get(key,{})
  if row and row.get('reviewed') is True:
   if not row.get('sourceReference'):raise ValueError('reviewed release text needs an actual evidence reference')
   out=slot_replace(out,id,text(row['value']));filled.add(id)
 row=release.get('changelog',{})
 if row and row.get('reviewed') is True:
  if not row.get('sourceReference'):raise ValueError('reviewed changelog needs its source reference')
  out=slot_replace(out,'changelog',changelog_markup(row['entries']));filled.add('changelog')
 history=release.get('history',{});entries=history.get('entries',[]) if isinstance(history,dict) else []
 if entries:
  if history.get('reviewed') is not True or not history.get('sourceReference'):raise ValueError('history group is not reviewed')
  cooked=[history_record(e) for e in entries] # Validate the whole list before any group is rendered.
  ids=['history-version','history-date','history-artifact'];keys=['version','date','artifact']
  marker='data-refill-group="history"';pattern=r'(<div class="dl-meta" '+marker+r'>)(.*?)(</div>\s*</section>)';m=re.search(pattern,out,re.S)
  if not m:raise ValueError('history carrier missing')
  body=m[2];first=body
  for id,key in zip(ids,keys):first=slot_replace(first,id,cooked[0][key])
  extra=[]
  for idx,record in enumerate(cooked[1:],1):
   fragment=body
   for id,key in zip(ids,keys):fragment=slot_replace(fragment,id,record[key]);fragment=fragment.replace('data-placeholder="'+id+'"','data-history-field="'+key+'"')
   extra.append('<div class="dl-meta" data-history-record="'+str(idx)+'">'+fragment+'</div>')
  out=out[:m.start()]+m[1]+first+'</div>'+''.join(extra)+'\n</section>'+out[m.end():]
  filled.update(ids)
  out=out.replace('示例占位数据，非真实发布信息；当前没有真实历史版本。','历史版本信息来自对应发布的实算登记。')
 out=out.replace('>IPA 尚未提供</button>','>下载入口待开放</button>')
 out=out.replace('尚无真实 IPA，下载与校验值复制均未开放。仅展示发布前的信息结构，不代表已发布或已上架。','安装包信息已按实算登记核对；下载入口与校验值复制仍未开放。此展示不代表已发布或已上架。')
 updated=copy.deepcopy(data);updated['artifact']=a;updated['measurementEvidence']=actual['evidence'];updated['availability']='ARTIFACT_REGISTERED_DOWNLOAD_DISABLED';updated['producerFieldMap']=actual['evidence']['fieldMap']
 for id in filled:updated['fields'][id]['currentStatus']='FILLED'
 return out,updated
def write_new(path,b):
 p=Path(path)
 if not p.resolve().is_relative_to(Path.cwd().resolve()):raise ValueError('output must stay inside the current isolated workspace')
 if p.exists():raise ValueError('output already exists; original files must not be overwritten')
 p.parent.mkdir(parents=True,exist_ok=True)
 with p.open('xb') as f:f.write(b)
def main():
 p=argparse.ArgumentParser();sub=p.add_subparsers(dest='action',required=True)
 for action in ['measure','apply']:
  q=sub.add_parser(action);q.add_argument('--ipa',required=True);q.add_argument('--field-map',required=True);q.add_argument('--out',required=True)
  if action=='apply':q.add_argument('--record',required=True);q.add_argument('--data',required=True);q.add_argument('--baseline',required=True);q.add_argument('--out-data',required=True)
 a=p.parse_args();fm=json.loads(Path(a.field_map).read_text())
 if a.action=='measure':write_new(a.out,(json.dumps(measured_artifact(a.ipa,fm),ensure_ascii=False,indent=2)+'\n').encode())
 else:
  actual=verified_record(a.ipa,fm,json.loads(Path(a.record).read_text()));doc,updated=apply_display(Path(a.baseline).read_text(),json.loads(Path(a.data).read_text()),actual)
  # A single new HTML is the publication input; no existing file is touched, no live deploy is performed.
  outputs=[Path(a.out),Path(a.out_data)]
  if outputs[0].resolve()==outputs[1].resolve() or any(p.exists() or not p.resolve().is_relative_to(Path.cwd().resolve()) for p in outputs):raise ValueError('two distinct new workspace output paths are required')
  write_new(a.out_data,(json.dumps(updated,ensure_ascii=False,indent=2)+'\n').encode());write_new(a.out,doc.encode())
 print(json.dumps({'action':a.action,'output':a.out,'existingFilesChanged':0,'deployment':False}))
if __name__=='__main__':
 try:main()
 except (ValueError,KeyError,OSError,zipfile.BadZipFile,plistlib.InvalidFileException) as e:raise SystemExit('BACKFILL_BLOCKED: '+str(e))
