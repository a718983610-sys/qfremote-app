#!/usr/bin/env bash
# Gate8 Android same-package witness in emulator, ONE formal APK file:
#  (1) clean install -> first screen -> login A against isolated stack
#      (public ids aligned with prod, issuer key isolated) must fail
#      honestly: no fake login, no device list. Server-side arrival is
#      checked by the workflow from ext/register logs.
#  (2) uninstall -> install 2.4.4 -> launch -> plant data marker ->
#      cover-install formal APK (firstInstallTime unchanged, marker kept,
#      versionCode 30001, cold start) -> downgrade -r must refuse ->
#      -r -d measured -> uninstall -> reinstall 2.4.4 launch.
#  (3) emulator ss sampling for :8443 during the whole session (runner
#      tcpdump tcp port 8443 is handled by the workflow).
set -u
PKG=com.qfremote.android; EV=gate8-evidence; S="$GATE1CI_STACK"
mkdir -p "$EV"; SUM="$EV/ui-summary.txt"; : > "$SUM"; FAIL=0
log(){ echo "[$(date -u +%H:%M:%S)] $*" | tee -a "$SUM"; }
verdict(){ if [ "$2" = 1 ]; then log "PASS $1 $3"; else log "FAIL $1 $3"; FAIL=1; fi; }
shot(){ adb exec-out screencap -p > "$EV/$1.png" 2>/dev/null; log "screenshot $1.png $(stat -c%s "$EV/$1.png" 2>/dev/null) bytes"; }
uidump(){ adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
  adb pull /sdcard/ui.xml "$EV/ui-$1.xml" >/dev/null 2>&1 || true
  python3 - "$EV/ui-$1.xml" "${A_USER:-}" "${A_PASS:-}" <<'PYEOF' || true
import sys
p, au, ap = sys.argv[1:4]
try: t = open(p, encoding='utf-8', errors='ignore').read()
except Exception: t = ''
for raw, lab in [(au, 'ACCOUNT-A'), (ap, 'REDACTED')]:
    if raw: t = t.replace(raw, lab)
open(p, 'w', encoding='utf-8').write(t)
PYEOF
  grep -oE '(text|content-desc)="[^"]+"' "$EV/ui-$1.xml" 2>/dev/null | sort -u > "$EV/ui-$1-texts.txt" || true
  log "ui $1 texts: $(tr '\n' ' ' < "$EV/ui-$1-texts.txt" 2>/dev/null | head -c 400)"; }
tap_text(){ uidump "$2-pre"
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
        if c>a and d>bb: cands.append((attr('clickable')=='true',(c-a)*(d-bb),(a+c)//2,(bb+d)//2))
if cands:
    cands.sort(key=lambda z:(not z[0],z[1])); print(cands[0][2],cands[0][3])
PYEOF
)
  if [ -z "$XY" ]; then log "tap_text $2 NOT FOUND /$1/"; return 1; fi
  log "tap_text $2 xy=$XY"; adb shell input tap $XY; sleep 3; return 0; }
field_xy(){ python3 - "$1" "$2" <<'PYEOF'
import re,sys
try: x=open(sys.argv[1],encoding='utf-8',errors='ignore').read()
except Exception: x=''
eds=[]
for node in re.findall(r'<node [^>]*>',x):
    if 'class="android.widget.EditText"' in node:
        b=re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"',node)
        if b: eds.append(tuple(map(int,b.groups())))
i=int(sys.argv[2])
if i<len(eds): a,b,c,d=eds[i]; print((a+c)//2,(b+d)//2)
PYEOF
}
pkg_field(){ adb shell dumpsys package "$PKG" 2>/dev/null | grep -m1 -E "$1" | tr -d '\r' | sed 's/^ *//'; }
launch(){ adb shell am start -n "$PKG/.MainActivity" >/dev/null 2>&1; sleep 12
  for i in 1 2 3; do uidump anr-check
    if grep -q "isn't responding" "$EV/ui-anr-check-texts.txt"; then tap_text '^Wait$' anr-wait || true; sleep 5
      adb shell am start -n "$PKG/.MainActivity" >/dev/null 2>&1; sleep 10; else break; fi; done; }
A_USER=$(python3 -c "import json;print(json.load(open('$S/accounts.json'))['A']['user'])")
A_PASS=$(python3 -c "import json;print(json.load(open('$S/accounts.json'))['A']['pass'])")
adb wait-for-device
adb shell getprop ro.build.version.release > "$EV/device.txt"
adb shell getprop ro.product.model >> "$EV/device.txt"; cat "$EV/device.txt"
# --- trust: isolated CA + hosts into emulator system store (CI only).
# The formal APK itself carries NO networkSecurityConfig variant; this
# only lets the emulator reach the isolated stack as app.qfremote.top.
adb root > "$EV/adb-root.txt" 2>&1 || true; sleep 3; adb wait-for-device
adb remount > "$EV/adb-remount.txt" 2>&1 || true; cat "$EV/adb-remount.txt"
printf '127.0.0.1 localhost\n::1 ip6-localhost\n10.0.2.2 app.qfremote.top\n' > /tmp/gate8ci-hosts
HASH=$(openssl x509 -inform PEM -subject_hash_old -in "$S/ca.pem" | head -1)
cp "$S/ca.pem" "/tmp/$HASH.0"
adb push /tmp/gate8ci-hosts /data/local/tmp/hosts > "$EV/hosts-push.txt" 2>&1
adb push "/tmp/$HASH.0" "/data/local/tmp/$HASH.0" > "$EV/ca-push.txt" 2>&1
if grep -qi 'reboot' "$EV/adb-remount.txt"; then
  adb reboot || true; adb wait-for-device
  for i in $(seq 1 60); do [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break; sleep 5; done
  adb root >> "$EV/adb-root.txt" 2>&1 || true; sleep 3; adb wait-for-device
  adb remount >> "$EV/adb-remount.txt" 2>&1 || true; cat "$EV/adb-remount.txt"
fi
cat > /tmp/gate8ci-ca.sh <<'EOS'
#!/system/bin/sh
HASH=$1
set -x
cp /data/local/tmp/hosts /system/etc/hosts; echo hosts_cp_rc=$?
cp /data/local/tmp/$HASH.0 /system/etc/security/cacerts/$HASH.0; echo ca_cp_rc=$?
chmod 644 /system/etc/hosts /system/etc/security/cacerts/$HASH.0
chown root:root /system/etc/hosts /system/etc/security/cacerts/$HASH.0
chcon u:object_r:system_file:s0 /system/etc/hosts /system/etc/security/cacerts/$HASH.0 || true
ls -lZ /system/etc/security/cacerts/$HASH.0; echo system_ls_rc=$?
rm -rf /data/local/tmp/ca-copy; mkdir -p /data/local/tmp/ca-copy
cp /apex/com.android.conscrypt/cacerts/* /data/local/tmp/ca-copy/
cp /data/local/tmp/$HASH.0 /data/local/tmp/ca-copy/
chown -R root:root /data/local/tmp/ca-copy; chmod 755 /data/local/tmp/ca-copy; chmod 644 /data/local/tmp/ca-copy/*
chcon -R u:object_r:system_file:s0 /data/local/tmp/ca-copy || true
for NAME in zygote zygote64; do
  for Z in $(pidof $NAME); do
    nsenter --mount=/proc/$Z/ns/mnt -- /bin/mount --bind /data/local/tmp/ca-copy /apex/com.android.conscrypt/cacerts; echo apex_bind_rc=$?
    nsenter --mount=/proc/$Z/ns/mnt -- /bin/mount --bind /data/local/tmp/ca-copy /system/etc/security/cacerts; echo system_bind_rc=$?
    nsenter --mount=/proc/$Z/ns/mnt -- ls /apex/com.android.conscrypt/cacerts/$HASH.0; echo zygote_ls_rc=$?
  done
done
EOS
adb push /tmp/gate8ci-ca.sh /data/local/tmp/gate8ci-ca.sh >> "$EV/ca-push.txt" 2>&1
adb shell "sh /data/local/tmp/gate8ci-ca.sh $HASH" > "$EV/ca-inject.txt" 2>&1 || true
cat "$EV/ca-inject.txt"
grep -qE 'system_ls_rc=0|zygote_ls_rc=0' "$EV/ca-inject.txt" && verdict ca-injected 1 "$HASH" || verdict ca-injected 0 "$HASH"
# --- (3) ss sampling for :8443 across the whole session ---
( while [ ! -f "$EV/.ss-stop" ]; do
    echo "== $(date -u +%H:%M:%S)"; adb shell ss -tnp 2>/dev/null | tr -d '\r'
    sleep 5
  done ) > "$EV/ss-samples.txt" 2>&1 &
SS_PID=$!
# --- (1) formal APK clean install + honest login failure ---
sha256sum apks/formal.apk | tee "$EV/formal-apk-sha256-before.txt"
adb uninstall "$PKG" >/dev/null 2>&1 || true
OUT=$(adb install apks/formal.apk 2>&1); echo "$OUT" | tee "$EV/install-formal.txt"
echo "$OUT" | grep -qx Success && verdict formal-clean-install 1 "" || verdict formal-clean-install 0 "$OUT"
pkg_field 'versionCode|versionName|firstInstallTime' | tee "$EV/formal-pkg.txt"
adb logcat -c || true
launch; shot 01-first; uidump 01-first
if grep -q '重新登录' "$EV/ui-01-first-texts.txt"; then verdict formal-first-screen 1 "relogin-entry-present"
else verdict formal-first-screen 0 "see ui-01-first-texts"; fi
tap_text '重新登录' 02-relogin || true; sleep 4; shot 02-login-form; uidump 02-form
XY=$(field_xy "$EV/ui-02-form.xml" 0); [ -n "$XY" ] && adb shell input tap $XY && sleep 1
adb shell input text "$A_USER"; sleep 1
adb shell input keyevent 61; sleep 1
adb shell input text "$A_PASS"; sleep 1
uidump 02-filled
tap_text '^登录$' 02-submit || true
sleep 15; shot 02-after-login; uidump 02-after
if ! grep -qE '选择设备查看|当前显示 [0-9]+ 台|退出登录' "$EV/ui-02-after-texts.txt" \
   && grep -qE '登录未完成|重新登录|无法|失败|核对' "$EV/ui-02-after-texts.txt"; then
  verdict formal-login-honest-failure 1 "no-fake-login-no-device"
else verdict formal-login-honest-failure 0 "texts=$(tr '\n' ' ' < "$EV/ui-02-after-texts.txt" | head -c 300)"; fi
# --- (2) 2.4.4 cover install / rollback with the SAME formal APK ---
adb uninstall "$PKG" > "$EV/uninstall-formal.txt" 2>&1 || true
OUT=$(adb install apks/old244.apk 2>&1); echo "$OUT" | tee "$EV/install-244.txt"
echo "$OUT" | grep -qx Success && verdict install-244 1 "" || verdict install-244 0 "$OUT"
launch; shot 03-244-first; uidump 03-244-first
FIRST1=$(pkg_field 'firstInstallTime'); VC1=$(pkg_field 'versionCode')
echo "before-cover $FIRST1 $VC1" | tee "$EV/cover-before.txt"
adb shell "mkdir -p /data/data/$PKG/files && printf gate8-marker-20270102 > /data/data/$PKG/files/gate8-marker.txt && chmod 644 /data/data/$PKG/files/gate8-marker.txt" \
  > "$EV/marker-plant.txt" 2>&1 || true
adb shell "cat /data/data/$PKG/files/gate8-marker.txt" > "$EV/marker-before.txt" 2>&1 || true
grep -q gate8-marker-20270102 "$EV/marker-before.txt" && verdict marker-planted 1 "simulated-data-root-write" || verdict marker-planted 0 "see marker-before"
OUT=$(adb install -r apks/formal.apk 2>&1); echo "$OUT" | tee "$EV/cover-install.txt"
echo "$OUT" | grep -qx Success && verdict cover-install-formal 1 "" || verdict cover-install-formal 0 "$OUT"
FIRST2=$(pkg_field 'firstInstallTime'); VC2=$(pkg_field 'versionCode')
echo "after-cover $FIRST2 $VC2" | tee "$EV/cover-after.txt"
[ "$FIRST1" = "$FIRST2" ] && [ -n "$FIRST1" ] && verdict cover-firstInstallTime-unchanged 1 "$FIRST2" || verdict cover-firstInstallTime-unchanged 0 "before=[$FIRST1] after=[$FIRST2]"
echo "$VC2" | grep -q '30001' && verdict cover-versionCode-30001 1 "$VC2" || verdict cover-versionCode-30001 0 "$VC2"
adb shell "cat /data/data/$PKG/files/gate8-marker.txt" > "$EV/marker-after-cover.txt" 2>&1 || true
grep -q gate8-marker-20270102 "$EV/marker-after-cover.txt" && verdict cover-marker-kept 1 "" || verdict cover-marker-kept 0 "see marker-after-cover"
launch; shot 04-covered-first; uidump 04-covered-first
adb shell pidof "$PKG" > "$EV/covered-pid.txt" 2>&1 || true
[ -s "$EV/covered-pid.txt" ] && verdict covered-cold-start 1 "pid=$(cat "$EV/covered-pid.txt")" || verdict covered-cold-start 0 "no pid"
OUT=$(adb install -r apks/old244.apk 2>&1); echo "$OUT" | tee "$EV/downgrade-r.txt"
echo "$OUT" | grep -qiE 'INSTALL_FAILED_VERSION_DOWNGRADE|downgrade' && verdict downgrade-r-refused 1 "" || verdict downgrade-r-refused 0 "$OUT"
OUT=$(adb install -r -d apks/old244.apk 2>&1); echo "$OUT" | tee "$EV/downgrade-rd.txt"
if echo "$OUT" | grep -qx Success; then verdict downgrade-rd-measured 1 "success"
else verdict downgrade-rd-measured 1 "refused: $OUT"; fi
VC3=$(pkg_field 'versionCode'); echo "after-rd $VC3" | tee "$EV/after-rd.txt"
adb uninstall "$PKG" > "$EV/uninstall-covered.txt" 2>&1 || true
OUT=$(adb install apks/old244.apk 2>&1); echo "$OUT" | tee "$EV/reinstall-244.txt"
echo "$OUT" | grep -qx Success && verdict reinstall-244 1 "" || verdict reinstall-244 0 "$OUT"
adb shell "cat /data/data/$PKG/files/gate8-marker.txt" > "$EV/marker-after-reinstall.txt" 2>&1 || true
grep -q gate8-marker-20270102 "$EV/marker-after-reinstall.txt" \
  && log "NOTE marker survived uninstall+reinstall (unexpected, recorded)" \
  || log "NOTE marker gone after uninstall+reinstall (data not kept, recorded)"
launch; shot 05-244-again; uidump 05-244-again
adb shell pidof "$PKG" > "$EV/reinstall-pid.txt" 2>&1 || true
[ -s "$EV/reinstall-pid.txt" ] && verdict reinstall-244-launch 1 "" || verdict reinstall-244-launch 0 "no pid"
sha256sum apks/formal.apk | tee "$EV/formal-apk-sha256-after.txt"
cmp -s "$EV/formal-apk-sha256-before.txt" "$EV/formal-apk-sha256-after.txt" \
  && verdict same-formal-apk-file 1 "" || verdict same-formal-apk-file 0 "hash changed"
# --- (3) ss verdict ---
touch "$EV/.ss-stop"; sleep 6; kill $SS_PID 2>/dev/null || true
SS_HITS=$(grep -c ':8443' "$EV/ss-samples.txt" || true)
SS_ROUNDS=$(grep -c '^== ' "$EV/ss-samples.txt" || true)
[ "$SS_HITS" = 0 ] && verdict emulator-ss-zero-8443 1 "rounds=$SS_ROUNDS hits=0" || verdict emulator-ss-zero-8443 0 "rounds=$SS_ROUNDS hits=$SS_HITS"
adb logcat -d > "$EV/logcat-full.txt" 2>&1 || true
CRASH=$(grep -cE 'FATAL EXCEPTION|AndroidRuntime.*Process: com.qfremote' "$EV/logcat-full.txt" || true)
[ "$CRASH" = 0 ] && verdict no-crash 1 "" || verdict no-crash 0 "crash=$CRASH"
log "OVERALL $([ $FAIL = 0 ] && echo PASS || echo FAIL)"
exit $FAIL
