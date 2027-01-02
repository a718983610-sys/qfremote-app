#!/usr/bin/env bash
# APK UI chain in emulator: CA+hosts -> clean install -> login A -> directory
# -> logout -> login B -> logout -> offline login fails -> online login A.
# Same-interface continuous witness (2027-01-01): ONE process, ONE install,
# no force-stop/relaunch anywhere after first launch (incl. offline
# recovery on the same screen); per-step pid/activity/install-time ledger,
# sha256 hash chain over every screenshot+UI dump, step time windows for
# the independent host-side witness (gate1ci-witness-live.cjs) to cross-check
# against server-side events it observed live.
set -u
PKG=com.qfremote.android; EV=gate1-evidence; S="$GATE1CI_STACK"
mkdir -p "$EV"; SUM="$EV/ui-summary.txt"; : > "$SUM"; FAIL=0
log(){ echo "[$(date -u +%H:%M:%S)] $*" | tee -a "$SUM"; }
verdict(){ if [ "$2" = 1 ]; then log "PASS $1 $3"; else log "FAIL $1 $3"; FAIL=1; fi; }
CHAIN=genesis; : > "$EV/chain.txt"; : > "$EV/continuity.txt"; : > "$EV/steps.tsv"
chain_add(){ # file label
  [ -f "$1" ] || return 0
  FH=$(sha256sum "$1" | awk '{print $1}')
  CHAIN=$(printf '%s|%s|%s|%s' "$CHAIN" "$2" "$FH" "$(date -u +%s)" | sha256sum | awk '{print $1}')
  echo "$2 $FH $CHAIN" >> "$EV/chain.txt"; }
continuity(){ # step
  PID=$(adb shell pidof "$PKG" 2>/dev/null | tr -d '\r' | awk '{print $1}')
  TOP=$(adb shell dumpsys activity activities 2>/dev/null | grep -m1 -E 'topResumedActivity|ResumedActivity' | tr -d '\r' | sed 's/^ *//')
  INST=$(adb shell dumpsys package "$PKG" 2>/dev/null | grep -m1 -E 'firstInstallTime|lastUpdateTime' | tr -d '\r' | sed 's/^ *//')
  echo "$1 epoch=$(date -u +%s) pid=$PID top=[$TOP] install=[$INST]" >> "$EV/continuity.txt"
  log "continuity $1 pid=$PID"; }
step_mark(){ echo "$1 $2 $(date -u +%s)" >> "$EV/steps.tsv"; }
shot(){ adb exec-out screencap -p > "$EV/$1.png" 2>/dev/null; log "screenshot $1.png $(stat -c%s "$EV/$1.png" 2>/dev/null) bytes"; chain_add "$EV/$1.png" "$1.png"; }
uidump(){ adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
  adb pull /sdcard/ui.xml "$EV/ui-$1.xml" >/dev/null 2>&1 || true
  # Desensitize BEFORE hash-chaining: typed usernames/passwords never
  # enter evidence; accounts are A/B labels only.
  python3 - "$EV/ui-$1.xml" "${A_USER:-}" "${B_USER:-}" "${A_PASS:-}" "${B_PASS:-}" <<'PYEOF' || true
import sys
p, au, bu, ap, bp = sys.argv[1:6]
try: t = open(p, encoding='utf-8', errors='ignore').read()
except Exception: t = ''
for raw, lab in [(au, 'ACCOUNT-A'), (bu, 'ACCOUNT-B'), (ap, 'REDACTED'), (bp, 'REDACTED')]:
    if raw: t = t.replace(raw, lab)
open(p, 'w', encoding='utf-8').write(t)
PYEOF
  grep -oE '(text|content-desc)="[^"]+"' "$EV/ui-$1.xml" 2>/dev/null | sort -u > "$EV/ui-$1-texts.txt" || true
  chain_add "$EV/ui-$1.xml" "ui-$1.xml"; chain_add "$EV/ui-$1-texts.txt" "ui-$1-texts.txt"
  log "ui $1 texts: $(tr '\n' ' ' < "$EV/ui-$1-texts.txt" 2>/dev/null | head -c 400)"; }
tap_text(){ # regex tag
  uidump "$2-pre"
  XY=$(python3 - "$EV/ui-$2-pre.xml" "$1" <<'PYEOF'
import re,sys
try: x=open(sys.argv[1],encoding='utf-8',errors='ignore').read()
except Exception: x=''
cands=[]
for node in re.findall(r'<node [^>]*>',x):
    def attr(k):
        m=re.search(k+r'="([^"]*)"',node); return m.group(1) if m else ''
    label=attr('text') or attr('content-desc')
    b=re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"',node)
    if label and b and re.search(sys.argv[2],label):
        a,bb,c,d=map(int,b.groups())
        if c>a and d>bb:
            cands.append((attr('clickable')=='true',(c-a)*(d-bb),(a+c)//2,(bb+d)//2))
if cands:
    cands.sort(key=lambda z:(not z[0],z[1]))
    print(cands[0][2],cands[0][3])
PYEOF
)
  if [ -z "$XY" ]; then log "tap_text $2 NOT FOUND /$1/"; return 1; fi
  log "tap_text $2 xy=$XY"; adb shell input tap $XY; sleep 3; return 0; }
field_xy(){ # nth EditText in dump file
  python3 - "$1" "$2" <<'PYEOF'
import re,sys
try: x=open(sys.argv[1],encoding='utf-8',errors='ignore').read()
except Exception: x=''
eds=[]
for node in re.findall(r'<node [^>]*>',x):
    if 'class="android.widget.EditText"' in node:
        b=re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"',node)
        if b: eds.append(tuple(map(int,b.groups())))
i=int(sys.argv[2])
if i<len(eds):
    a,b,c,d=eds[i]; print((a+c)//2,(b+d)//2)
PYEOF
}
login_ui(){ # user pass tag
  tap_text '重新登录' "$3-relogin" || true
  sleep 4; shot "$3-login-form"; uidump "$3-form"
  XY=$(field_xy "$EV/ui-$3-form.xml" 0); [ -n "$XY" ] && adb shell input tap $XY && sleep 1
  adb shell input text "$1"; sleep 1
  # TAB to password field: tapping stale coords after keyboard shifts the
  # dialog lands outside it and cancels the login prompt.
  adb shell input keyevent 61; sleep 1
  adb shell input text "$2"; sleep 1
  # No filled-form screenshot: it would show the typed username in
  # evidence (desensitization); the UI dump is scrubbed before upload.
  uidump "$3-filled"
  tap_text '^登录$' "$3-submit" || true
  sleep 12; shot "$3-after-login"; uidump "$3-after"
}
# Expected preset device display name (same derivation as provision /
# native-authority-assembly): 'QFRemote 设备 <last4 of qfd id>'.
DEV_NAME=$(python3 -c "
import json,hashlib
d=json.load(open('$S/accounts.json'))['preset']['deviceId']
q='qfd_'+hashlib.sha256(('qfr.device/1\ngate1ci-isolated\n'+d).encode()).hexdigest()[:32]
print('QFRemote 设备 '+q[-4:])")
log "expected preset device name suffix ${DEV_NAME##* }"
A_USER=$(python3 -c "import json;print(json.load(open('$S/accounts.json'))['A']['user'])")
A_PASS=$(python3 -c "import json;print(json.load(open('$S/accounts.json'))['A']['pass'])")
B_USER=$(python3 -c "import json;print(json.load(open('$S/accounts.json'))['B']['user'])")
B_PASS=$(python3 -c "import json;print(json.load(open('$S/accounts.json'))['B']['pass'])")
adb wait-for-device
adb shell getprop ro.build.version.release > "$EV/device.txt"
adb shell getprop ro.product.model >> "$EV/device.txt"; cat "$EV/device.txt"
# --- trust: isolated CA into emulator system store (CI only) ---
# Route A (primary): -writable-system + adb remount + reboot, then push CA
# and hosts straight into the writable /system overlay (visible in every
# mount namespace, correct labels). Dart HttpClient on Android loads
# /system/etc/security/cacerts; Java/Conscrypt loads the APEX store, which
# the test-build networkSecurityConfig covers for app.qfremote.top.
# Route B (belt): bind a /data copy of APEX cacerts+CA over both cacerts
# paths inside zygote namespaces (source on /data is visible there; a tmpfs
# mounted in the shell namespace is NOT, mounts are private).
adb root > "$EV/adb-root.txt" 2>&1 || true; sleep 3; adb wait-for-device
adb remount > "$EV/adb-remount.txt" 2>&1 || true; cat "$EV/adb-remount.txt"
printf '127.0.0.1 localhost\n::1 ip6-localhost\n10.0.2.2 app.qfremote.top\n' > /tmp/gate1ci-hosts
HASH=$(openssl x509 -inform PEM -subject_hash_old -in "$S/ca.pem" | head -1)
cp "$S/ca.pem" "/tmp/$HASH.0"
adb push /tmp/gate1ci-hosts /data/local/tmp/hosts > "$EV/hosts-push.txt" 2>&1
adb push "/tmp/$HASH.0" "/data/local/tmp/$HASH.0" > "$EV/ca-push.txt" 2>&1
if grep -qi 'reboot' "$EV/adb-remount.txt"; then
  log "remount needs reboot; rebooting emulator"
  adb reboot || true
  adb wait-for-device
  for i in $(seq 1 60); do
    [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break; sleep 5
  done
  log "boot_completed after reboot"
  adb root >> "$EV/adb-root.txt" 2>&1 || true; sleep 3; adb wait-for-device
  adb remount >> "$EV/adb-remount.txt" 2>&1 || true; cat "$EV/adb-remount.txt"
fi
cat > /tmp/gate1ci-ca.sh <<'EOS'
#!/system/bin/sh
HASH=$1
set -x
id; getenforce
ls -Zd /apex/com.android.conscrypt/cacerts /system/etc/security/cacerts
readlink /system/etc/security/cacerts || true
ls /apex/com.android.conscrypt/cacerts | wc -l
# Route A: direct into writable /system overlay
cp /data/local/tmp/hosts /system/etc/hosts; echo hosts_cp_rc=$?
cp /data/local/tmp/$HASH.0 /system/etc/security/cacerts/$HASH.0; echo ca_cp_rc=$?
chmod 644 /system/etc/hosts /system/etc/security/cacerts/$HASH.0
chown root:root /system/etc/hosts /system/etc/security/cacerts/$HASH.0
chcon u:object_r:system_file:s0 /system/etc/hosts /system/etc/security/cacerts/$HASH.0 || true
ls -lZ /system/etc/security/cacerts/$HASH.0; echo system_ls_rc=$?
cat /system/etc/hosts
# Route B: /data copy bound into zygote namespaces over APEX + system paths
rm -rf /data/local/tmp/ca-copy; mkdir -p /data/local/tmp/ca-copy
cp /apex/com.android.conscrypt/cacerts/* /data/local/tmp/ca-copy/
cp /data/local/tmp/$HASH.0 /data/local/tmp/ca-copy/
chown -R root:root /data/local/tmp/ca-copy; chmod 755 /data/local/tmp/ca-copy; chmod 644 /data/local/tmp/ca-copy/*
chcon -R u:object_r:system_file:s0 /data/local/tmp/ca-copy || true
for NAME in zygote zygote64; do
  for Z in $(pidof $NAME); do
    echo "bind cacerts into $NAME pid=$Z"
    nsenter --mount=/proc/$Z/ns/mnt -- /bin/mount --bind /data/local/tmp/ca-copy /apex/com.android.conscrypt/cacerts; echo apex_bind_rc=$?
    nsenter --mount=/proc/$Z/ns/mnt -- /bin/mount --bind /data/local/tmp/ca-copy /system/etc/security/cacerts; echo system_bind_rc=$?
    nsenter --mount=/proc/$Z/ns/mnt -- ls /apex/com.android.conscrypt/cacerts/$HASH.0; echo zygote_ls_rc=$?
    nsenter --mount=/proc/$Z/ns/mnt -- cat /system/etc/hosts; echo zygote_hosts_rc=$?
  done
done
ls /apex/com.android.conscrypt/cacerts/$HASH.0; echo shell_apex_ls_rc=$?
EOS
adb push /tmp/gate1ci-ca.sh /data/local/tmp/gate1ci-ca.sh >> "$EV/ca-push.txt" 2>&1
adb shell "sh /data/local/tmp/gate1ci-ca.sh $HASH" > "$EV/ca-inject.txt" 2>&1 || true
cat "$EV/ca-inject.txt"
if grep -qE 'system_ls_rc=0|zygote_ls_rc=0' "$EV/ca-inject.txt"; then verdict ca-injected 1 "$HASH"; else verdict ca-injected 0 "$HASH"; fi
cp "$EV/ca-inject.txt" "$EV/hosts.txt"
adb shell ping -c1 -W3 app.qfremote.top > "$EV/ping.txt" 2>&1 || true; cat "$EV/ping.txt"
adb shell "toybox wget -qO- https://app.qfremote.top/health; echo rc=\$?" > "$EV/wget-health.txt" 2>&1 || true; cat "$EV/wget-health.txt"
# --- install + launch ---
adb uninstall "$PKG" >/dev/null 2>&1 || true
OUT=$(adb install apks/gate1ci.apk 2>&1); echo "$OUT" | tee "$EV/install.txt"
echo "$OUT" | grep -qx Success && verdict clean-install 1 "" || verdict clean-install 0 "$OUT"
adb logcat -c || true
adb shell am start -n "$PKG/.MainActivity" >/dev/null 2>&1; sleep 12
for i in 1 2 3; do uidump anr-check; if grep -q "isn't responding" "$EV/ui-anr-check-texts.txt"; then tap_text '^Wait$' anr-wait || true; sleep 5; adb shell am start -n "$PKG/.MainActivity" >/dev/null 2>&1; sleep 10; else break; fi; done
shot 01-first; uidump 01-first; continuity 01-first
APPPID=$(adb shell pidof "$PKG" | tr -d '\r' | awk '{print $1}')
echo "apppid=$APPPID" | tee "$EV/app-namespace.txt"
adb shell "ls /proc/$APPPID/root/apex/com.android.conscrypt/cacerts/$HASH.0; echo app_apex_ls_rc=\$?; ls /proc/$APPPID/root/system/etc/security/cacerts/$HASH.0; echo app_system_ls_rc=\$?; cat /proc/$APPPID/root/system/etc/hosts" >> "$EV/app-namespace.txt" 2>&1 || true
cat "$EV/app-namespace.txt"
grep -qE 'app_(apex|system)_ls_rc=0' "$EV/app-namespace.txt" && verdict ca-in-app-namespace 1 "pid=$APPPID" || verdict ca-in-app-namespace 0 "pid=$APPPID"
if grep -q '重新登录' "$EV/ui-01-first-texts.txt" && ! grep -q '连接服务暂时无法核对' "$EV/ui-01-first-texts.txt"; then
  verdict gateway-marker-ok 1 ""; else verdict gateway-marker-ok 0 "see ui-01-first-texts"; fi
# --- login A ---
step_mark login-a start; login_ui "$A_USER" "$A_PASS" 02-a; step_mark login-a end; continuity 02-a-after
if grep -q '选择设备查看' "$EV/ui-02-a-after-texts.txt" && grep -q '当前显示 1 台' "$EV/ui-02-a-after-texts.txt" && grep -qF "$DEV_NAME" "$EV/ui-02-a-after-texts.txt" && ! grep -q '暂无可查看设备' "$EV/ui-02-a-after-texts.txt" && ! grep -q '重新登录以查看设备' "$EV/ui-02-a-after-texts.txt"; then
  verdict login-a-positive-device 1 "preset-device-displayed-for-A"; else verdict login-a-positive-device 0 "see ui-02-a-after-texts"; fi
# --- logout A, login B (switch account) ---
step_mark logout-a start
tap_text '退出登录' 03-logout-a || tap_text '退出并返回登录' 03-logout-a2 || true
sleep 5; shot 03-after-logout-a; uidump 03-after-logout-a; step_mark logout-a end; continuity 03-after-logout-a
if grep -q '重新登录以查看设备' "$EV/ui-03-after-logout-a-texts.txt" && grep -q '退出登录' "$EV/ui-02-a-after-texts.txt" && ! grep -qF "$DEV_NAME" "$EV/ui-03-after-logout-a-texts.txt"; then verdict logout-a 1 "device-hidden-after-logout"; else verdict logout-a 0 ""; fi
step_mark login-b start; login_ui "$B_USER" "$B_PASS" 04-b; step_mark login-b end; continuity 04-b-after
if grep -q '暂无可查看设备' "$EV/ui-04-b-after-texts.txt" && ! grep -qF "$DEV_NAME" "$EV/ui-04-b-after-texts.txt" && ! grep -q '当前显示 1 台' "$EV/ui-04-b-after-texts.txt" && ! grep -q '重新登录以查看设备' "$EV/ui-04-b-after-texts.txt"; then
  verdict login-b-device-invisible 1 "preset-device-not-visible-to-B"; else verdict login-b-device-invisible 0 "see ui-04-b-after-texts"; fi
step_mark logout-b start
tap_text '退出登录' 05-logout-b || tap_text '退出并返回登录' 05-logout-b2 || true
sleep 5; shot 05-after-logout-b; uidump 05-after-logout-b; step_mark logout-b end; continuity 05-after-logout-b
if grep -q '重新登录以查看设备' "$EV/ui-05-after-logout-b-texts.txt"; then verdict logout-b 1 ""; else verdict logout-b 0 ""; fi
# --- offline: login attempt must fail honestly ---
adb shell svc wifi disable; adb shell svc data disable; adb shell 'iptables -A OUTPUT -d 10.0.2.2 -p tcp --dport 443 -j DROP; iptables -L OUTPUT -n' > "$EV/offline-iptables.txt" 2>&1; cat "$EV/offline-iptables.txt"; sleep 3
step_mark offline start; login_ui "$A_USER" "$A_PASS" 06-offline; step_mark offline end; continuity 06-offline-after
if grep -q '登录未完成' "$EV/ui-06-offline-after-texts.txt" && ! grep -qE '退出登录' "$EV/ui-06-offline-after-texts.txt" && ! grep -qF "$DEV_NAME" "$EV/ui-06-offline-after-texts.txt"; then
  verdict offline-no-fake-login 1 "honest-failure-text-present";
else verdict offline-no-fake-login 0 "texts=$(tr '\n' ' ' < "$EV/ui-06-offline-after-texts.txt" | head -c 300)"; fi
# --- back online: login A recovers ---
adb shell 'iptables -D OUTPUT -d 10.0.2.2 -p tcp --dport 443 -j DROP' || true; adb shell svc wifi enable; adb shell svc data enable; sleep 8
# Same-interface recovery: do NOT force-stop/relaunch. The offline failure
# screen must still be the live screen in the same process; relogin from it.
shot 07-recovered-first; uidump 07-recovered-first; continuity 07-recovered-first
if grep -q '登录未完成' "$EV/ui-07-recovered-first-texts.txt" && grep -q '重新登录以查看设备' "$EV/ui-07-recovered-first-texts.txt"; then
  verdict recovery-same-screen 1 "offline-failure-screen-still-live";
else verdict recovery-same-screen 0 "texts=$(tr '\n' ' ' < "$EV/ui-07-recovered-first-texts.txt" | head -c 300)"; fi
step_mark recovery start; login_ui "$A_USER" "$A_PASS" 08-recovered; step_mark recovery end; continuity 08-recovered-after
if grep -q '选择设备查看' "$EV/ui-08-recovered-after-texts.txt" && grep -q '当前显示 1 台' "$EV/ui-08-recovered-after-texts.txt" && grep -qF "$DEV_NAME" "$EV/ui-08-recovered-after-texts.txt" && ! grep -q '暂无可查看设备' "$EV/ui-08-recovered-after-texts.txt"; then
  verdict online-recovery-positive-device-a 1 "preset-device-still-displayed-for-A-after-recovery"; else verdict online-recovery-positive-device-a 0 "see ui-08-recovered-after-texts"; fi
adb logcat -d > "$EV/logcat-full.txt" 2>&1 || true
CRASH=$(grep -cE 'FATAL EXCEPTION|AndroidRuntime.*Process: com.qfremote' "$EV/logcat-full.txt" || true)
[ "$CRASH" = 0 ] && verdict no-crash 1 "" || verdict no-crash 0 "crash=$CRASH"
PIDS=$(grep -oE 'pid=[0-9]+' "$EV/continuity.txt" | sort -u | wc -l)
NPID=$(grep -cE 'pid=[0-9]+' "$EV/continuity.txt")
[ "$PIDS" = 1 ] && [ "$NPID" -ge 7 ] && verdict same-process-continuous 1 "checkpoints=$NPID distinct-pids=$PIDS" || verdict same-process-continuous 0 "checkpoints=$NPID distinct-pids=$PIDS"
INSTS=$(grep -oE 'install=\[[^]]*\]' "$EV/continuity.txt" | sort -u | wc -l)
[ "$INSTS" = 1 ] && verdict same-install-continuous 1 "distinct-install-stamps=$INSTS" || verdict same-install-continuous 0 "distinct-install-stamps=$INSTS"
log "chain-head $CHAIN entries=$(wc -l < "$EV/chain.txt")"
log "OVERALL $([ $FAIL = 0 ] && echo PASS || echo FAIL)"
exit $FAIL
