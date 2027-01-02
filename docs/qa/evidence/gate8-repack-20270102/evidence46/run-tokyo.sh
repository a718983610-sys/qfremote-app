#!/bin/bash
# Gate-8 repack46 pure-entity self-sufficient witness (46 = 44 + 2 channel modules, NO supplement), Tokyo isolation, SAME RUN:
# bridge.js from unpacked qfremote-assistbridge-gate8-46.tar.gz
# (package/server/assistbridge/src) + package/kernel-bin, transport=qfcore,
# QfcoreChannel -> qfcore server/agent (mock). Loopback only:
# qfcore 127.0.0.1:19451 UDP, bridge 127.0.0.1:18105 TCP.
# Does NOT touch production 8443, existing isolation 19443/19445/18099,
# main, MC, or the user PC. Secrets stay in state/ 0600, never printed;
# strace -s 0 (addresses/ports only, no payloads).
set -u
RUN=$(cd "$(dirname "$0")" && pwd)
SRC=$RUN/package/server/assistbridge/src
BIN=$RUN/package/kernel-bin
STATE=$RUN/state
LOGS=$RUN/logs
SERVER_ADDR=127.0.0.1:19451
BRIDGE_TCP=18105
ACCOUNT=acct-1
DEVICE=dev-1
KID=gate8-repack46-witness-1
mkdir -p "$STATE/share/inbox" "$RUN/bridge-state/audit" "$RUN/bridge-state/replays" "$LOGS"
PGIDS=""
cleanup() {
  set +e
  [ -f "$LOGS/.stop-sampler" ] || touch "$LOGS/.stop-sampler"
  for g in $PGIDS; do kill -9 -"$g" 2>/dev/null; done
  sleep 1
  echo "cleanup done pgids:$PGIDS"
  return 0
}
trap cleanup EXIT

echo "== preflight ==" | tee "$LOGS/00-preflight.log"
{
  date -Is; hostname; uname -a; node --version
  cat "$RUN/PACKAGE-IDENTITY.txt"
  echo "-- package tar SHA (entity as transferred) --"
  (cd "$RUN" && sha256sum qfremote-assistbridge-gate8-46.tar.gz)
  echo "package_tar_members=$(tar -tzf "$RUN/qfremote-assistbridge-gate8-46.tar.gz" | wc -l)"
  echo "-- unpacked 46 components vs PACKAGE-MANIFEST-46.json --"
  python3 - "$RUN" <<'PYEOF'
import json,hashlib,pathlib,sys
run=pathlib.Path(sys.argv[1]); man=json.loads((run/"PACKAGE-MANIFEST-46.json").read_text())
ok=0
for c in man["components"]:
    p=run/"package"/c["path"]; data=p.read_bytes()
    h=hashlib.sha256(data).hexdigest(); good=(h==c["sha256"] and len(data)==c["size"])
    print(f"{c['path']}: {'OK' if good else 'MISMATCH'} size={len(data)} sha256={h}")
    ok+=good
print(f"manifest_components_ok={ok}/{len(man['components'])}")
print(f"manifest_tar_sha256={man['tarSha256']} sourceHead={man['sourceHead']}")
PYEOF
  "$BIN/qfcore-server" --version; "$BIN/qfcore-agent" --version
  "$BIN/qfcore-controller" --version; "$BIN/qfcore-account" --version || true
  echo "udp19451-before:"; ss -uanp 2>/dev/null | grep ':19451' || echo none
  echo "tcp$BRIDGE_TCP-before:"; ss -tanp 2>/dev/null | grep ":$BRIDGE_TCP" || echo none
  echo "existing-isolation-19443 (untouched):"; ss -uanp 2>/dev/null | grep ':19443' || echo none
  echo "prev-isolation-19445 (untouched):"; ss -uanp 2>/dev/null | grep ':19445' || echo none
  echo "production-8443-listener (untouched):"; ss -tanp 2>/dev/null | grep ':8443' | grep LISTEN || echo none
  echo "-- channel modules INSIDE 46 package (no supplement, pure entity) --"
  sha256sum "$RUN/package/server/product-session/channel-open.cjs" "$RUN/package/server/product-session/channel-choice.cjs"
  echo "package_file_count=$(find "$RUN/package" -type f | wc -l)"
  echo "package_files_sorted:"; (cd "$RUN/package" && find . -type f | sed 's|^\./||' | sort)
  python3 - "$RUN" <<'PYEOF2'
import json,pathlib,sys
run=pathlib.Path(sys.argv[1]); man=json.loads((run/"PACKAGE-MANIFEST-46.json").read_text())
want=sorted(c["path"] for c in man["components"])
got=sorted(str(p.relative_to(run/"package")) for p in (run/"package").rglob("*") if p.is_file())
print(f"package_tree_exact_match={str(got==want).lower()} got={len(got)} want={len(want)} extra={sorted(set(got)-set(want))} missing={sorted(set(want)-set(got))}")
PYEOF2
  echo "NODE_PATH=${NODE_PATH:-<unset>}"
  echo "bridge.js qfcore refs: $(grep -c qfcore "$SRC/bridge.js" || true)"
  echo "bridge.js QfcoreChannel refs: $(grep -c QfcoreChannel "$SRC/bridge.js" || true)"
} >>"$LOGS/00-preflight.log" 2>&1
cat "$LOGS/00-preflight.log"
if ss -uan 2>/dev/null | grep -q ':19451' || ss -tan state listening 2>/dev/null | grep -q ":$BRIDGE_TCP"; then
  echo "FATAL: 19451 or $BRIDGE_TCP already in use, aborting"; exit 3
fi
grep -q 'manifest_components_ok=46/46' "$LOGS/00-preflight.log" || { echo "FATAL: manifest 46/46 check failed"; exit 3; }
grep -q '7337809284230c7adf0a16e96fa9fe8bf8f6bf7a5c85fe864143ae355bf6c9f1  qfremote-assistbridge-gate8-46.tar.gz' "$LOGS/00-preflight.log" || { echo "FATAL: package tar SHA mismatch"; exit 3; }
grep -q 'package_tree_exact_match=true got=46 want=46' "$LOGS/00-preflight.log" || { echo "FATAL: package tree not exactly 46"; exit 3; }
grep -q 'package_tar_members=46' "$LOGS/00-preflight.log" || { echo "FATAL: tar members not 46"; exit 3; }

echo "== provisioning (isolated, fresh, CA:FALSE) ==" | tee "$LOGS/01-provision.log"
umask 077
[ -f "$STATE/issuer-seed.bin" ] || head -c 32 /dev/urandom >"$STATE/issuer-seed.bin"
if [ ! -f "$STATE/server-cert.der" ]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$STATE/server-key.pem" -out "$STATE/server-cert.pem" -days 2 \
    -subj "/CN=localhost/O=QFCORE GATE8 REPACK46 WITNESS ISOLATION" \
    -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
    -addext "basicConstraints=critical,CA:FALSE" \
    -addext "keyUsage=critical,digitalSignature" \
    -addext "extendedKeyUsage=serverAuth" >>"$LOGS/01-provision.log" 2>&1
  openssl x509 -in "$STATE/server-cert.pem" -outform DER -out "$STATE/server-cert.der"
  openssl pkcs8 -topk8 -nocrypt -in "$STATE/server-key.pem" -outform DER -out "$STATE/server-key.der"
fi
[ -f "$STATE/account.key" ] || "$BIN/qfcore-account" keygen --out "$STATE/account.key" >>"$LOGS/01-provision.log" 2>&1
if [ -f "$STATE/account.pub" ]; then ACCOUNT_PUB=$(cat "$STATE/account.pub");
else ACCOUNT_PUB=$(grep -oE 'public_key=[0-9a-f]+' "$LOGS/01-provision.log" | tail -1 | cut -d= -f2)
  [ -n "${ACCOUNT_PUB:-}" ] && printf '%s\n' "$ACCOUNT_PUB" >"$STATE/account.pub"; fi
NOW=$(date +%s); rm -f "$STATE/token.txt"
"$BIN/qfcore-account" issue --key "$STATE/account.key" --kid "$KID" \
  --token-id "tok-gate8-repack46-$NOW" --account "$ACCOUNT" \
  --session "sess-gate8-repack46-$NOW" --issued-at "$NOW" --expires-at $((NOW + 86400)) \
  --bind "$DEVICE:view.desktop,input.keyboard,input.pointer,clipboard.read,clipboard.write,file.read,file.write,audio.listen" \
  --out "$STATE/token.txt" >>"$LOGS/01-provision.log" 2>&1
echo "issue rc=$?" >>"$LOGS/01-provision.log"
"$BIN/qfcore-account" show --token "$STATE/token.txt" >>"$LOGS/01-provision.log" 2>&1
ISSUER_PUB=$("$BIN/qfcore-server" --print-issuer-pubkey --issuer-seed-file "$STATE/issuer-seed.bin")
CERT_PIN=$("$BIN/qfcore-server" --print-cert-pin "$STATE/server-cert.der")
{ echo "issuer_pubkey=$ISSUER_PUB"; echo "server_cert_sha256=$CERT_PIN"
  echo "account_public_key=${ACCOUNT_PUB:-unknown}"; echo "kid=$KID account=$ACCOUNT device=$DEVICE"
} >>"$LOGS/01-provision.log"
{ echo "schema=qfcore.provisioning.v1"; echo "issuer_pubkey=$ISSUER_PUB"
  echo "server_cert_sha256=$CERT_PIN"; echo "account_id=$ACCOUNT"
  printf 'account_token=%s\n' "$(tr -d ' \n' <"$STATE/token.txt")"
} >"$STATE/provision.txt"
chmod 600 "$STATE/issuer-seed.bin" "$STATE/account.key" "$STATE/token.txt" \
  "$STATE/provision.txt" "$STATE/server-key.pem" "$STATE/server-key.der"
ls -l "$STATE" >>"$LOGS/01-provision.log"; cat "$LOGS/01-provision.log"
[ -n "${ACCOUNT_PUB:-}" ] || { echo "FATAL: account pubkey unknown"; exit 3; }

echo "== bridge config (transport=qfcore, controlEnabled=true) + HTTP token =="
cat >"$RUN/bridge-config.json" <<EOF
{
  "configVersion": 1,
  "transport": "qfcore",
  "controlEnabled": true,
  "qfcoreServer": "$SERVER_ADDR",
  "qfcoreControllerBin": "$BIN/qfcore-controller",
  "qfcoreProvisionFile": "$STATE/provision.txt",
  "qfcoreServerCertDer": "$STATE/server-cert.der",
  "qfcoreAllowTestKeys": false,
  "qfcoreAccount": "$ACCOUNT",
  "sockPath": "$RUN/bridge-state/bridge.sock",
  "tcpPort": $BRIDGE_TCP,
  "secretStorePath": "$RUN/bridge-state/secrets.json",
  "tokensPath": "$RUN/bridge-state/bridge-tokens.json",
  "auditDir": "$RUN/bridge-state/audit",
  "outboxPath": "$RUN/bridge-state/outbox.jsonl",
  "acksPath": "$RUN/bridge-state/acks.jsonl",
  "replayDir": "$RUN/bridge-state/replays",
  "disabledPath": "$RUN/bridge-state/DISABLED",
  "coolingPath": "$RUN/bridge-state/COOLING"
}
EOF
cat "$RUN/bridge-config.json"
# assistant HTTP token bound to dev-1 via assistbridge's own TokenStore;
# plaintext only into state/http-token.txt 0600, never printed.
SRC="$SRC" TOKENS_PATH="$RUN/bridge-state/bridge-tokens.json" OUT="$STATE/http-token.txt" node -e '
const fs=require("fs"); const {TokenStore}=require(process.env.SRC+"/tokens.js");
const store=new TokenStore(process.env.TOKENS_PATH);
const made=TokenStore.generate("assistant",{boundNodeId:"dev-1",expiresAt:Date.now()+3600000});
store.add(made.record);
fs.writeFileSync(process.env.OUT, made.plaintext+"\n",{mode:0o600});
console.log("http token issued role=assistant boundNodeId=dev-1 (plaintext in state 0600, not printed)");' \
  | tee "$LOGS/01b-http-token.log"
chmod 600 "$STATE/http-token.txt"

echo "== start qfcore server + mock agent + bridge.js (all strace, setsid) =="
setsid strace -f --kill-on-exit -qq -s 0 -e trace=connect,sendto,sendmsg \
  -o "$LOGS/strace-server.raw" \
  "$BIN/qfcore-server" --listen "$SERVER_ADDR" \
  --cert-der "$STATE/server-cert.der" --key-der "$STATE/server-key.der" \
  --issuer-seed-file "$STATE/issuer-seed.bin" \
  --allow "$ACCOUNT=$DEVICE:view,input,file,clipboard-read,clipboard-write,audio" \
  --account-pubkey "$KID:$ACCOUNT_PUB" \
  --state-file "$STATE/server-state.txt" >"$LOGS/server.log" 2>&1 &
SERVER_PID=$!; PGIDS="$PGIDS $SERVER_PID"; sleep 1
ss -uanp 2>/dev/null | grep ':19451' | tee "$LOGS/02-server-listen.log" || true
kill -0 "$SERVER_PID" 2>/dev/null || { echo "server died"; cat "$LOGS/server.log"; exit 4; }

setsid strace -f --kill-on-exit -qq -s 0 -e trace=connect,sendto,sendmsg \
  -o "$LOGS/strace-agent.raw" \
  "$BIN/qfcore-agent" --server "$SERVER_ADDR" --device-name candidate-pc \
  --device-id "$DEVICE" --mock \
  --provision-file "$STATE/provision.txt" \
  --server-cert-der "$STATE/server-cert.der" \
  --allow-read "$STATE/share" --allow-write "$STATE/share" \
  >"$LOGS/agent.log" 2>&1 &
AGENT_PID=$!; PGIDS="$PGIDS $AGENT_PID"; sleep 2
kill -0 "$AGENT_PID" 2>/dev/null || { echo "agent died"; cat "$LOGS/agent.log"; exit 5; }

setsid env -u NODE_PATH BRIDGE_CONFIG="$RUN/bridge-config.json" QFR_BRIDGE_TRANSPORT=qfcore \
  strace -f --kill-on-exit -qq -s 0 -e trace=connect,sendto,sendmsg \
  -o "$LOGS/strace-bridge.raw" \
  node "$SRC/bridge.js" >"$LOGS/bridge.log" 2>&1 &
BRIDGE_PID=$!; PGIDS="$PGIDS $BRIDGE_PID"; sleep 2
kill -0 "$BRIDGE_PID" 2>/dev/null || { echo "bridge died"; cat "$LOGS/bridge.log"; exit 6; }
{ echo "server_pgid=$SERVER_PID agent_pgid=$AGENT_PID bridge_pgid=$BRIDGE_PID"
  ps -o pid,pgid,etime,cmd -p "$SERVER_PID,$AGENT_PID,$BRIDGE_PID"
  echo "bridge tcp listen:"; ss -tanp 2>/dev/null | grep ":$BRIDGE_TCP" || echo none
  echo "GET /status (no token, expect 401):"; curl -s -i "http://127.0.0.1:$BRIDGE_TCP/status" | head -20
} | tee "$LOGS/03-bridge-probe.log"

echo "== ss sampler (19451/18105/controller only) =="
rm -f "$LOGS/.stop-sampler"; : >"$LOGS/ss-samples.log"
( while [ ! -f "$LOGS/.stop-sampler" ]; do
    { ss -uanp 2>/dev/null; ss -tanp 2>/dev/null; } \
      | grep -E ':19451([^0-9]|$)|:18105([^0-9]|$)|qfcore-controller' >>"$LOGS/ss-samples.log" || true
    sleep 0.2; done ) &
SAMPLER_PID=$!

echo "== HTTP driver: bridge.js routes end-to-end (strace) =="
set +e
BRIDGE_TCP=$BRIDGE_TCP strace -f -qq -s 0 -e trace=connect,sendto,sendmsg \
  -o "$LOGS/strace-driver.raw" \
  node "$RUN/http-driver.cjs" >"$LOGS/driver.stdout" 2>"$LOGS/driver.stderr"
DRIVER_RC=$?
set -e
cat "$LOGS/driver.stdout"; cat "$LOGS/driver.stderr" >&2; echo "driver_rc=$DRIVER_RC"
touch "$LOGS/.stop-sampler"; sleep 0.5; kill "$SAMPLER_PID" 2>/dev/null || true

echo "== stop isolated chain, then zero-8443 counts + residue =="
cleanup; PGIDS=""; sleep 1
{ echo "ss_samples_rows=$(wc -l <"$LOGS/ss-samples.log")"
  echo "ss_8443=$(grep -c ':8443' "$LOGS/ss-samples.log" || true)"
  echo "ss_19451=$(grep -c ':19451' "$LOGS/ss-samples.log" || true)"
  echo "ss_18105=$(grep -c ':18105' "$LOGS/ss-samples.log" || true)"
  for f in strace-driver.raw strace-bridge.raw strace-server.raw strace-agent.raw; do
    echo "$f dial_8443=$(grep -c 'sin_port=htons(8443)' "$LOGS/$f" 2>/dev/null || true) dial_19451=$(grep -c 'sin_port=htons(19451)' "$LOGS/$f" 2>/dev/null || true) dial_18105=$(grep -c 'sin_port=htons(18105)' "$LOGS/$f" 2>/dev/null || true) lines=$(wc -l <"$LOGS/$f" 2>/dev/null || echo 0)"
  done
  echo "driver_rc=$DRIVER_RC"
  echo "udp19451-after:"; ss -uanp 2>/dev/null | grep ':19451' || echo none
  echo "tcp$BRIDGE_TCP-after:"; ss -tanp 2>/dev/null | grep ":$BRIDGE_TCP" || echo none
  echo "run-dir processes after:"; pgrep -af "$RUN" || echo none
  echo "existing-isolation-19443-after:"; ss -uanp 2>/dev/null | grep ':19443' || echo none
  echo "production-8443-listener-after:"; ss -tanp 2>/dev/null | grep ':8443' | grep LISTEN || echo none
} | tee "$LOGS/04-zero8443-residue.log"
echo "server log tail:"; tail -5 "$LOGS/server.log"
echo "agent log tail:"; tail -5 "$LOGS/agent.log"
echo "bridge log:"; cat "$LOGS/bridge.log"
ls -lR "$STATE/share" | head -20
[ "$DRIVER_RC" -eq 0 ] && exit 0 || exit 1
