#!/usr/bin/env bash
set -uo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"

mkdir -p data
exec 9>data/.ms-renew.lock
if ! flock -w 600 9; then
  echo "Another renewal or a hand fix is running, skipping this run"
  exit 0
fi

names="$(node scripts/ms-renew.js --due)"
if [[ -z "$names" ]]; then
  echo "No accounts due a renewal"
  exit 0
fi

first=1
while IFS= read -r name; do
  [[ -z "$name" ]] && continue
  [[ $first -eq 1 ]] || sleep 20
  first=0
  timeout -k 15 330 xvfb-run -a -s "-screen 0 1280x900x24" node scripts/ms-renew.js "$name"
  rc=$?
  if [[ $rc -eq 124 || $rc -eq 137 ]]; then
    node scripts/ms-renew.js "$name" --timed-out
  fi
done <<< "$names"
exit 0
