#!/usr/bin/env bash
set -euo pipefail
helper="$(cd -- "$(dirname -- "$0")" && pwd)/gradle-retry.sh"
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
cat > fake-gradle <<'FAKE'
#!/usr/bin/env bash
n=$(cat "$COUNT_FILE" 2>/dev/null || echo 0)
n=$((n+1))
echo "$n" > "$COUNT_FILE"
case "$MODE" in
  transient)
    if (( n == 3 )); then echo 'success'; exit 0; fi
    echo "Could not GET 'https://repo.maven.apache.org/maven2/org/test.pom'. Received status code 429 from server"
    exit 1;;
  permanent) echo 'compile error'; exit 7;;
  exhausted)
    echo "Could not GET 'https://repo.maven.apache.org/maven2/org/test.pom'. Received status code 429 from server"
    exit 9;;
esac
FAKE
printf '#!/usr/bin/env bash\nexit 0\n' > sleep
chmod +x fake-gradle sleep
export PATH="$tmp:$PATH" COUNT_FILE="$tmp/count"
for mode in transient permanent exhausted; do
  rm -f "$COUNT_FILE"
  export MODE="$mode"
  rc=0
  bash "$helper" "$mode.log" ./fake-gradle || rc=$?
  case "$mode" in
    transient) test "$rc:$(cat "$COUNT_FILE")" = 0:3; grep -Fx success "$mode.log";;
    permanent) test "$rc:$(cat "$COUNT_FILE")" = 7:1;;
    exhausted) test "$rc:$(cat "$COUNT_FILE")" = 9:3;;
  esac
  test -f "$mode.log.attempt-1"
  case "$mode" in
    transient) printf 'attempt\texit_code\treason\n1\t1\tmaven_429\n2\t1\tmaven_429\n3\t0\tsuccess\n' > expected;;
    permanent) printf 'attempt\texit_code\treason\n1\t7\tother_failure\n' > expected; test ! -e "$mode.log.attempt-2";;
    exhausted) printf 'attempt\texit_code\treason\n1\t9\tmaven_429\n2\t9\tmaven_429\n3\t9\tmaven_429\n' > expected;;
  esac
  cmp expected "$mode.log.retry.tsv"
done
