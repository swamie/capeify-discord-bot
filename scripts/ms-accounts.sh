#!/usr/bin/env bash
# Manage the Microsoft checker accounts on the server. Runs everything as the capeify user.
#   sudo bash scripts/ms-accounts.sh list
#   sudo bash scripts/ms-accounts.sh add
#   sudo bash scripts/ms-accounts.sh update <name>
#   sudo bash scripts/ms-accounts.sh remove <name>
#   sudo bash scripts/ms-accounts.sh renew <name>   sign in now and save a fresh token
#   sudo bash scripts/ms-accounts.sh open <name>    open Chrome (over VNC) to finish an extra check by hand
set -uo pipefail

if [[ $EUID -ne 0 ]]; then echo "Run with sudo: sudo bash scripts/ms-accounts.sh $*"; exit 1; fi

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_USER="capeify"
LOCK="$APP_DIR/data/.ms-renew.lock"
cd "$APP_DIR"
as_app() { sudo -u "$APP_USER" -H env HOME="$APP_DIR" "$@"; }

cmd="${1:-}"
name="${2:-}"

case "$cmd" in
  renew)
    [[ -z "$name" ]] && { echo "Usage: sudo bash scripts/ms-accounts.sh renew <name>"; exit 1; }
    exec 9>"$LOCK"; chown "$APP_USER" "$LOCK"
    flock -n 9 || { echo "A renewal is running right now. Try again in a few minutes."; exit 1; }
    echo "Signing $name in (up to about 3 minutes)..."
    as_app timeout -k 15 330 xvfb-run -a -s "-screen 0 1280x900x24" node scripts/ms-renew.js "$name" --force
    rc=$?
    [[ $rc -eq 124 || $rc -eq 137 ]] && as_app node scripts/ms-renew.js "$name" --timed-out
    ;;
  open)
    [[ -z "$name" ]] && { echo "Usage: sudo bash scripts/ms-accounts.sh open <name>"; exit 1; }
    command -v x11vnc >/dev/null || { echo "x11vnc is missing. Run: sudo bash scripts/setup-ubuntu.sh"; exit 1; }
    exec 9>"$LOCK"; chown "$APP_USER" "$LOCK"
    flock -n 9 || { echo "A renewal is running right now. Try again in a few minutes."; exit 1; }
    DISP=":99"
    # 9>&- so the screen and VNC don't hold the renewal lock. They're stopped by name on exit,
    # because sudo ignores a kill sent from this script's own process group.
    stop_screen() { pkill -u "$APP_USER" -f "x11vnc -display $DISP" 2>/dev/null; pkill -u "$APP_USER" -f "Xvfb $DISP" 2>/dev/null; }
    stop_screen
    as_app Xvfb "$DISP" -screen 0 1440x900x24 -nolisten tcp >/dev/null 2>&1 9>&- &
    sleep 1
    as_app x11vnc -display "$DISP" -localhost -rfbport 5900 -nopw -forever -quiet >/dev/null 2>&1 9>&- &
    trap stop_screen EXIT
    sleep 1
    echo
    echo "Chrome is starting on a virtual screen. To see it:"
    echo "  1. On your own PC, in a new terminal: ssh -L 5900:localhost:5900 <you>@<this server>"
    echo "  2. Open a VNC viewer (eg RealVNC Viewer or TigerVNC) and connect to localhost:5900"
    echo
    as_app env DISPLAY="$DISP" node scripts/ms-accounts.js open "$name"
    echo "Now get a fresh token with: sudo bash scripts/ms-accounts.sh renew $name"
    ;;
  list|add|update|remove)
    as_app node scripts/ms-accounts.js "$cmd" ${name:+"$name"}
    ;;
  *)
    echo "Usage: sudo bash scripts/ms-accounts.sh list | add | update <name> | remove <name> | renew <name> | open <name>"
    exit 1
    ;;
esac
