"""Run gate behavior through the actual CLI against harmless isolated suite doubles."""
import tempfile,pathlib,subprocess,os,shutil,json,hashlib,sys
src=pathlib.Path(__file__).resolve().parents[2]; node=shutil.which('node')
def run(args,**kw): return subprocess.run(args,capture_output=True,text=True,**kw)
def h(b): return hashlib.sha256(b).hexdigest()
with tempfile.TemporaryDirectory() as t:
    root=pathlib.Path(t); suite=root/'windows/test'; suite.mkdir(parents=True)
    for f in ['run-all.js','candidate-inputs.js']:shutil.copyfile(src/'windows/test'/f,suite/f)
    env=os.environ.copy()
    for k in list(env):
        if k.startswith('QFR_') or k in ['NODE_PATH','NODE_OPTIONS','GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE']:del env[k]
    def gate(*args):
        rep=root/'res.json'; env['QFR_WINDOWS_TEST_REPORT']=str(rep)
        cp=run([node,str(suite/'run-all.js'),*args],env=env,cwd='/')
        return cp.returncode,json.loads(rep.read_text())
    (suite/'normal-test.js').write_text("process.exitCode=0")
    assert gate()[0]==0
    code,r=gate('--release');assert code==1 and r['fail']==3 and not r['ok']
    for f in ['watchdog-test.js','autologin-page-test.js','release-gate-test.js']:(suite/f).write_text('process.exitCode=0')
    code,r=gate('--release');assert code==1 and r['skip']>=1
    code,r=gate();assert code==0 and r['skip']>=1
    (suite/'normal-test.js').write_text('process.exitCode=1')
    assert gate()[0]==1
    (root/'version.json').write_text('{"build":30000,"version":"3.0.0"}')
    run(['git','init','-q',t]).check_returncode()
    run(['git','-C',t,'add','version.json']).check_returncode()
    run(['git','-C',t,'-c','user.name=test','-c','user.email=test@example.invalid','commit','-qm','fixture']).check_returncode()
    head=run(['git','-C',t,'rev-parse','HEAD']).stdout.strip()
    stage=root/'artifacts';stage.mkdir()
    receipt={'schema':1,'version':'3.0.0','build':30000,'commit':head,'files':{}}
    for key in ['exe','inner','dll','app7z','payloadManifest']:
        name='file-manifest.txt' if key=='payloadManifest' else key+'.txt'
        b=('inert '+key).encode();(stage/name).write_bytes(b)
        receipt['files'][key]={'bytes':len(b),'sha256':h(b),'path':name}
    def pin():
        b=json.dumps(receipt).encode();p=stage/'receipt.json';p.write_bytes(b)
        env.update(QFR_ARTIFACT_RECEIPT=str(p),QFR_ARTIFACT_RECEIPT_SHA256=h(b))
    def read():
        return run([node,'-e',"require(process.argv[1]).inputs(process.argv[2])",str(suite/'candidate-inputs.js'),t],env=env).returncode
    pin();assert read()==0
    (suite/'normal-test.js').write_text('process.exitCode=0')
    fake=root/'node_modules/electron';fake.mkdir(parents=True);(fake/'index.js').write_text('module.exports=process.execPath')
    bin=root/'bin';bin.mkdir()
    for tool in ['makensis','7z']:
        f=bin/tool;f.write_text('#!/bin/sh\nexit 0\n');f.chmod(0o700)
    env['PATH']=str(bin)+os.pathsep+env['PATH']
    code,r=gate('--release');assert code==0 and r['skip']==0 and r['pass']==4
    env['QFR_ARTIFACT_RECEIPT_SHA256']='f'*64;assert read()!=0
    receipt['commit']='0'*40;pin();assert read()!=0
    receipt['commit']=head;receipt['version']='2.4.4';pin();assert read()!=0
    receipt['version']='3.0.0';pin();(stage/'exe.txt').write_bytes(b'Xnert exe');assert read()!=0
    print('11/11: developer, strict, mandatory set, skip, failure, receipt integrity, candidate/version/byte binding; synthetic only')
