#!/usr/bin/env bash
# Retry only transient Maven Central HTTP 429 failures; retain each attempt.
set -euo pipefail
if (( $# < 2 )); then
  echo 'usage: gradle-retry.sh LOG COMMAND [ARG ...]' >&2
  exit 2
fi
log=$1
shift
for attempt in 1 2 3; do
  attempt_log="${log}.attempt-${attempt}"
  if "$@" > "$attempt_log" 2>&1; then
    cp -- "$attempt_log" "$log"
    cat -- "$log"
    exit 0
  else
    rc=$?
  fi
  cp -- "$attempt_log" "$log"
  cat -- "$log" >&2
  if (( attempt == 3 )) || ! grep -Eq 'https://repo\.maven\.apache\.org/maven2/.*(status code 429|429 Too Many Requests)' "$attempt_log"; then
    exit "$rc"
  fi
  delay=$((30 * attempt))
  echo "Maven Central rate limit; retrying after ${delay}s (attempt ${attempt}/3)" >&2
  sleep "$delay"
done
