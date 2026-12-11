import os,pathlib,platform,shutil,json
print('UTC=',__import__('datetime').datetime.now(__import__('datetime').timezone.utc).isoformat())
print('platform=',platform.platform())
print('machine=',platform.machine())
print('disk=',shutil.disk_usage('/workspace'))
for k in ['JAVA_HOME','ANDROID_HOME','ANDROID_SDK_ROOT','ANDROID_USER_HOME','FLUTTER','XDG_CONFIG_HOME','FLUTTER_SUPPRESS_ANALYTICS','SSL_CERT_FILE','REQUESTS_CA_BUNDLE','CODEX_PROXY_CERT','JAVA_TOOL_OPTIONS','JDK_JAVA_OPTIONS','_JAVA_OPTIONS']:
 print(k+'='+os.environ.get(k,'<UNSET>'))
from urllib.parse import urlsplit
for k in ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','NO_PROXY','no_proxy']:
 v=os.environ.get(k)
 if not v: print(k+'=<UNSET>');continue
 if k.lower()=='no_proxy': print(k+'='+v);continue
 u=urlsplit(v); print(k+'='+json.dumps({'scheme':u.scheme,'host':u.hostname,'port':u.port,'credentials_present':bool(u.username or u.password)}))
for name in ['flutter','dart','java','sdkmanager','adb','git','curl','openssl']:
 v=shutil.which(name);print(name+'='+str(v))
 if v: print(name+'_realpath='+str(pathlib.Path(v).resolve()))
for p in ['/home/agent/workspace/qfremote','/workspace/qfremote','/workspace/.qfr-toolchain','/workspace/work/qfremote-app/.qfr-toolchain','/home/hatch/tools/flutter-3.47.8/bin/flutter']:
 print(p+' exists='+str(pathlib.Path(p).exists()))
print('No Java executable invoked by this inspection.')
