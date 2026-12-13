"""Read-only Android candidate environment receipt; never invokes a package build."""
import hashlib,json,pathlib,re,shutil,subprocess,sys
root=pathlib.Path(__file__).resolve().parents[2]
def run(cmd):
    try:
        r=subprocess.run(cmd,capture_output=True,text=True,timeout=30)
        return (r.stdout+r.stderr).strip() if r.returncode==0 else ''
    except (OSError,subprocess.TimeoutExpired): return ''
def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest() if p.is_file() else None
wrap=root/'android-app/android/gradle/wrapper/gradle-wrapper.properties'
lock=root/'android-app/pubspec.lock'
try: flutter=json.loads(run(['flutter','--version','--machine']) or '{}').get('frameworkVersion')
except (ValueError,AttributeError): flutter=None
java=run(['java','-version']); major=re.search(r'version "(\d+)',java)
facts={'commit':run(['git','-C',str(root),'rev-parse','HEAD']),'flutter':flutter,
      'javaMajor':int(major[1]) if major else None,'wrapperSha256':digest(wrap),
      'pubspecLockSha256':digest(lock),'adbAvailable':bool(shutil.which('adb')),
      'emulatorAvailable':bool(shutil.which('emulator'))}
gates={'flutter3.47.8':flutter=='3.47.8','java17':facts['javaMajor']==17,
       'gradle8.14.3':wrap.is_file() and 'gradle-8.14.3-all.zip' in wrap.read_text(),
       'lockedPub':bool(facts['pubspecLockSha256']),'adb':facts['adbAvailable'],'emulator':facts['emulatorAvailable']}
print(json.dumps({'environment':facts,'preflight':gates,'productExecution':'NOT_RUN'},indent=2))
sys.exit(0 if all(gates.values()) else 1)
