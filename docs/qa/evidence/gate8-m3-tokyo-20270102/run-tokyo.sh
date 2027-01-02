#!/bin/bash
# Gate-8 M3 Tokyo isolated rerun: assistbridge BODY transport=qfcore
# business chain on loopback only (127.0.0.1:19445 UDP qfcore,
# 127.0.0.1:18099 TCP bridge). Mock agent (--mock). Does NOT touch
# production (8443), the existing /opt/qfcore-candidate-20261231
# isolation instance (19443), main, MC, or the user PC.
# Secrets stay in state/ 0600, never printed; strace uses -s 0 so raw
# traces carry addresses/ports only, no payloads.
set -u
RUN=$(cd "$(dirname "$0")" && pwd)
SRC=$RUN/src
BIN=$RUN/kernel-bin
STATE=$RUN/state
LOGS=$RUN/logs
SERVER_ADDR=127.0.0.1:19445
BRIDGE_TCP=18099
ACCOUNT=acct-1
DEVICE=dev-1
KID=gate8-m3-tokyo-1
mkdir -p "$STATE/share/inbox" "$RUN/bridge-state/audit" "$RUN/bridge-state/replays" "$LOGS"
PIDS=""
cleanup() {
  set -x
  echo "cleanup: killing isolated pids:$PIDS"
  [ -f "$LOGS/.stop-sampler" ] || touch "$LOGS/.stop-sampler"
  # kill strace children first (SIGKILL to strace orphans the tracee)
  for p in $PIDS; do pkill -9 -P "$p" 2>/dev/null; done
  for p in $PIDS; do kill -9 "$p" 2>/dev/null; done
  sleep 1
  pkill -9 -f "$RUN/kernel-bi[n]/" 2>/dev/null
  pkill -9 -f "$RUN/src/bridge[.]js" 2>/dev/null
  echo "cleanup done"
}
trap cleanup EXIT

echo "== preflight ==" | tee "$LOGS/00-preflight.log"
{
  date -Is; hostname; uname -a; node --version
  cat "$RUN/SOURCE-HEAD.txt" 2>/dev/null || echo "SOURCE-HEAD missing"
  (cd "$BIN" && sha256sum -c SHA256SUMS.txt)
  "$BIN/qfcore-server" --version; "$BIN/qfcore-agent" --version
  "$BIN/qfcore-controller" --version; "$BIN/qfcore-account" --version || true
  echo "udp19445-before:"; ss -uanp 2>/dev/null | grep ':19445' || echo none
  echo "tcp$BRIDGE_TCP-before:"; ss -tanp 2>/dev/null | grep ":$BRIDGE_TCP" || echo none
  echo "existing-isolation-19443 (must stay untouched):"
  ss -uanp 2>/dev/null | grep ':19443' || echo none
  echo "production-8443-listener (must stay untouched):"
  ss -tanp 2>/dev/null | grep ':8443' | grep LISTEN || echo none
  echo "bridge.js qfcore refs: $(grep -c qfcore "$SRC/bridge.js" || true)"
  grep -n "assertLegacyAllowed" "$SRC/mc-session.js"
} >>"$LOGS/00-preflight.log" 2>&1
cat "$LOGS/00-preflight.log"
if ss -uan 2>/dev/null | grep -q ':19445' || ss -tan 2>/dev/null | grep -q ":$BRIDGE_TCP"; then
  echo "FATAL: 19445 or $BRIDGE_TCP already in use, aborting"; exit 3
fi

echo "== provisioning (isolated, release-shape, fresh) ==" | tee "$LOGS/01-provision.log"
umask 077
if [ ! -f "$STATE/issuer-seed.bin" ]; then head -c 32 /dev/urandom >"$STATE/issuer-seed.bin"; fi
if [ ! -f "$STATE/server-cert.der" ]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$STATE/server-key.pem" -out "$STATE/server-cert.pem" -days 2 \
    -subj "/CN=localhost/O=QFCORE GATE8 M3 TOKYO ISOLATION" \
    -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
    -addext "basicConstraints=critical,CA:FALSE" \
    -addext "keyUsage=critical,digitalSignature" \
    -addext "extendedKeyUsage=serverAuth" >>"$LOGS/01-provision.log" 2>&1
  openssl x509 -in "$STATE/server-cert.pem" -outform DER -out "$STATE/server-cert.der"
  openssl pkcs8 -topk8 -nocrypt -in "$STATE/server-key.pem" -outform DER -out "$STATE/server-key.der"
fi
if [ ! -f "$STATE/account.key" ]; then
  "$BIN/qfcore-account" keygen --out "$STATE/account.key" >>"$LOGS/01-provision.log" 2>&1
fi
if [ -f "$STATE/account.pub" ]; then
  ACCOUNT_PUB=$(cat "$STATE/account.pub")
else
  ACCOUNT_PUB=$(grep -oE 'public_key=[0-9a-f]+' "$LOGS/01-provision.log" | tail -1 | cut -d= -f2)
  [ -n "${ACCOUNT_PUB:-}" ] && printf '%s\n' "$ACCOUNT_PUB" >"$STATE/account.pub"
fi
NOW=$(date +%s)
rm -f "$STATE/token.txt"
"$BIN/qfcore-account" issue --key "$STATE/account.key" --kid "$KID" \
  --token-id "tok-gate8-m3-tokyo-$NOW" --account "$ACCOUNT" \
  --session "sess-gate8-m3-tokyo-$NOW" --issued-at "$NOW" --expires-at $((NOW + 86400)) \
  --bind "$DEVICE:view.desktop,input.keyboard,input.pointer,clipboard.read,clipboard.write,file.read,file.write,audio.listen" \
  --out "$STATE/token.txt" >>"$LOGS/01-provision.log" 2>&1
echo "issue rc=$?" >>"$LOGS/01-provision.log"
"$BIN/qfcore-account" show --token "$STATE/token.txt" >>"$LOGS/01-provision.log" 2>&1
ISSUER_PUB=$("$BIN/qfcore-server" --print-issuer-pubkey --issuer-seed-file "$STATE/issuer-seed.bin")
CERT_PIN=$("$BIN/qfcore-server" --print-cert-pin "$STATE/server-cert.der")
{
  echo "issuer_pubkey=$ISSUER_PUB"
  echo "server_cert_sha256=$CERT_PIN"
  echo "account_public_key=${ACCOUNT_PUB:-see-keygen-line-above}"
  echo "kid=$KID account=$ACCOUNT device=$DEVICE"
} >>"$LOGS/01-provision.log"
{
  echo "schema=qfcore.provisioning.v1"
  echo "issuer_pubkey=$ISSUER_PUB"
  echo "server_cert_sha256=$CERT_PIN"
  echo "account_id=$ACCOUNT"
  printf 'account_token=%s\n' "$(tr -d ' \n' <"$STATE/token.txt")"
} >"$STATE/provision.txt"
chmod 600 "$STATE/issuer-seed.bin" "$STATE/account.key" "$STATE/token.txt" \
  "$STATE/provision.txt" "$STATE/server-key.pem" "$STATE/server-key.der"
ls -l "$STATE" >>"$LOGS/01-provision.log"
cat "$LOGS/01-provision.log"
if [ -z "${ACCOUNT_PUB:-}" ]; then echo "FATAL: account pubkey unknown"; exit 3; fi

echo "== bridge config (transport=qfcore) =="
cat >"$RUN/bridge-config.json" <<EOF
{
  "configVersion": 1,
  "transport": "qfcore",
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

start_agent() { # $1=log suffix
  strace -f --kill-on-exit -qq -s 0 -e trace=connect,sendto,sendmsg \
    -o "$LOGS/strace-agent$1.raw" \
    "$BIN/qfcore-agent" --server "$SERVER_ADDR" --device-name candidate-pc \
    --device-id "$DEVICE" --mock \
    --provision-file "$STATE/provision.txt" \
    --server-cert-der "$STATE/server-cert.der" \
    --allow-read "$STATE/share" --allow-write "$STATE/share" \
    >"$LOGS/agent$1.log" 2>&1 &
  AGENT_PID=$!; PIDS="$PIDS $AGENT_PID"
}

echo "== start isolated qfcore server (strace) =="
strace -f --kill-on-exit -qq -s 0 -e trace=connect,sendto,sendmsg \
  -o "$LOGS/strace-server.raw" \
  "$BIN/qfcore-server" --listen "$SERVER_ADDR" \
  --cert-der "$STATE/server-cert.der" --key-der "$STATE/server-key.der" \
  --issuer-seed-file "$STATE/issuer-seed.bin" \
  --allow "$ACCOUNT=$DEVICE:view,input,file,clipboard-read,clipboard-write,audio" \
  --account-pubkey "$KID:$ACCOUNT_PUB" \
  --state-file "$STATE/server-state.txt" \
  >"$LOGS/server.log" 2>&1 &
SERVER_PID=$!; PIDS="$PIDS $SERVER_PID"
sleep 1
ss -uanp 2>/dev/null | grep ':19445' | tee "$LOGS/02-server-listen.log" || true
kill -0 "$SERVER_PID" 2>/dev/null || { echo "server died"; cat "$LOGS/server.log"; exit 4; }

echo "== start isolated qfcore agent (MOCK, strace) =="
start_agent ""
sleep 2
kill -0 "$AGENT_PID" 2>/dev/null || { echo "agent died"; cat "$LOGS/agent.log"; exit 5; }

echo "== start assistbridge body (bridge.js, transport=qfcore) =="
BRIDGE_CONFIG="$RUN/bridge-config.json" QFR_BRIDGE_TRANSPORT=qfcore \
  node "$SRC/bridge.js" >"$LOGS/bridge.log" 2>&1 &
BRIDGE_PID=$!; PIDS="$PIDS $BRIDGE_PID"
sleep 2
kill -0 "$BRIDGE_PID" 2>/dev/null || { echo "bridge died"; cat "$LOGS/bridge.log"; exit 6; }
{
  echo "server_strace_pid=$SERVER_PID agent_strace_pid=$AGENT_PID bridge_pid=$BRIDGE_PID"
  echo "server_child=$(pgrep -P "$SERVER_PID" | tr '\n' ' ')"
  echo "agent_child=$(pgrep -P "$AGENT_PID" | tr '\n' ' ')"
  ps -o pid,ppid,etime,cmd -p "$SERVER_PID,$AGENT_PID,$BRIDGE_PID"
  echo "GET /status (no token, expect 401):"
  curl -s -i "http://127.0.0.1:$BRIDGE_TCP/status" | head -20
} | tee "$LOGS/03-bridge-probe.log"

echo "== ss sampler (our ports 19445/18099 + controller only) =="
rm -f "$LOGS/.stop-sampler"; : >"$LOGS/ss-samples.log"
(
  while [ ! -f "$LOGS/.stop-sampler" ]; do
    { ss -uanp 2>/dev/null; ss -tanp 2>/dev/null; } \
      | grep -E ':19445([^0-9]|$)|:18099([^0-9]|$)|qfcore-controller' \
      >>"$LOGS/ss-samples.log" || true
    sleep 0.2
  done
) &
SAMPLER_PID=$!

echo "== udp loopback diagnosis =="
timeout 8 python3 - >"$LOGS/05-udp-diagnosis.log" 2>&1 <<'PYEOF'
import socket
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.bind(('127.0.0.1',19446)); s.settimeout(2)
c=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); c.settimeout(2)
try:
    c.sendto(b'ping',('127.0.0.1',19446)); print('unconnected sendto: ok')
except Exception as e: print('unconnected sendto: err',repr(e))
c.connect(('127.0.0.1',19446))
try:
    print('connected send:',c.send(b'ping')); print('srv recv:',s.recvfrom(10))
except Exception as e: print('connected send: err',repr(e))
PYEOF
cat "$LOGS/05-udp-diagnosis.log"

echo "== driver: assistbridge qfcore-channel business chain (strace) =="
set +e
BRIDGE_CONFIG="$RUN/bridge-config.json" QFR_BRIDGE_TRANSPORT=qfcore \
  ASSISTBRIDGE_SRC="$SRC" \
  strace -f -qq -s 0 -e trace=connect,sendto,sendmsg \
  -o "$LOGS/strace-driver.raw" \
  node "$RUN/driver.cjs" >"$LOGS/driver.stdout" 2>"$LOGS/driver.stderr"
DRIVER_RC=$?
set -e
cat "$LOGS/driver.stdout"; cat "$LOGS/driver.stderr" >&2
echo "driver_rc=$DRIVER_RC"

echo "== disconnect: kill agent, verify socket gone =="
AGENT_CHILD=$(pgrep -P "$AGENT_PID" | head -1)
{
  echo "killing agent_child=$AGENT_CHILD at $(date -Is)"
  kill "$AGENT_CHILD" 2>/dev/null; sleep 3
  echo "waiting 70s for registration cooling/expiry before agent restart"
  sleep 70
  echo "ss 19445 after agent kill:"
  ss -uanp 2>/dev/null | grep ':19445' || echo none
  echo "agent log tail:"; tail -5 "$LOGS/agent.log"
  echo "server log tail:"; tail -5 "$LOGS/server.log"
} | tee "$LOGS/06-agent-disconnect.log"

echo "== reconnect: restart agent (MOCK), probe via assistbridge =="
start_agent "2"
sleep 2
kill -0 "$AGENT_PID" 2>/dev/null || { echo "agent2 died"; cat "$LOGS/agent2.log"; }
set +e
BRIDGE_CONFIG="$RUN/bridge-config.json" QFR_BRIDGE_TRANSPORT=qfcore \
  ASSISTBRIDGE_SRC="$SRC" \
  strace -f -qq -s 0 -e trace=connect,sendto,sendmsg \
  -o "$LOGS/strace-probe.raw" \
  node "$RUN/reconnect-probe.cjs" >"$LOGS/probe.stdout" 2>"$LOGS/probe.stderr"
PROBE_RC=$?
set -e
cat "$LOGS/probe.stdout"; cat "$LOGS/probe.stderr" >&2
echo "probe_rc=$PROBE_RC"
touch "$LOGS/.stop-sampler"; sleep 0.5; kill "$SAMPLER_PID" 2>/dev/null || true

echo "== zero-8443 counts (scoped to isolated chain) =="
{
  echo "ss_samples_rows=$(wc -l <"$LOGS/ss-samples.log")"
  echo "ss_8443=$(grep -c ':8443' "$LOGS/ss-samples.log" || true)"
  echo "ss_19445=$(grep -c ':19445' "$LOGS/ss-samples.log" || true)"
  echo "ss_18099=$(grep -c ':18099' "$LOGS/ss-samples.log" || true)"
  for f in strace-driver.raw strace-server.raw strace-agent.raw strace-agent2.raw strace-probe.raw; do
    echo "$f dial_8443=$(grep -c 'sin_port=htons(8443)' "$LOGS/$f" 2>/dev/null || true) dial_19445=$(grep -c 'sin_port=htons(19445)' "$LOGS/$f" 2>/dev/null || true) lines=$(wc -l <"$LOGS/$f" 2>/dev/null || echo 0)"
  done
  echo "driver_rc=$DRIVER_RC probe_rc=$PROBE_RC"
  echo "existing-isolation-19443-after:"
  ss -uanp 2>/dev/null | grep ':19443' || echo none
  echo "production-8443-listener-after:"
  ss -tanp 2>/dev/null | grep ':8443' | grep LISTEN || echo none
} | tee "$LOGS/04-zero8443-counts.log"
echo "server log tail:"; tail -5 "$LOGS/server.log"
echo "agent2 log tail:"; tail -5 "$LOGS/agent2.log"
echo "bridge log:"; cat "$LOGS/bridge.log"
ls -lR "$STATE/share" | head -20
[ "$DRIVER_RC" -eq 0 ] && [ "$PROBE_RC" -eq 0 ] && exit 0 || exit 1
