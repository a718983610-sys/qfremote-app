#!/usr/bin/env bash
# round10 guard44 dual-run on this candidate tree (same suites as
# round7: A original-44 fixture-adapted, B rebuilt G01-G44, plus
# round4 api-queue regression). Synthetic only, no network.
set -u
DIR="$(cd "$(dirname "$0")/../../.." && pwd)"
OUT="${DUAL_OUT:-$DIR/ops/integrate-20261230/raw}"
mkdir -p "$OUT"
cd "$DIR" || exit 2
echo "node $(node --version) tree=$DIR out=$OUT"

find server guard44-tests ops/integrate-20261230/tests -type f | sort | xargs sha256sum > "$OUT/dual-input-identity.txt"

fail=0
: > "$OUT/dual-node-check.txt"
for f in $(find server ops/integrate-20261230/tests -name '*.js' -o -name '*.cjs' | sort); do
  if node --check "$f" >>"$OUT/dual-node-check.txt" 2>&1; then
    echo "OK $f" >> "$OUT/dual-node-check.txt"
  else
    echo "FAIL $f" >> "$OUT/dual-node-check.txt"; fail=1
  fi
done
echo "node-check fail=$fail"

timeout 120 node --test guard44-tests/*.test.cjs > "$OUT/suiteA-original44-adapted.txt" 2>&1
a_exit=$?; echo "$a_exit" > "$OUT/suiteA.exit"
a_pass=$(grep -c '✔' "$OUT/suiteA-original44-adapted.txt" || true)
echo "SuiteA original44-adapted pass-lines=$a_pass exit=$a_exit"

timeout 60 node ops/integrate-20261230/tests/guard44-adapted.test.cjs > "$OUT/suiteB-rebuiltG44.txt" 2>&1
b_exit=$?; echo "$b_exit" > "$OUT/suiteB.exit"
b_total=$(grep '^TOTAL' "$OUT/suiteB-rebuiltG44.txt" || echo 'TOTAL ?/?')
echo "SuiteB rebuiltG44 $b_total exit=$b_exit"

timeout 60 node ops/integrate-20261230/tests/api-queue-round4-regression.test.cjs > "$OUT/suiteC-apiqueue-regression.txt" 2>&1
c_exit=$?; echo "$c_exit" > "$OUT/suiteC.exit"
echo "SuiteC api-queue-regression exit=$c_exit"

if [ "$fail" -eq 0 ] && [ "$a_exit" -eq 0 ] && [ "$a_pass" -eq 44 ] \
   && [ "$b_exit" -eq 0 ] && [ "$b_total" = "TOTAL 44/44" ] && [ "$c_exit" -eq 0 ]; then
  echo "DUAL PASS 44+44 (same tree)"
  exit 0
fi
echo "DUAL FAIL (check=$fail A=$a_exit/$a_pass B=$b_exit/$b_total C=$c_exit)"
exit 1
