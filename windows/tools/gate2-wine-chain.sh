#!/usr/bin/env bash
# Gate2 Wine 四场景连续见证：装(3.0.0) -> 升(3.0.1) -> 回滚(降级守卫拦截后卸载+重装3.0.0) -> 卸(全清)
# 用法: gate2-wine-chain.sh <setup-3.0.0.exe> <setup-3.0.1.exe> <evidence-dir>
# 环境: WINEPREFIX 必须指向隔离前缀；本脚本只操作该前缀内的 C:\QFRemote。
set -u
SETUP300="${1:?setup 3.0.0 path}"
SETUP301="${2:?setup 3.0.1 path}"
EVID="${3:?evidence dir}"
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
  timeout 60 wine reg query 'HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote' /v DisplayVersion 2>/dev/null \
    | tr -d '\r' | awk '/DisplayVersion/{print $NF}' | tail -1
}
expect_version() {
  local want="$1" label="$2" got
  got="$(reg_version)"
  say "$label DisplayVersion=$got (want $want)"
  if [ "$got" = "$want" ]; then pass "$label version"; else fail "$label version got=$got want=$want"; fi
}
run_setup() {
  local exe="$1" label="$2" rc
  say "run $label: $exe /S /D=$INST_WIN"
  timeout 600 wine "$exe" /S "/D=$INST_WIN" >>"$LOG" 2>&1
  rc=$?
  say "$label exit=$rc"
  # NSIS 外层静默可能在内层完成后返回；给延迟动作留时间
  sleep 5
  return $rc
}
run_uninstall() {
  local label="$1" rc i
  say "run $label: Uninstall QFRemote.exe /S"
  timeout 600 wine "$INST_DIR/Uninstall QFRemote.exe" /S >>"$LOG" 2>&1
  rc=$?
  say "$label exit=$rc"
  for i in $(seq 1 30); do [ ! -e "$INST_DIR" ] && break; sleep 2; done
  return $rc
}

say "=== init wine prefix $WINEPREFIX ==="
timeout 300 wineboot --init >>"$LOG" 2>&1; say "wineboot exit=$?"
timeout 60 wineserver -w 2>/dev/null || true

say "=== scenario 1/4 install 3.0.0 ==="
run_setup "$SETUP300" "install-3.0.0" || fail "install 3.0.0 exit"
check_file "$INST_DIR/QFRemote.exe"
check_file "$INST_DIR/host/node.exe"
check_file "$INST_DIR/LEA/QFRLEA.exe"
check_file "$INST_DIR/LEA/qf-lea-client.exe"
check_file "$INST_DIR/Lock/app/QFLockService.exe"
check_file "$INST_DIR/Uninstall QFRemote.exe"
check_file "$INST_DIR/file-manifest.txt"
expect_version "3.0.0" "install"
NODE_VER="$(timeout 120 wine "$INST_DIR/host/node.exe" --version 2>/dev/null | tr -d '\r' | tail -1)"
say "bundled node.exe --version=$NODE_VER"
case "$NODE_VER" in v24.*) pass "bundled node.exe runs under Wine";; *) fail "bundled node.exe version output: $NODE_VER";; esac
echo "gate2-user-marker" > "$INST_DIR/gate2-marker.txt"
ls -la "$INST_DIR" >>"$LOG" 2>&1 || true

say "=== scenario 2/4 upgrade 3.0.0 -> 3.0.1 (same payload, version witness) ==="
run_setup "$SETUP301" "upgrade-3.0.1" || fail "upgrade 3.0.1 exit"
check_file "$INST_DIR/QFRemote.exe"
check_file "$INST_DIR/host/node.exe"
expect_version "3.0.1" "upgrade"
if [ -f "$INST_DIR/gate2-marker.txt" ]; then pass "upgrade preserved non-manifest marker file"; else fail "upgrade lost marker file"; fi

say "=== scenario 3/4 rollback to 3.0.0 ==="
say "direct downgrade attempt (expect downgrade guard to block, version stays 3.0.1)"
run_setup "$SETUP300" "downgrade-direct-3.0.0" || true
expect_version "3.0.1" "downgrade-guard"
say "rollback path: uninstall 3.0.1 then install 3.0.0"
run_uninstall "rollback-uninstall" || fail "rollback uninstall exit"
check_no_path "$INST_DIR"
run_setup "$SETUP300" "rollback-install-3.0.0" || fail "rollback install exit"
check_file "$INST_DIR/QFRemote.exe"
check_file "$INST_DIR/host/node.exe"
expect_version "3.0.0" "rollback"

say "=== scenario 4/4 uninstall (full clean) ==="
run_uninstall "final-uninstall" || fail "final uninstall exit"
check_no_path "$INST_DIR"
if timeout 60 wine reg query 'HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote' >>"$LOG" 2>&1; then
  fail "uninstall registry key still present"
else
  pass "uninstall registry key removed"
fi

say "=== gate2 wine chain done FAIL=$FAIL ==="
echo "$FAIL" > "$EVID/wine-chain.failcount"
exit "$FAIL"
