#!/bin/bash
# Tokyo isolated package-entity witness runner. Run on Tokyo only.
# Unpacks the archive entity, verifies per-file manifest, runs the stack on
# loopback high ports, samples ss for zero-8443, stops everything.
set -u
R=/tmp/qfr-web-archive-witness
PKG=$R/qfremote-web-archive-20270102.tar.gz
MANIFEST=$R/WEB-ARCHIVE-MANIFEST.json
mkdir -p "$R/harness" "$R/evidence"
chmod 700 "$R"
cd "$R"
echo "== package sha256 ==" | tee evidence/00-package.log
sha256sum "$PKG" | tee -a evidence/00-package.log
ls -l "$PKG" | tee -a evidence/00-package.log
rm -rf "$R/app"; mkdir -p "$R/app"
tar -xzf "$PKG" -C "$R/app"
echo "== manifest verify (per-file sha256) ==" | tee evidence/01-manifest-verify.log
/opt/node-v24.22.1/bin/node - "$MANIFEST" "$R/app" >> evidence/01-manifest-verify.log 2>&1 <<'EOF'
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const m=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
let ok=0,bad=[];
for(const f of m.files){
  const p=path.join(process.argv[3],f.path);
  if(!fs.existsSync(p)){bad.push(f.path+' MISSING');continue;}
  const buf=fs.readFileSync(p);
  const sha=crypto.createHash('sha256').update(buf).digest('hex');
  if(sha===f.sha256&&buf.length===f.bytes)ok++;else bad.push(f.path+' MISMATCH');
}
console.log(JSON.stringify({manifestFiles:m.fileCount,verified:ok,bad:bad.slice(0,20),sourceHead:m.sourceHead}));
process.exit(bad.length?1:0);
EOF
echo "manifest verify exit=$?" | tee -a evidence/01-manifest-verify.log
cat "$R/app/qfremote-web/SOURCE-HEAD.txt" > evidence/02-source-head.txt
echo "== config grep :8443 (must be empty) ==" > evidence/03-config-grep.log
grep -rn ':8443' harness/ app/qfremote-web/server/nginx/ 2>/dev/null >> evidence/03-config-grep.log || echo "no :8443 in harness/nginx" >> evidence/03-config-grep.log
/opt/node-v24.22.1/bin/node harness/setup.cjs > evidence/04-setup.log 2>&1; echo "setup exit=$?" | tee -a evidence/04-setup.log
/opt/node-v24.22.1/bin/node harness/launch.cjs > evidence/05-launch.log 2>&1; echo "launch exit=$?" | tee -a evidence/05-launch.log
sleep 12
echo "== listeners (isolated ports) ==" > evidence/06-listeners.log
ss -ltnp 2>/dev/null | grep -E ':(29443|29444|29445|29446|8448|29450|29460|29099)\b' >> evidence/06-listeners.log || true
# ss sampler: established connections of witness processes, zero :8443
( while [ ! -f "$R/.stop-sampler" ]; do
    echo "--- $(date -u +%FT%TZ) ---"
    ss -tnp 2>/dev/null | grep -E 'pid=(.*)' | grep -E ':(29443|29444|29445|29446|8448|29450|29460|29099|8443)\b' || true
    sleep 2
  done ) > evidence/ss-samples.log 2>&1 &
echo $! > "$R/sampler.pid"
# strace connect() on ext+bridge (archive processes) for zero-8443 originals
for n in ext bridge; do
  pid=$(cat "$R/$n.pid" 2>/dev/null || true)
  if [ -n "$pid" ]; then
    nohup strace -f -p "$pid" -e trace=connect -o "evidence/strace-$n.raw" >/dev/null 2>&1 &
    echo $! > "$R/strace-$n.pid"
  fi
done
# readiness: MC cert generation on fresh datapath can take a while
for i in $(seq 1 60); do
  if curl -sk -o /dev/null https://127.0.0.1:29443/ && curl -sk -o /dev/null https://127.0.0.1:29460/ && curl -s -o /dev/null http://127.0.0.1:8448/health; then echo "ready after ${i} tries" | tee evidence/06b-ready.log; break; fi
  sleep 3
done
/opt/node-v24.22.1/bin/node harness/walk.cjs > evidence/07-walk.log 2>&1
WALK_EXIT=$?
echo "walk exit=$WALK_EXIT" | tee -a evidence/07-walk.log
cp "$R/results.json" evidence/results.json 2>/dev/null || true
sleep 3
touch "$R/.stop-sampler"; sleep 3
for n in ext bridge; do kill "$(cat "$R/strace-$n.pid" 2>/dev/null)" 2>/dev/null || true; done
echo "== zero-8443 checks ==" > evidence/08-zero8443.log
echo "-- ss samples mentioning :8443 --" >> evidence/08-zero8443.log
grep -c ':8443\b' evidence/ss-samples.log >> evidence/08-zero8443.log || true
grep ':8443\b' evidence/ss-samples.log >> evidence/08-zero8443.log || echo "none" >> evidence/08-zero8443.log
echo "-- strace connect to 8443 --" >> evidence/08-zero8443.log
grep -h 'sin_port=htons(8443)' evidence/strace-*.raw >> evidence/08-zero8443.log 2>/dev/null || echo "none" >> evidence/08-zero8443.log
echo "-- strace connect ports seen (ext/bridge) --" >> evidence/08-zero8443.log
grep -ho 'sin_port=htons([0-9]*)' evidence/strace-*.raw 2>/dev/null | sort | uniq -c >> evidence/08-zero8443.log || true
echo "-- ss sample count --" >> evidence/08-zero8443.log
grep -c '^---' evidence/ss-samples.log >> evidence/08-zero8443.log || true
# stop stack
for n in agent xwin97 xvfb97 proxy bridge shim register ext mc; do
  pid=$(cat "$R/$n.pid" 2>/dev/null || true)
  [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
done
sleep 4
for n in agent xwin97 xvfb97 proxy bridge shim register ext mc; do
  pid=$(cat "$R/$n.pid" 2>/dev/null || true)
  [ -n "$pid" ] && kill -9 "$pid" 2>/dev/null || true
done
echo "== residue listeners ==" > evidence/09-residue.log
ss -ltn 2>/dev/null | grep -E ':(29443|29444|29445|29446|8448|29450|29460|29099)\b' >> evidence/09-residue.log || echo "all isolated ports closed" >> evidence/09-residue.log
# process logs tail (desensitized check done by reviewer before commit)
for n in mc ext register shim bridge proxy agent; do
  tail -n 15 "$R/$n.log" > "evidence/log-$n.tail" 2>/dev/null || true
done
echo "DONE walk_exit=$WALK_EXIT"
exit $WALK_EXIT
