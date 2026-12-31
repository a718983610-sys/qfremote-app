#!/usr/bin/env bash
# Start isolated real stack in CI: MC 1.3.1 + register + shim + ext(native TLS 443).
set -euo pipefail
S="$GATE1CI_STACK"; EV="$GITHUB_WORKSPACE/gate1-evidence"; mkdir -p "$EV"
cd "$GITHUB_WORKSPACE"
export NODE_PATH="$S/mc/node_modules"
# MC service account (first account = admin), then start MC
node "$S/mc/node_modules/meshcentral/meshcentral.js" --datapath "$S/mcdata" \
  --configfile "$S/mcdata/config.json" --createaccount gate1svc --pass "$GATE1CI_SVC_PASS" \
  > "$EV/mc-createaccount.log" 2>&1 || true
node "$S/mc/node_modules/meshcentral/meshcentral.js" --datapath "$S/mcdata" \
  --configfile "$S/mcdata/config.json" --adminaccount gate1svc \
  >> "$EV/mc-createaccount.log" 2>&1 || true
sudo iptables -t nat -A OUTPUT -p udp ! -d 1.1.1.1 --dport 53 -j REDIRECT --to-port 5353 || true
setsid node .github/scripts/gate1ci-dns.cjs > "$EV/dns.log" 2>&1 < /dev/null &
sleep 2; cat "$EV/dns.log"; dig +short @127.0.0.1 -p 5353 app.qfremote.top || true
setsid node "$S/mc/node_modules/meshcentral/meshcentral.js" --datapath "$S/mcdata" \
  --configfile "$S/mcdata/config.json" > "$EV/mc.log" 2>&1 < /dev/null &
echo $! > "$S/mc.pid"
for i in $(seq 1 60); do curl -sk -o /dev/null https://127.0.0.1:18443/ && break || sleep 2; done
curl -sk -o /dev/null -w 'mc %{http_code}\n' https://127.0.0.1:18443/
# ext with native assembly + native TLS on 443 (cap granted in workflow)
QFEXT_PORT=8448 QFEXT_BIND=127.0.0.1 \
QFEXT_MC_URL=wss://127.0.0.1:18443/control.ashx \
QFEXT_DATA_DIR="$S/extdata" QFLIC_DIR="$S/lic" \
QFEXT_MC_DATA_DIR="$S/mcdata" QFEXT_DB_FILE="$S/mcdata/meshcentral.db" \
QFEXT_APPEALS_FILE="$S/shimdata/appeals.json" \
QFEXT_ASSISTANT_TOKEN_FILE="$S/absent-a.txt" QFEXT_OWNER_TOKEN_FILE="$S/absent-o.txt" \
QFEXT_LEA_DIR="$S/lea" QFEXT_LEA_SIGNING_KEY_FILE="$S/lea-signing-key.b64" \
QFR_LEA_SVC_USER=gate1svc QFR_LEA_SVC_PASS="$GATE1CI_SVC_PASS" \
QFR_LEA_MC_URL=wss://127.0.0.1:18443 \
QFR_NATIVE_CONFIG_FILE="$S/native-prod.json" \
QFR_NATIVE_SIGNING_KEY_FILE="$S/native-signing.pem" \
QFR_NATIVE_AUTHORITY_CONFIG_FILE="$S/native-authority.json" \
QFR_NATIVE_TLS_PORT=18446 QFR_NATIVE_TLS_BIND=0.0.0.0 \
QFR_NATIVE_TLS_CERT_FILE="$S/reg/cert.pem" QFR_NATIVE_TLS_KEY_FILE="$S/reg/key.pem" \
setsid node server/ext/server.js > "$EV/ext.log" 2>&1 < /dev/null &
echo $! > "$S/ext.pid"
QF_SHIM_PORT=18450 QF_SHIM_MC_HOST=127.0.0.1 QF_SHIM_MC_PORT=18443 \
QF_SHIM_DATA_DIR="$S/shimdata" QFLIC_SECRET_FILE="$S/lic/internal.secret" \
QFSHIM_MC_URL=wss://127.0.0.1:18443/control.ashx \
setsid node server/loginshim/server.js > "$EV/shim.log" 2>&1 < /dev/null &
echo $! > "$S/shim.pid"
QFREG_CONFIG="$S/reg/config.json" QFLIC_SECRET_FILE="$S/lic/internal.secret" \
setsid node server/register/server.js > "$EV/register.log" 2>&1 < /dev/null &
echo $! > "$S/register.pid"
for i in $(seq 1 30); do curl -sk --resolve app.qfremote.top:18446:127.0.0.1 -o /dev/null https://app.qfremote.top:18446/health && break || sleep 2; done
curl -s -o /dev/null -w 'ext %{http_code}\n' http://127.0.0.1:8448/health
sudo iptables -t nat -A OUTPUT -p tcp -d 127.0.0.1 --dport 443 -j REDIRECT --to-port 18446 || true
sudo iptables -t nat -A PREROUTING -p tcp --dport 443 -j REDIRECT --to-port 18446 || true
curl -sk --resolve app.qfremote.top:443:127.0.0.1 -o /dev/null -w 'native-tls443 %{http_code}\n' https://app.qfremote.top/health
curl -sk --resolve app.qfremote.top:18446:127.0.0.1 https://app.qfremote.top:18446/license/api/qfcore/native-marker/v1 | tee "$EV/marker.json"; echo
sha256sum "$EV/marker.json"
curl -s -o /dev/null -w 'shim %{http_code}\n' http://127.0.0.1:18450/
curl -sk -o /dev/null -w 'register %{http_code}\n' https://127.0.0.1:18445/
grep -E 'native|listening' "$EV/ext.log" | tail -5
