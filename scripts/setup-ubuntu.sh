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
systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null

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
echo "Back up $APP_DIR/data and .env regularly. They hold every stored code and the key that unlocks them."
