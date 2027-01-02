#!/bin/bash
set -u
RUN=/opt/qfcore-gate8-http-20270102; BIN=$RUN/kernel-bin; STATE=$RUN/state
PUB=$(cat "$STATE/account.pub")
setsid "$BIN/qfcore-server" --listen 127.0.0.1:19447 --cert-der "$STATE/server-cert.der" --key-der "$STATE/server-key.der" --issuer-seed-file "$STATE/issuer-seed.bin" --allow "acct-1=dev-1:view,input,file,clipboard-read,clipboard-write,audio" --account-pubkey "gate8-http-witness-1:$PUB" --state-file "$STATE/server-state.txt" > "$RUN/probe-server.log" 2>&1 &
SP=$!; sleep 1
setsid "$BIN/qfcore-agent" --server 127.0.0.1:19447 --device-name candidate-pc --device-id dev-1 --mock --provision-file "$STATE/provision.txt" --server-cert-der "$STATE/server-cert.der" --allow-read "$STATE/share" --allow-write "$STATE/share" > "$RUN/probe-agent.log" 2>&1 &
AP=$!; sleep 2
try_input() {
  local i=$1
  local out rc
  out=$("$BIN/qfcore-controller" input --device dev-1 --events "[{\"type\":\"move\",\"x\":$i,\"y\":$i}]" --server 127.0.0.1:19447 --provision-file "$STATE/provision.txt" --server-cert-der "$STATE/server-cert.der" --account acct-1 2>&1)
  rc=$?
  echo "try=$i rc=$rc $(echo "$out" | tail -1)"
}
for i in $(seq 1 14); do try_input "$i"; sleep 1; done
echo "--- wait 20s ---"; sleep 20
for i in 15 16 17 18; do try_input "$i"; sleep 1; done
kill -9 -"$SP" -"$AP" 2>/dev/null
echo probe-done
