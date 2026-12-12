#!/usr/bin/env bash
# Renews the Microsoft checker tokens, one account at a time. Run every 6 hours by the
# capeify-ms-renew timer (installed by scripts/setup-ubuntu.sh). Runs as the capeify user.
# Prints only account names and results, never logins or tokens.
set -uo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"

# npm ci on deploy can drop a Playwright that was installed with --no-save. Put it back if so.
if [[ ! -f node_modules/playwright/package.json ]]; then
  ver="$(node -p "require('./package.json').dependencies.playwright || 'latest'")"
  echo "Playwright is missing from node_modules, reinstalling ($ver)"
  npm install --no-save --no-audit --no-fund "playwright@$ver" >/dev/null 2>&1 || echo "Could not reinstall Playwright"
fi

# One run at a time, and never while someone has an account open by hand (ms-accounts.sh open).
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
  # A short gap between accounts, so Microsoft doesn't see a burst of sign ins.
  [[ $first -eq 1 ]] || sleep 20
  first=0
  timeout -k 15 330 xvfb-run -a -s "-screen 0 1280x900x24" node scripts/ms-renew.js "$name"
  rc=$?
  if [[ $rc -eq 124 || $rc -eq 137 ]]; then
    node scripts/ms-renew.js "$name" --timed-out
  fi
done <<< "$names"
exit 0
