#!/usr/bin/env bash
# One-time setup for an Ubuntu server (22.04 or newer).
#   git clone https://github.com/swamie/capeify-discord-bot.git && cd capeify-discord-bot
#   sudo bash scripts/setup-ubuntu.sh
# Safe to run again after a git pull: it updates packages and restarts the bot, and never touches an existing .env.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then echo "Run with sudo: sudo bash scripts/setup-ubuntu.sh"; exit 1; fi

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_USER="capeify"
SERVICE="capeify-bot"

echo "==> Installing Node.js 22"
if ! command -v node >/dev/null || [[ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]]; then
  apt-get update -y
  apt-get install -y ca-certificates curl gnupg
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -v

echo "==> Installing Google Chrome, a virtual screen and VNC (Microsoft token renewal)"
# Microsoft refuses headless browsers, so the renewer runs the real Chrome on a virtual screen (xvfb).
# x11vnc lets you see that screen when an account needs an extra check finished by hand.
if [[ "$(dpkg --print-architecture)" == "amd64" ]]; then
  if ! command -v google-chrome >/dev/null; then
    curl -fsSL -o /tmp/google-chrome.deb https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
    apt-get update -y
    apt-get install -y /tmp/google-chrome.deb
    rm -f /tmp/google-chrome.deb
  fi
  if ! command -v xvfb-run >/dev/null || ! command -v x11vnc >/dev/null; then
    apt-get update -y
    apt-get install -y xvfb x11vnc xauth fonts-liberation
  fi
else
  echo "    Google Chrome only ships for amd64, skipped. Token renewal won't work on this server."
fi

echo "==> Creating the $APP_USER user"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"

echo "==> Installing packages"
cd "$APP_DIR"
npm ci --omit=dev

echo "==> Setting up .env"
if [[ ! -f .env ]]; then
  cp .env.example .env
  # CODE_SECRET encrypts stored codes. Generate it here so it's never shared or typed anywhere.
  sed -i "s/^CODE_SECRET=.*/CODE_SECRET=$(openssl rand -hex 32)/" .env
  echo "    Created .env (CODE_SECRET generated for you). Fill in the rest."
else
  echo "    .env already exists, left as is."
fi
mkdir -p data
chown -R "$APP_USER:$APP_USER" "$APP_DIR"
chmod 600 .env
chmod 700 data

echo "==> Installing the $SERVICE service"
cat >/etc/systemd/system/$SERVICE.service <<EOF
[Unit]
Description=Capeify Discord bot
After=network-online.target
Wants=network-online.target

[Service]
User=$APP_USER
WorkingDirectory=$APP_DIR
ExecStart=$(command -v node) src/index.js
Restart=always
RestartSec=5
NoNewPrivileges=true
ProtectSystem=full
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF

echo "==> Installing the Microsoft token renewal timer (every 6 hours)"
chmod +x scripts/ms-renew.sh scripts/ms-accounts.sh
cat >/etc/systemd/system/capeify-ms-renew.service <<EOF
[Unit]
Description=Capeify: renew Microsoft checker tokens
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=$APP_USER
WorkingDirectory=$APP_DIR
Environment=HOME=$APP_DIR
ExecStart=/bin/bash $APP_DIR/scripts/ms-renew.sh
TimeoutStartSec=3h
PrivateTmp=true
EOF
cat >/etc/systemd/system/capeify-ms-renew.timer <<EOF
[Unit]
Description=Capeify: renew Microsoft checker tokens every 6 hours

[Timer]
OnBootSec=10min
OnUnitActiveSec=6h
Persistent=true
Unit=capeify-ms-renew.service

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null
systemctl enable --now capeify-ms-renew.timer >/dev/null

if grep -q '^DISCORD_TOKEN=$' .env; then
  echo
  echo "Almost done. Next:"
  echo "  1. sudo nano $APP_DIR/.env      (fill in DISCORD_TOKEN, GUILD_ID and the wallet keys)"
  echo "  2. sudo systemctl start $SERVICE"
  echo "  3. sudo journalctl -u $SERVICE -f   (watch the logs)"
else
  systemctl restart "$SERVICE"
  echo
  echo "Bot (re)started. Logs: sudo journalctl -u $SERVICE -f"
fi
echo
echo "Microsoft checker accounts: sudo bash scripts/ms-accounts.sh add   (see MS-TOKENS.md)"
echo "Back up $APP_DIR/data and .env regularly. They hold every stored code and the key that unlocks them."
