#!/usr/bin/env bash
# Gate2 Wine 连续见证 v2：装线上2.4.4真包 -> 升3.0.0 -> 升3.0.1见证 ->
# 直接降级3.0.0(守卫拦截须快速退出不挂弹窗) -> 卸3.0.1+残留扫描 ->
# 回滚装2.4.4 -> 卸2.4.4+残留扫描 -> 装3.0.0 -> 卸3.0.0+完整残留扫描
# 用法: gate2-wine-chain.sh <setup-2.4.4.exe> <setup-3.0.0.exe> <setup-3.0.1.exe> <evidence-dir>
set -u
SETUP244="${1:?setup 2.4.4 path}"
SETUP300="${2:?setup 3.0.0 path}"
SETUP301="${3:?setup 3.0.1 path}"
EVID="${4:?evidence dir}"
: "${WINEPREFIX:?WINEPREFIX must be set (isolated prefix)}"
mkdir -p "$EVID"
LOG="$EVID/wine-chain.log"
INST_WIN='C:\QFRemote'
INST_DIR="$WINEPREFIX/drive_c/QFRemote"
export WINEDEBUG="${WINEDEBUG:--all}"
export WINEDLLOVERRIDES="${WINEDLLOVERRIDES:-mscoree,mshtml=}"
FAIL=0
say() { echo "[gate2] $*" | tee -a "$LOG"; }
pass() { say "PASS: $*"; }
fail() { say "FAIL: $*"; FAIL=1; }
check_file() { if [ -f "$1" ]; then pass "file exists: $1"; else fail "file missing: $1"; fi; }
check_no_path() { if [ ! -e "$1" ]; then pass "path absent: $1"; else fail "path still present: $1"; fi; }
reg_version() {
  local v
  v="$(timeout 60 wine reg query 'HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote' /v DisplayVersion 2>/dev/null \
    | tr -d '\r' | awk '/DisplayVersion/{print $NF}' | tail -1)"
  if [ -z "$v" ]; then
    v="$(timeout 60 wine reg query 'HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote' /v DisplayVersion 2>/dev/null \
      | tr -d '\r' | awk '/DisplayVersion/{print $NF}' | tail -1)"
  fi
  echo "$v"
}
expect_version() {
  local want="$1" label="$2" got
  got="$(reg_version)"
  say "$label DisplayVersion=$got (want $want)"
  if [ "$got" = "$want" ]; then pass "$label version"; else fail "$label version got=$got want=$want"; fi
}
run_setup() {
  local exe="$1" label="$2" tmo="${3:-600}" rc start end
  say "run $label: $exe /S /D=$INST_WIN timeout=${tmo}s"
  start=$(date +%s)
  timeout "$tmo" wine "$exe" /S "/D=$INST_WIN" >>"$LOG" 2>&1
  rc=$?
  end=$(date +%s)
  say "$label exit=$rc elapsed=$((end-start))s"
  sleep 5
  LAST_RC=$rc; LAST_ELAPSED=$((end-start))
  return $rc
}
find_uninstaller() {
  if [ -f "$INST_DIR/Uninstall QFRemote.exe" ]; then echo "$INST_DIR/Uninstall QFRemote.exe";
  else find "$WINEPREFIX/drive_c" -maxdepth 4 -iname 'Uninstall*.exe' 2>/dev/null | head -1; fi
}
run_uninstall() {
  local label="$1" rc i uninst
  uninst="$(find_uninstaller)"
  say "run $label: $uninst /S"
  if [ -z "$uninst" ]; then fail "$label uninstaller not found"; return 1; fi
  timeout 600 wine "$uninst" /S >>"$LOG" 2>&1
  rc=$?
  say "$label exit=$rc"
  for i in $(seq 1 30); do [ ! -e "$INST_DIR" ] && break; sleep 2; done
  return $rc
}
residue_scan() {
  local label="$1" hard="${2:-1}" out="$EVID/residue-$1.txt" found=0
  : > "$out"
  {
    echo "== residue scan $label $(date -u +%FT%TZ) =="
    for d in "drive_c/QFRemote" "drive_c/ProgramData/QFR" "drive_c/ProgramData/QFRemote" \
             "drive_c/users"/*/AppData/Local/Programs/QFRemote \
             "drive_c/users"/*/AppData/Roaming/QFRemote \
             "drive_c/users"/*/AppData/Local/QFRemote; do
      for p in "$WINEPREFIX"/$d; do
        if [ -e "$p" ]; then echo "DIR-RESIDUE $p"; find "$p" | head -50; found=1; fi
      done
    done
    for k in 'HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote' \
             'HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote' \
             'HKLM\SOFTWARE\QFR' 'HKCU\Software\QFRemote'; do
      if timeout 60 wine reg query "$k" /s >>"$out.reg" 2>/dev/null; then
        echo "REG-RESIDUE $k"; cat "$out.reg"; found=1
      fi
      rm -f "$out.reg"
    done
    echo "-- services matching QF --"
    timeout 60 wine reg query 'HKLM\SYSTEM\CurrentControlSet\Services' 2>/dev/null \
      | tr -d '\r' | grep -i 'qf' > "$out.svc" || true
    if [ -s "$out.svc" ]; then echo "SVC-RESIDUE"; cat "$out.svc"; found=1; fi
    rm -f "$out.svc"
    echo "-- scheduled tasks matching QF --"
    find "$WINEPREFIX/drive_c/windows/system32/tasks" -iname '*qf*' 2>/dev/null > "$out.task" || true
    if [ -s "$out.task" ]; then echo "TASK-RESIDUE"; cat "$out.task"; found=1; fi
    rm -f "$out.task"
    echo "found=$found"
  } >> "$out" 2>&1
  cat "$out" >> "$LOG"
  if [ "$found" = 0 ]; then pass "residue scan $label clean";
  elif [ "$hard" = 1 ]; then fail "residue scan $label found residue (see residue-$label.txt)";
  else say "WARN: residue scan $label found residue (recorded, not gated)"; fi
}
say "=== init wine prefix $WINEPREFIX ==="
timeout 300 wineboot --init >>"$LOG" 2>&1; say "wineboot exit=$?"
timeout 60 wineserver -w 2>/dev/null || true
for f in "$SETUP244" "$SETUP300" "$SETUP301"; do
  say "installer $f bytes=$(wc -c < "$f") sha256=$(sha256sum "$f" | awk '{print $1}')"
done
say "=== scenario 1 install online 2.4.4 real package ==="
run_setup "$SETUP244" "install-2.4.4" || fail "install 2.4.4 exit"
check_file "$INST_DIR/QFRemote.exe"
expect_version "2.4.4" "install-2.4.4"
echo "gate2-user-marker" > "$INST_DIR/gate2-marker.txt"
ls -la "$INST_DIR" >>"$LOG" 2>&1 || true
say "=== scenario 2 upgrade 2.4.4 -> 3.0.0 ==="
run_setup "$SETUP300" "upgrade-3.0.0" || fail "upgrade 3.0.0 exit"
check_file "$INST_DIR/QFRemote.exe"
check_file "$INST_DIR/host/node.exe"
check_file "$INST_DIR/LEA/QFRLEA.exe"
check_file "$INST_DIR/Lock/app/QFLockService.exe"
check_file "$INST_DIR/Uninstall QFRemote.exe"
check_file "$INST_DIR/file-manifest.txt"
expect_version "3.0.0" "upgrade-3.0.0"
NODE_VER="$(timeout 120 wine "$INST_DIR/host/node.exe" --version 2>/dev/null | tr -d '\r' | tail -1)"
say "bundled node.exe --version=$NODE_VER"
case "$NODE_VER" in v24.*) pass "bundled node.exe runs under Wine";; *) fail "bundled node.exe version output: $NODE_VER";; esac
if [ -f "$INST_DIR/gate2-marker.txt" ]; then pass "upgrade preserved non-manifest marker file"; else fail "upgrade lost marker file"; fi
say "=== scenario 3 upgrade 3.0.0 -> 3.0.1 witness ==="
run_setup "$SETUP301" "upgrade-3.0.1" || fail "upgrade 3.0.1 exit"
expect_version "3.0.1" "upgrade-3.0.1"
say "=== scenario 4 direct downgrade 3.0.1 -> 3.0.0 (guard must exit fast, no modal hang) ==="
run_setup "$SETUP300" "downgrade-direct-3.0.0" 180 || true
if [ "$LAST_RC" = 124 ]; then fail "downgrade guard timed out (modal hang) elapsed=${LAST_ELAPSED}s";
else pass "downgrade guard exited without timeout rc=$LAST_RC elapsed=${LAST_ELAPSED}s"; fi
expect_version "3.0.1" "downgrade-guard"
check_file "$INST_DIR/QFRemote.exe"
say "=== scenario 5 rollback: uninstall 3.0.1, residue scan, install 2.4.4 ==="
run_uninstall "rollback-uninstall-3.0.1" || fail "rollback uninstall exit"
check_no_path "$INST_DIR"
residue_scan "after-uninstall-3.0.1" 1
run_setup "$SETUP244" "rollback-install-2.4.4" || fail "rollback install 2.4.4 exit"
check_file "$INST_DIR/QFRemote.exe"
expect_version "2.4.4" "rollback-2.4.4"
say "=== scenario 6 uninstall 2.4.4 + residue scan (old package, recorded) ==="
run_uninstall "uninstall-2.4.4" || fail "uninstall 2.4.4 exit"
check_no_path "$INST_DIR"
residue_scan "after-uninstall-2.4.4" 0
say "=== scenario 7 install 3.0.0 then uninstall + full residue scan (gated) ==="
run_setup "$SETUP300" "install-3.0.0-final" || fail "install 3.0.0 final exit"
expect_version "3.0.0" "install-3.0.0-final"
run_uninstall "final-uninstall-3.0.0" || fail "final uninstall exit"
check_no_path "$INST_DIR"
residue_scan "after-uninstall-3.0.0" 1
say "=== gate2 wine chain v2 done FAIL=$FAIL ==="
echo "$FAIL" > "$EVID/wine-chain.failcount"
exit "$FAIL"
