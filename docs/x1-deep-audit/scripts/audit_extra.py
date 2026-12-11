from pathlib import Path
import hashlib,json,subprocess
from PIL import Image
R=Path('/workspace/work/qfremote-app');E=Path('/workspace/work/audit-evidence')
masters=list(Path('/workspace/work/retrieved/p30b-rerun-delivery/candidate/baseline/input').glob('*.png'))
files=list(R.glob('windows/build/*'))+list(R.glob('android-app/assets/*'))+list(R.glob('android-app/android/app/src/main/res/mipmap*/*.png'))+[R/'server/webapp/favicon-a2404f9a.ico']+masters
rows=[]
for p in files:
 if not p.is_file():continue
 try:
  im=Image.open(p).convert('RGBA');rows.append({'path':str(p),'sha256':hashlib.sha256(p.read_bytes()).hexdigest(),'size':im.size,'corners':[im.getpixel(pt) for pt in [(0,0),(im.width-1,0),(0,im.height-1),(im.width-1,im.height-1)]]})
 except Exception:pass
(E/'icons.json').write_text(json.dumps(rows,indent=2))
print(json.dumps(rows,indent=2))
for args in [ ['rg','-n','2台|2 台|UNLIMITED|2000|muse.execute|delete-account','server/ext','server/webapp/app-7005a01d.js'],['git','log','--oneline','fa4e60a1..origin/ci/apple-iphone-scaffold'],['git','status','--short']]:
 p=subprocess.run(args,cwd=R,capture_output=True);print('COMMAND',args,'EXIT',p.returncode);print(p.stdout.decode(errors='replace')[:15000]);print(p.stderr.decode(errors='replace'))
