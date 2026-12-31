#!/usr/bin/env bash
# APK UI chain in emulator: CA+hosts -> clean install -> login A -> directory
# -> logout -> login B -> logout -> offline login fails -> online login A.
set -u
PKG=com.qfremote.android; EV=gate1-evidence; S="$GATE1CI_STACK"
mkdir -p "$EV"; SUM="$EV/ui-summary.txt"; : > "$SUM"; FAIL=0
log(){ echo "[$(date -u +%H:%M:%S)] $*" | tee -a "$SUM"; }
verdict(){ if [ "$2" = 1 ]; then log "PASS $1 $3"; else log "FAIL $1 $3"; FAIL=1; fi; }
shot(){ adb exec-out screencap -p > "$EV/$1.png" 2>/dev/null; log "screenshot $1.png $(stat -c%s "$EV/$1.png" 2>/dev/null) bytes"; }
uidump(){ adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
  adb pull /sdcard/ui.xml "$EV/ui-$1.xml" >/dev/null 2>&1 || true
  grep -oE '(text|content-desc)="[^"]+"' "$EV/ui-$1.xml" 2>/dev/null | sort -u > "$EV/ui-$1-texts.txt" || true
  log "ui $1 texts: $(tr '\n' ' ' < "$EV/ui-$1-texts.txt" 2>/dev/null | head -c 400)"; }
tap_text(){ # regex tag
  uidump "$2-pre"
  XY=$(python3 - "$EV/ui-$2-pre.xml" "$1" <<'PY'
import re,sys
try: x=open(sys.argv[1],encoding='utf-8',errors='ignore').read()
except Exception: x=''
for m in re.finditer(r'(?:text|content-desc)="([^"]*)"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"',x):
    if re.search(sys.argv[2],m.group(1)):
        a,b,c,d=map(int,m.groups()[1:]); print((a+c)//2,(b+d)//2); break
PY
)
  if [ -z "$XY" ]; then log "tap_text $2 NOT FOUND /$1/"; return 1; fi
  log "tap_text $2 xy=$XY"; adb shell input tap $XY; sleep 3; return 0; }
field_xy(){ # nth EditText in dump file
  python3 - "$1" "$2" <<'PY'
import re,sys
try: x=open(sys.argv[1],encoding='utf-8',errors='ignore').read()
except Exception: x=''
eds=re.findall(r'class="android\.widget\.EditText"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"',x)
i=int(sys.argv[2])
if i<len(eds):
    a,b,c,d=map(int,eds[i]); print((a+c)//2,(b+d)//2)
PY
}
login_ui(){ # user pass tag expect_ok
  tap_text '重新登录' "$3-relogin" || true
  sleep 5; shot "$3-login-form"; uidump "$3-form"
  XY=$(field_xy "$EV/ui-$3-form.xml" 0); [ -n "$XY" ] && adb shell input tap $XY && sleep 1
  adb shell input text "$1"; sleep 1
  XY=$(field_xy "$EV/ui-$3-form.xml" 1); [ -n "$XY" ] && adb shell input tap $XY && sleep 1
  adb shell input text "$2"; sleep 1
  shot "$3-filled"; uidump "$3-filled"
  tap_text '^登录$' "$3-submit" || tap_text '登录' "$3-submit2" || true
  sleep 12; shot "$3-after-login"; uidump "$3-after"
}
A_USER=$(python3 -c "import json;print(json.load(open('$S/accounts.json'))['A']['user'])")
A_PASS=$(python3 -c "import json;print(json.load(open('$S/accounts.json'))['A']['pass'])")
B_USER=$(python3 -c "import json;print(json.load(open('$S/accounts.json'))['B']['user'])")
B_PASS=$(python3 -c "import json;print(json.load(open('$S/accounts.json'))['B']['pass'])")
adb wait-for-device
adb shell getprop ro.build.version.release > "$EV/device.txt"
adb shell getprop ro.product.model >> "$EV/device.txt"; cat "$EV/device.txt"
# --- trust: root, hosts, system CA (Android 14 APEX conscrypt) ---
adb root > "$EV/adb-root.txt" 2>&1 || true; sleep 3; adb wait-for-device
adb remount > "$EV/adb-remount.txt" 2>&1 || true
printf '127.0.0.1 localhost\n::1 ip6-localhost\n10.0.2.2 app.qfremote.top\n' > /tmp/gate1ci-hosts
adb push /tmp/gate1ci-hosts /data/local/tmp/hosts > "$EV/hosts-push.txt" 2>&1
adb shell 'nsenter -t 1 -m -- mount --bind /data/local/tmp/hosts /system/etc/hosts; cat /system/etc/hosts' > "$EV/hosts.txt" 2>&1 || true
cat "$EV/hosts.txt"
HASH=$(openssl x509 -inform PEM -subject_hash_old -in "$S/ca.pem" | head -1)
cp "$S/ca.pem" "/tmp/$HASH.0"
adb push "/tmp/$HASH.0" "/data/local/tmp/$HASH.0" > "$EV/ca-push.txt" 2>&1
adb shell "mkdir -p /data/local/tmp/cacerts && cp /apex/com.android.conscrypt/cacerts/* /data/local/tmp/cacerts/ 2>/dev/null; cp /data/local/tmp/$HASH.0 /data/local/tmp/cacerts/ && chmod 644 /data/local/tmp/cacerts/* && chown root:root /data/local/tmp/cacerts/* && nsenter -t 1 -m -- mount -t tmpfs tmpfs /apex/com.android.conscrypt/cacerts && cp /data/local/tmp/cacerts/* /apex/com.android.conscrypt/cacerts/ && chmod 644 /apex/com.android.conscrypt/cacerts/* && ls /apex/com.android.conscrypt/cacerts/ | grep $HASH" > "$EV/ca-inject.txt" 2>&1 || true
cat "$EV/ca-inject.txt"
grep -q "$HASH" "$EV/ca-inject.txt" && verdict ca-injected 1 "$HASH" || verdict ca-injected 0 "$HASH"
adb shell ping -c1 -W3 app.qfremote.top > "$EV/ping.txt" 2>&1 || true; cat "$EV/ping.txt"
adb shell "toybox wget -qO- https://app.qfremote.top/health; echo rc=$?" > "$EV/wget-health.txt" 2>&1 || true; cat "$EV/wget-health.txt"
# --- install + launch ---
adb uninstall "$PKG" >/dev/null 2>&1 || true
OUT=$(adb install apks/gate1ci.apk 2>&1); echo "$OUT" | tee "$EV/install.txt"
echo "$OUT" | grep -qx Success && verdict clean-install 1 "" || verdict clean-install 0 "$OUT"
adb logcat -c || true
adb shell am start -n "$PKG/.MainActivity" >/dev/null 2>&1; sleep 12
for i in 1 2 3; do uidump anr-check; if grep -q "isn't responding" "$EV/ui-anr-check-texts.txt"; then tap_text '^Wait$' anr-wait || true; sleep 5; adb shell am start -n "$PKG/.MainActivity" >/dev/null 2>&1; sleep 10; else break; fi; done
shot 01-first; uidump 01-first
# --- login A ---
login_ui "$A_USER" "$A_PASS" 02-a
if grep -qE '退出登录|设备|暂无|没有设备|0 台' "$EV/ui-02-a-after-texts.txt" && ! grep -q '重新登录以查看设备' "$EV/ui-02-a-after-texts.txt"; then
  verdict login-a-directory 1 ""; else verdict login-a-directory 0 "see ui-02-a-after-texts"; fi
# --- logout A, login B (switch account) ---
tap_text '退出登录' 03-logout-a || tap_text '退出并返回登录' 03-logout-a2 || true
sleep 5; shot 03-after-logout-a; uidump 03-after-logout-a
grep -q '重新登录' "$EV/ui-03-after-logout-a-texts.txt" && verdict logout-a 1 "" || verdict logout-a 0 ""
login_ui "$B_USER" "$B_PASS" 04-b
if grep -qE '退出登录|设备|暂无|没有设备|0 台' "$EV/ui-04-b-after-texts.txt" && ! grep -q '重新登录以查看设备' "$EV/ui-04-b-after-texts.txt"; then
  verdict login-b-switch 1 ""; else verdict login-b-switch 0 "see ui-04-b-after-texts"; fi
tap_text '退出登录' 05-logout-b || tap_text '退出并返回登录' 05-logout-b2 || true
sleep 5; shot 05-after-logout-b; uidump 05-after-logout-b
# --- offline: login attempt must fail honestly ---
adb shell svc wifi disable; adb shell svc data disable; sleep 3
login_ui "$A_USER" "$A_PASS" 06-offline
if grep -qE '退出登录' "$EV/ui-06-offline-after-texts.txt"; then verdict offline-no-fake-login 0 "logged in offline?!";
else verdict offline-no-fake-login 1 "texts=$(tr '\n' ' ' < "$EV/ui-06-offline-after-texts.txt" | head -c 300)"; fi
# --- back online: login A recovers ---
adb shell svc wifi enable; adb shell svc data enable; sleep 8
adb shell am force-stop "$PKG"; sleep 2
adb shell am start -n "$PKG/.MainActivity" >/dev/null 2>&1; sleep 12
for i in 1 2 3; do uidump anr-check2; if grep -q "isn't responding" "$EV/ui-anr-check2-texts.txt"; then tap_text '^Wait$' anr-wait2 || true; sleep 5; adb shell am start -n "$PKG/.MainActivity" >/dev/null 2>&1; sleep 10; else break; fi; done
shot 07-recovered-first; uidump 07-recovered-first
login_ui "$A_USER" "$A_PASS" 08-recovered
if grep -qE '退出登录|设备|暂无|没有设备|0 台' "$EV/ui-08-recovered-after-texts.txt" && ! grep -q '重新登录以查看设备' "$EV/ui-08-recovered-after-texts.txt"; then
  verdict online-recovery-login-a 1 ""; else verdict online-recovery-login-a 0 "see ui-08-recovered-after-texts"; fi
adb logcat -d > "$EV/logcat-full.txt" 2>&1 || true
CRASH=$(grep -cE 'FATAL EXCEPTION|AndroidRuntime.*Process: com.qfremote' "$EV/logcat-full.txt" || true)
[ "$CRASH" = 0 ] && verdict no-crash 1 "" || verdict no-crash 0 "crash=$CRASH"
log "OVERALL $([ $FAIL = 0 ] && echo PASS || echo FAIL)"
exit $FAIL
