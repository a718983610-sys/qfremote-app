#!/usr/bin/env bash
# Retry only transient Maven Central HTTP 429 failures; retain each attempt.
set -euo pipefail
if (( $# < 2 )); then
  echo 'usage: gradle-retry.sh LOG COMMAND [ARG ...]' >&2
  exit 2
fi
log=$1
shift
# Record only numeric outcomes and a fixed reason; raw logs stay on runner.
summary="${log}.retry.tsv"
printf 'attempt\texit_code\treason\n' > "$summary"
for attempt in 1 2 3; do
  attempt_log="${log}.attempt-${attempt}"
  if "$@" > "$attempt_log" 2>&1; then
    cp -- "$attempt_log" "$log"
    printf '%s\t0\tsuccess\n' "$attempt" >> "$summary"
    cat -- "$log"
    exit 0
  else
    rc=$?
  fi
  cp -- "$attempt_log" "$log"
  cat -- "$log" >&2
  if ! grep -Eq 'https://repo\.maven\.apache\.org/maven2/.*(status code 429|429 Too Many Requests)' "$attempt_log"; then
    printf '%s\t%s\tother_failure\n' "$attempt" "$rc" >> "$summary"
    exit "$rc"
  fi
  printf '%s\t%s\tmaven_429\n' "$attempt" "$rc" >> "$summary"
  if (( attempt == 3 )); then exit "$rc"; fi
  delay=$((30 * attempt))
  echo "Maven Central rate limit; retrying after ${delay}s (attempt ${attempt}/3)" >&2
  sleep "$delay"
done
