#!/usr/bin/env bash
# Gate1 补齐B：隔离模拟器清装/覆盖/冷启/降级拒绝实走（CI 专用，不发布不上架）
# 输入: apks/locked-30001.apk apks/prod-2.4.4.apk（工作流已校验 SHA）
set -u
PKG=com.qfremote.android
EV=gate1-evidence
mkdir -p "$EV"
SUM="$EV/summary.txt"; : > "$SUM"
FAIL=0
log(){ echo "[$(date -u +%H:%M:%S)] $*" | tee -a "$SUM"; }
verdict(){ # name ok detail
  if [ "$2" = 1 ]; then log "PASS $1 $3"; else log "FAIL $1 $3"; FAIL=1; fi
}
shot(){ adb exec-out screencap -p > "$EV/$1.png" 2>/dev/null; log "screenshot $1.png $(stat -c%s "$EV/$1.png" 2>/dev/null) bytes"; }
pkginfo(){ adb shell dumpsys package "$PKG" 2>/dev/null | grep -E 'versionCode=|versionName=|firstInstallTime|lastUpdateTime|codePath=' | head -6; }
vcode(){ adb shell dumpsys package "$PKG" 2>/dev/null | sed -n 's/.*versionCode=\([0-9]*\).*/\1/p' | head -1; }
launch(){
  adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 > "$EV/monkey-$1.txt" 2>&1
  sleep 10
  adb shell dumpsys activity activities 2>/dev/null | grep -E 'topResumedActivity|mResumedActivity' | head -2 | tee "$EV/focus-$1.txt"
  adb shell pidof "$PKG" > "$EV/pid-$1.txt" 2>&1; log "pid($1)=$(cat "$EV/pid-$1.txt")"
}
coldstart(){ # tag
  adb shell am force-stop "$PKG"; sleep 2
  adb shell am start -W -n "$PKG/.MainActivity" > "$EV/coldstart-$1.txt" 2>&1 || \
    adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >> "$EV/coldstart-$1.txt" 2>&1
  sleep 8; cat "$EV/coldstart-$1.txt"
}


uidump(){ # tag -> $EV/ui-$1.xml
  adb shell uiautomator dump /sdcard/ui.xml > "$EV/uidump-$1.log" 2>&1 || true
  adb pull /sdcard/ui.xml "$EV/ui-$1.xml" >> "$EV/uidump-$1.log" 2>&1 || true
  grep -oE 'text="[^"]+"' "$EV/ui-$1.xml" 2>/dev/null | sort -u | tee "$EV/ui-$1-texts.txt"
}
tap_relogin(){ # tag: 点「重新登录以查看设备」，确认进账号密码登录表单
  uidump "$1-before"
  XY=$(python3 - "$EV/ui-$1-before.xml" <<'PYEOF'
import re,sys
try: x=open(sys.argv[1],encoding='utf-8',errors='ignore').read()
except Exception: x=''
m=re.search(r'text="[^"]*重新登录[^"]*"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"',x)
if m:
    a,b,c,d=map(int,m.groups()); print((a+c)//2,(b+d)//2)
PYEOF
)
  if [ -z "$XY" ]; then
    SIZE=$(adb shell wm size | sed -n 's/.*: \([0-9]*\)x\([0-9]*\).*/\1 \2/p' | head -1)
    XY=$(echo "$SIZE" | awk '{printf "%d %d", $1/2, $2*0.163}')
    log "relogin tap fallback-coords size=$SIZE xy=$XY"
  else
    log "relogin tap ui-coords xy=$XY"
  fi
  echo "$XY" > "$EV/relogin-tap-$1.txt"
  adb shell input tap $XY
  sleep 8
  shot "$1-after-relogin"
  uidump "$1-after"
  if grep -qE '密码|账号|用户名' "$EV/ui-$1-after-texts.txt" && ! grep -q '只读查看' "$EV/ui-$1-after-texts.txt"; then
    verdict "relogin-to-login-form-$1" 1 "texts=$(tr '\n' ' ' < "$EV/ui-$1-after-texts.txt")"
  else
    verdict "relogin-to-login-form-$1" 0 "texts=$(tr '\n' ' ' < "$EV/ui-$1-after-texts.txt" 2>/dev/null)"
  fi
}

adb wait-for-device
adb shell getprop ro.build.version.release > "$EV/device.txt"
adb shell getprop ro.product.model >> "$EV/device.txt"
adb shell getprop ro.product.cpu.abi >> "$EV/device.txt"
cat "$EV/device.txt"
adb logcat -c || true

# 0 前置：包不存在
adb uninstall "$PKG" > "$EV/00-pre-uninstall.txt" 2>&1 || true
if adb shell pm list packages | grep -q "package:$PKG"; then verdict pre-absent 0 "still present"; else verdict pre-absent 1 ""; fi

# 1 清装 30001
OUT=$(adb install apks/locked-30001.apk 2>&1); echo "$OUT" | tee "$EV/01-clean-install-30001.txt"
VC=$(vcode); pkginfo | tee "$EV/01-pkginfo.txt"
echo "$OUT" | grep -qx Success && [ "$VC" = "30001" ] && verdict clean-install-30001 1 "versionCode=$VC" || verdict clean-install-30001 0 "out=$OUT vc=$VC"
launch 01-clean; shot 01-clean-30001-launch
[ -s "$EV/pid-01-clean.txt" ] && verdict clean-launch 1 "" || verdict clean-launch 0 "no pid"
tap_relogin 01-clean
coldstart 01-clean; shot 02-clean-30001-coldstart
grep -qE 'TotalTime|Complete' "$EV/coldstart-01-clean.txt" && verdict clean-coldstart 1 "$(grep TotalTime "$EV/coldstart-01-clean.txt")" || verdict clean-coldstart 0 ""

# 2 卸 30001，装 2.4.4
adb uninstall "$PKG" | tee "$EV/03-uninstall-30001.txt"
OUT=$(adb install apks/prod-2.4.4.apk 2>&1); echo "$OUT" | tee "$EV/04-install-2.4.4.txt"
VC244=$(vcode); pkginfo | tee "$EV/04-pkginfo-2.4.4.txt"
FIRST244=$(adb shell dumpsys package "$PKG" | sed -n 's/.*firstInstallTime=//p' | head -1)
log "2.4.4 versionCode=$VC244 firstInstallTime=$FIRST244"
echo "$OUT" | grep -qx Success && [ -n "$VC244" ] && [ "$VC244" -lt 30001 ] && verdict install-2.4.4 1 "versionCode=$VC244" || verdict install-2.4.4 0 "out=$OUT vc=$VC244"
launch 04-244; shot 03-prod-2.4.4-launch
[ -s "$EV/pid-04-244.txt" ] && verdict launch-2.4.4 1 "" || verdict launch-2.4.4 0 "no pid"
adb shell am force-stop "$PKG"

# 3 覆盖安装 2.4.4 -> 30001（不卸载，数据保留判据 firstInstallTime 不变）
OUT=$(adb install -r apks/locked-30001.apk 2>&1); echo "$OUT" | tee "$EV/05-overlay-30001.txt"
VC=$(vcode); pkginfo | tee "$EV/05-pkginfo-overlay.txt"
FIRST_AFTER=$(adb shell dumpsys package "$PKG" | sed -n 's/.*firstInstallTime=//p' | head -1)
log "overlay versionCode=$VC firstInstallTime before=$FIRST244 after=$FIRST_AFTER"
echo "$OUT" | grep -qx Success && [ "$VC" = "30001" ] && verdict overlay-2.4.4-to-30001 1 "" || verdict overlay-2.4.4-to-30001 0 "out=$OUT vc=$VC"
[ "$FIRST244" = "$FIRST_AFTER" ] && verdict overlay-data-retained 1 "firstInstallTime unchanged" || verdict overlay-data-retained 0 "firstInstallTime changed"
launch 05-overlay; shot 04-overlay-30001-launch
[ -s "$EV/pid-05-overlay.txt" ] && verdict overlay-launch 1 "" || verdict overlay-launch 0 "no pid"
coldstart 05-overlay; shot 05-overlay-30001-coldstart
grep -qE 'TotalTime|Complete' "$EV/coldstart-05-overlay.txt" && verdict overlay-coldstart 1 "$(grep TotalTime "$EV/coldstart-05-overlay.txt")" || verdict overlay-coldstart 0 ""

# 4 降级拒绝：30001 上覆盖装 2.4.4（无 -d）必须失败且版本不变
OUT=$(adb install -r apks/prod-2.4.4.apk 2>&1); echo "$OUT" | tee "$EV/06-downgrade-attempt.txt"
VC=$(vcode); pkginfo | tee "$EV/06-pkginfo-after-downgrade.txt"
echo "$OUT" | grep -qiE 'INSTALL_FAILED_VERSION_DOWNGRADE|downgrade' && [ "$VC" = "30001" ] \
  && verdict downgrade-rejected 1 "still versionCode=$VC" || verdict downgrade-rejected 0 "out=$OUT vc=$VC"
launch 06-after-downgrade; shot 06-after-downgrade-reject-launch
[ -s "$EV/pid-06-after-downgrade.txt" ] && verdict post-downgrade-launch 1 "" || verdict post-downgrade-launch 0 "no pid"

adb logcat -d > "$EV/logcat-full.txt" 2>&1 || true
grep -iE 'FATAL EXCEPTION|AndroidRuntime.*qfremote|Process: com.qfremote' "$EV/logcat-full.txt" | head -20 > "$EV/logcat-crashes.txt" || true
log "crash-lines=$(wc -l < "$EV/logcat-crashes.txt")"
[ -s "$EV/logcat-crashes.txt" ] && verdict no-crash 0 "see logcat-crashes.txt" || verdict no-crash 1 ""
ls -la "$EV" | tee "$EV/file-list.txt"
log "OVERALL $([ $FAIL = 0 ] && echo PASS || echo FAIL)"
exit $FAIL
