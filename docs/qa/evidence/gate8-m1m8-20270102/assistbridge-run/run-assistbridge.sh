#!/bin/bash
# Gate-8 M3: assistbridge BODY transport=qfcore business chain, loopback
# isolation on this host only. Starts isolated qfcore server/agent (mock
# agent) + assistbridge bridge.js HTTP body + driver.cjs (assistbridge
# qfcore-channel). Never touches production, main, MC, or the user PC.
# Secrets (issuer seed / account key / token / provision) stay in state/
# mode 0600 and are never printed; evidence keeps public pins + hashes.
set -u
RUN=$(cd "$(dirname "$0")" && pwd)
APP_WT=$HOME/workspace/qfremote/gate8-fullchain-20270102/app-wt
SRC=$APP_WT/server/assistbridge/src
BIN=$HOME/workspace/qfremote/gate8-fullchain-20270102/kernel-bin
STATE=$RUN/state
LOGS=$RUN/logs
SERVER_ADDR=127.0.0.1:19443
BRIDGE_TCP=18099
ACCOUNT=acct-1
DEVICE=dev-1
KID=gate8-m3-1
mkdir -p "$STATE/share" "$RUN/bridge-state/audit" "$RUN/bridge-state/replays" "$LOGS"
PIDS=""
cleanup() {
  [ -f "$LOGS/.stop-sampler" ] || touch "$LOGS/.stop-sampler"
  for p in $PIDS; do kill "$p" 2>/dev/null; done
  sleep 1
  for p in $PIDS; do kill -9 "$p" 2>/dev/null; done
}
trap cleanup EXIT

echo "== preflight ==" | tee "$LOGS/00-preflight.log"
{
  date -Is; hostname; node --version
  git -C "$APP_WT" log --oneline -1; git -C "$APP_WT" branch --show-current
  git -C "$APP_WT" status --short | head -5
  (cd "$BIN" && sha256sum -c SHA256SUMS.txt)
  "$BIN/qfcore-server" --version; "$BIN/qfcore-agent" --version
  "$BIN/qfcore-controller" --version; "$BIN/qfcore-account" --version || true
  echo "udp19443-before:"; ss -uanp 2>/dev/null | grep ':19443' || echo none
  echo "tcp$BRIDGE_TCP-before:"; ss -tanp 2>/dev/null | grep ":$BRIDGE_TCP" || echo none
  echo "bridge.js qfcore refs: $(grep -c qfcore "$SRC/bridge.js" || true)"
  grep -n "assertLegacyAllowed" "$SRC/mc-session.js"
} >>"$LOGS/00-preflight.log" 2>&1
cat "$LOGS/00-preflight.log"

echo "== provisioning (isolated, release-shape) ==" | tee "$LOGS/01-provision.log"
umask 077
if [ ! -f "$STATE/issuer-seed.bin" ]; then head -c 32 /dev/urandom >"$STATE/issuer-seed.bin"; fi
if [ ! -f "$STATE/server-cert.der" ]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$STATE/server-key.pem" -out "$STATE/server-cert.pem" -days 2 \
    -subj "/CN=localhost/O=QFCORE GATE8 M3 ISOLATION" \
    -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" >>"$LOGS/01-provision.log" 2>&1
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
  --token-id "tok-gate8-m3-$NOW" --account "$ACCOUNT" \
  --session "sess-gate8-m3-$NOW" --issued-at "$NOW" --expires-at $((NOW + 86400)) \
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
if [ -z "${ACCOUNT_PUB:-}" ]; then echo "FATAL: account pubkey unknown (rerun state)"; exit 3; fi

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

echo "== start isolated qfcore server =="
strace -f --kill-on-exit -qq -e trace=sendmsg,sendto \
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
ss -uanp 2>/dev/null | grep ':19443' | tee "$LOGS/02-server-listen.log" || true
kill -0 "$SERVER_PID" 2>/dev/null || { echo "server died"; cat "$LOGS/server.log"; exit 4; }

echo "== start isolated qfcore agent (MOCK) =="
"$BIN/qfcore-agent" --server "$SERVER_ADDR" --device-name candidate-pc \
  --device-id "$DEVICE" --mock \
  --provision-file "$STATE/provision.txt" \
  --server-cert-der "$STATE/server-cert.der" \
  --allow-read "$STATE/share" --allow-write "$STATE/share" \
  >"$LOGS/agent.log" 2>&1 &
AGENT_PID=$!; PIDS="$PIDS $AGENT_PID"
sleep 2
kill -0 "$AGENT_PID" 2>/dev/null || { echo "agent died"; cat "$LOGS/agent.log"; exit 5; }

echo "== start assistbridge body (bridge.js, transport=qfcore) =="
BRIDGE_CONFIG="$RUN/bridge-config.json" QFR_BRIDGE_TRANSPORT=qfcore \
  node "$SRC/bridge.js" >"$LOGS/bridge.log" 2>&1 &
BRIDGE_PID=$!; PIDS="$PIDS $BRIDGE_PID"
sleep 2
kill -0 "$BRIDGE_PID" 2>/dev/null || { echo "bridge died"; cat "$LOGS/bridge.log"; exit 6; }
{
  echo "server_pid=$SERVER_PID agent_pid=$AGENT_PID bridge_pid=$BRIDGE_PID"
  ps -o pid,etime,cmd -p "$SERVER_PID,$AGENT_PID,$BRIDGE_PID"
  echo "GET /status (no token, expect 401):"
  curl -s -i "http://127.0.0.1:$BRIDGE_TCP/status" | head -20
} | tee "$LOGS/03-bridge-probe.log"

echo "== ss sampler (isolated pids + controller) =="
rm -f "$LOGS/.stop-sampler"; : >"$LOGS/ss-samples.log"
(
  while [ ! -f "$LOGS/.stop-sampler" ]; do
    { ss -uanp 2>/dev/null; ss -tanp 2>/dev/null; } \
      | grep -E "pid=($SERVER_PID|$AGENT_PID|$BRIDGE_PID),|qfcore-(server|agent|controller)" \
      >>"$LOGS/ss-samples.log" || true
    sleep 0.2
  done
) &
SAMPLER_PID=$!

echo "== udp loopback diagnosis (sandbox policy probe) =="
timeout 8 python3 - >"$LOGS/05-udp-diagnosis.log" 2>&1 <<'PYEOF'
import socket
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.bind(('127.0.0.1',19444)); s.settimeout(2)
c=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); c.settimeout(2)
try:
    c.sendto(b'ping',('127.0.0.1',19444)); print('unconnected sendto: ok')
except Exception as e: print('unconnected sendto: err',repr(e))
c.connect(('127.0.0.1',19444))
try:
    print('connected send:',c.send(b'ping')); print('srv recv:',s.recvfrom(10))
except Exception as e: print('connected send: err',repr(e))
for dst in [('198.19.0.2',19444),('8.8.8.8',53)]:
    c2=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
    try: print(dst,'unconnected sendto:',c2.sendto(b'x',dst))
    except Exception as e: print(dst,'unconnected sendto: err',repr(e))
PYEOF
cat "$LOGS/05-udp-diagnosis.log"

echo "== driver: assistbridge qfcore-channel business chain (strace) =="
set +e
BRIDGE_CONFIG="$RUN/bridge-config.json" QFR_BRIDGE_TRANSPORT=qfcore \
  ASSISTBRIDGE_SRC="$SRC" \
  strace -f -qq -e trace=connect,sendto,sendmsg \
  -o "$LOGS/strace-driver.raw" \
  node "$RUN/driver.cjs" >"$LOGS/driver.stdout" 2>"$LOGS/driver.stderr"
DRIVER_RC=$?
set -e
touch "$LOGS/.stop-sampler"; sleep 0.5; kill "$SAMPLER_PID" 2>/dev/null || true
cat "$LOGS/driver.stdout"; cat "$LOGS/driver.stderr" >&2
echo "driver_rc=$DRIVER_RC"

echo "== zero-8443 counts =="
{
  echo "ss_samples_rows=$(wc -l <"$LOGS/ss-samples.log")"
  echo "ss_8443=$(grep -c ':8443' "$LOGS/ss-samples.log" || true)"
  echo "ss_19443=$(grep -c ':19443' "$LOGS/ss-samples.log" || true)"
  echo "strace_dial_8443=$(grep -c 'sin_port=htons(8443)' "$LOGS/strace-driver.raw" || true)"
  echo "strace_dial_19443=$(grep -c 'sin_port=htons(19443)' "$LOGS/strace-driver.raw" || true)"
  echo "driver_rc=$DRIVER_RC"
} | tee "$LOGS/04-zero8443-counts.log"
grep -E 'sin_port=htons\((8443|19443)\)' "$LOGS/strace-driver.raw" \
  >"$LOGS/strace-driver-ports.log" || true
rm -f "$LOGS/strace-driver.raw"   # raw trace may carry payloads; port lines kept
{
  echo "server_strace_send_eperm=$(grep -c 'EPERM' "$LOGS/strace-server.raw" || true)"
  echo "server_strace_send_lines=$(wc -l <"$LOGS/strace-server.raw")"
} | tee -a "$LOGS/04-zero8443-counts.log"
grep -E 'EPERM|sin_port=htons\((8443|19443)\)' "$LOGS/strace-server.raw" \
  | head -20 >"$LOGS/strace-server-ports.log" || true
rm -f "$LOGS/strace-server.raw"
echo "server log tail:"; tail -5 "$LOGS/server.log"
echo "agent log tail:"; tail -5 "$LOGS/agent.log"
echo "bridge log:"; cat "$LOGS/bridge.log"
exit "$DRIVER_RC"
