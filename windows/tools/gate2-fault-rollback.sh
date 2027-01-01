#!/usr/bin/env bash
# 第二门故障原状态回滚见证：好版 3.0.0 装好并植入标记后，依次跑
# 校验故障 / 服务故障 / 解压故障的 3.0.1 见证包（编译期注入，绝不发布），
# 每次断言：退出非零、版本仍 3.0.0、安装目录文件树哈希与故障前逐件一致、
# 注册表 4 键一致、快捷方式一致、无回滚快照残留、无 PendingRepair。
# 再跑正常 3.0.1 升级（提交清理快照），最后卸载后全新装故障包
# （断言半装状态全清：无目录/无卸载键/无快捷方式/无快照残留）。
# 这不是卸载重装冒充：故障包在原目录上升级失败后由安装器自身恢复原状态，
# 全程不跑卸载器、不重装旧版。
# 用法: gate2-fault-rollback.sh <setup300> <faultVerify301> <faultService301> \
#         <setup301> <evidence-dir> [faultExtract301]
set -u
SETUP300="${1:?setup 3.0.0}"
FAULT_VERIFY="${2:?fault verify 3.0.1}"
FAULT_SERVICE="${3:?fault service 3.0.1}"
SETUP301="${4:?setup 3.0.1}"
EVID="${5:?evidence dir}"
FAULT_EXTRACT="${6:-}"
: "${WINEPREFIX:?WINEPREFIX must be set (isolated prefix)}"
mkdir -p "$EVID"
LOG="$EVID/fault-rollback.log"
INST_WIN='C:\QFRemote'
INST_DIR="$WINEPREFIX/drive_c/QFRemote"
export WINEDEBUG="${WINEDEBUG:--all}"
export WINEDLLOVERRIDES="${WINEDLLOVERRIDES:-mscoree,mshtml=}"
FAIL=0
say() { echo "[fault] $*" | tee -a "$LOG"; }
pass() { say "PASS: $*"; }
fail() { say "FAIL: $*"; FAIL=1; }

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
run_setup() {
  local exe="$1" label="$2" rc start end
  say "run $label: $exe /S /D=$INST_WIN"
  start=$(date +%s)
  timeout 900 wine "$exe" /S "/D=$INST_WIN" >>"$LOG" 2>&1
  rc=$?
  end=$(date +%s)
  say "$label exit=$rc elapsed=$((end-start))s"
  sleep 5
  LAST_RC=$rc
  return $rc
}
tree_manifest() { # $1=out
  (cd "$INST_DIR" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum) > "$1" 2>>"$LOG"
  say "tree manifest $1 files=$(wc -l < "$1") sha=$(sha256sum "$1" | awk '{print $1}')"
}
reg_dump() { # $1=out
  : > "$1"
  for k in 'HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote' \
           'HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote' \
           'HKLM\SOFTWARE\QFR\LEA' 'HKCU\Software\QFRemote\Setup'; do
    echo "== $k" >> "$1"
    timeout 60 wine reg query "$k" /s 2>/dev/null | tr -d '\r' | sed 's/[[:space:]]*$//' >> "$1" || echo "(absent)" >> "$1"
  done
}
shortcut_manifest() { # $1=out
  : > "$1"
  find "$WINEPREFIX/drive_c/users" \( -path '*Desktop/QFRemote.lnk' -o -path '*QFRemote/QFRemote.lnk' -o -path '*QFRemote/卸载 QFRemote.lnk' \) -type f 2>/dev/null \
    | LC_ALL=C sort | while read -r f; do echo "$(sha256sum "$f" | awk '{print $1}')  ${f#"$WINEPREFIX"/}"; done >> "$1"
  say "shortcuts $(wc -l < "$1")"
}
snapshot_state() { # $1=tag
  tree_manifest "$EVID/tree-$1.txt"
  reg_dump "$EVID/reg-$1.txt"
  shortcut_manifest "$EVID/lnk-$1.txt"
}
assert_state_unchanged() { # $1=before-tag $2=label
  local tag="$2"
  snapshot_state "after-$tag"
  if cmp -s "$EVID/tree-$1.txt" "$EVID/tree-after-$tag.txt"; then
    pass "$tag install tree identical to pre-fault ($(wc -l < "$EVID/tree-$1.txt") files)"
  else
    fail "$tag install tree differs from pre-fault"
    diff "$EVID/tree-$1.txt" "$EVID/tree-after-$tag.txt" | head -20 >>"$LOG" || true
  fi
  if cmp -s "$EVID/reg-$1.txt" "$EVID/reg-after-$tag.txt"; then
    pass "$tag registry identical to pre-fault"
  else
    fail "$tag registry differs from pre-fault"
    diff "$EVID/reg-$1.txt" "$EVID/reg-after-$tag.txt" >>"$LOG" || true
  fi
  if cmp -s "$EVID/lnk-$1.txt" "$EVID/lnk-after-$tag.txt"; then
    pass "$tag shortcuts identical to pre-fault"
  else
    fail "$tag shortcuts differ from pre-fault"
    diff "$EVID/lnk-$1.txt" "$EVID/lnk-after-$tag.txt" >>"$LOG" || true
  fi
  local v; v="$(reg_version)"
  if [ "$v" = "3.0.0" ]; then pass "$tag DisplayVersion still 3.0.0"; else fail "$tag DisplayVersion=$v want 3.0.0"; fi
  if [ ! -e "$INST_DIR.qfr-rollback" ] && [ ! -e "$INST_DIR.qfr-rollback-meta" ]; then
    pass "$tag no rollback snapshot residue"
  else
    fail "$tag rollback snapshot residue left"
  fi
  if grep -q "PendingRepair" "$EVID/reg-after-$tag.txt"; then
    fail "$tag PendingRepair present after successful rollback"
  else
    pass "$tag no PendingRepair after rollback"
  fi
}
fault_scenario() { # $1=exe $2=label
  say "=== fault scenario $2 (upgrade 3.0.0 -> fault 3.0.1) ==="
  run_setup "$1" "$2" || true
  if [ "$LAST_RC" != "0" ]; then pass "$2 installer exited nonzero rc=$LAST_RC"; else fail "$2 installer exited 0 despite injected fault"; fi
  assert_state_unchanged "before" "$2"
}

say "=== init wine prefix $WINEPREFIX ==="
timeout 300 wineboot --init >>"$LOG" 2>&1; say "wineboot exit=$?"
timeout 60 wineserver -w 2>/dev/null || true
for f in "$SETUP300" "$FAULT_VERIFY" "$FAULT_SERVICE" "$SETUP301" $FAULT_EXTRACT; do
  say "installer $f bytes=$(wc -c < "$f") sha256=$(sha256sum "$f" | awk '{print $1}')"
done

say "=== install good 3.0.0 ==="
run_setup "$SETUP300" "install-3.0.0" || fail "install 3.0.0 exit"
v="$(reg_version)"; say "DisplayVersion=$v"
[ "$v" = "3.0.0" ] && pass "good 3.0.0 installed" || fail "good 3.0.0 version=$v"
[ ! -e "$INST_DIR.qfr-rollback" ] && [ ! -e "$INST_DIR.qfr-rollback-meta" ] \
  && pass "fresh good install left no snapshot residue" || fail "fresh good install snapshot residue"

# 植入原状态标记：用户文件、子目录文件、注册表自定义值。
echo "user-marker-original" > "$INST_DIR/user-marker.txt"
mkdir -p "$INST_DIR/user-data"
echo "nested-original" > "$INST_DIR/user-data/nested.txt"
timeout 60 wine reg add 'HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall\QFRemote' /v QFRFaultMarker /t REG_SZ /d original-state /f >>"$LOG" 2>&1
timeout 60 wine reg add 'HKLM\SOFTWARE\QFR\LEA' /v QFRFaultMarker /t REG_SZ /d original-state /f >>"$LOG" 2>&1
snapshot_state "before"

fault_scenario "$FAULT_VERIFY" "fault-verify"
fault_scenario "$FAULT_SERVICE" "fault-service"
if [ -n "$FAULT_EXTRACT" ]; then fault_scenario "$FAULT_EXTRACT" "fault-extract"; fi

say "=== normal upgrade 3.0.0 -> 3.0.1 (commit cleans snapshot) ==="
run_setup "$SETUP301" "upgrade-3.0.1" || fail "upgrade 3.0.1 exit"
v="$(reg_version)"; say "DisplayVersion=$v"
[ "$v" = "3.0.1" ] && pass "normal upgrade to 3.0.1" || fail "normal upgrade version=$v"
[ -f "$INST_DIR/user-marker.txt" ] && pass "upgrade preserved user marker" || fail "upgrade lost user marker"
[ ! -e "$INST_DIR.qfr-rollback" ] && [ ! -e "$INST_DIR.qfr-rollback-meta" ] \
  && pass "commit cleaned snapshot" || fail "commit left snapshot residue"

say "=== uninstall 3.0.1, then fresh fault install must leave no half state ==="
timeout 600 wine "$INST_DIR/Uninstall QFRemote.exe" /S >>"$LOG" 2>&1; say "uninstall exit=$?"
for i in $(seq 1 30); do [ ! -e "$INST_DIR" ] && break; sleep 2; done
[ ! -e "$INST_DIR" ] && pass "uninstalled clean" || fail "uninstall left $INST_DIR"
run_setup "$FAULT_VERIFY" "fresh-fault-verify" || true
# fresh fault 包版本 3.0.1、无旧版：失败后不应留半装状态。
if [ "$LAST_RC" != "0" ]; then pass "fresh fault exited nonzero rc=$LAST_RC"; else fail "fresh fault exited 0"; fi
[ ! -e "$INST_DIR" ] && pass "fresh fault left no install dir" || fail "fresh fault left install dir"
v="$(reg_version)"
[ -z "$v" ] && pass "fresh fault left no uninstall registry version" || fail "fresh fault DisplayVersion=$v"
shortcut_manifest "$EVID/lnk-fresh-fault.txt"
[ ! -s "$EVID/lnk-fresh-fault.txt" ] && pass "fresh fault left no shortcuts" || fail "fresh fault left shortcuts"
[ ! -e "$INST_DIR.qfr-rollback" ] && [ ! -e "$INST_DIR.qfr-rollback-meta" ] \
  && pass "fresh fault left no snapshot residue" || fail "fresh fault snapshot residue"

say "=== gate2 fault rollback done FAIL=$FAIL ==="
echo "$FAIL" > "$EVID/fault-rollback.failcount"
exit "$FAIL"
