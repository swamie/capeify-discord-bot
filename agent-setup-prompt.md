# Set up the Capeify Discord bot on this server

You're on an Ubuntu server (22.04 or newer). Install and run the Capeify Discord bot from the private repo `swamie/capeify-discord-bot`. Do every step yourself, check that each one worked, and stop where this file tells you to.

## Rules

- **Never ask for, type, print or commit any secret.** The owner fills in `.env` by hand. Leave every secret blank. The only value you may generate is `CODE_SECRET`, and the setup script does that.
- Never put a seed phrase or private key anywhere. The bot only uses public keys and addresses.
- Don't change the bot's code or `config.json`. If something fails, show the error and stop.
- Use `sudo` where needed. Don't open any firewall ports. The bot only makes outgoing connections.

## Steps

1. **Clone the repo** into `/opt/capeify-discord-bot`. It's private, so use the GitHub access this machine already has (`gh auth status`, an SSH key or a deploy key). If none works, stop and tell the owner to add a deploy key or run `gh auth login`. Don't ask them for a token.
   ```bash
   sudo mkdir -p /opt && cd /opt
   sudo git clone git@github.com:swamie/capeify-discord-bot.git   # or: gh repo clone swamie/capeify-discord-bot
   ```
   If the GitHub login is on your own user and not root, clone into your home folder and `sudo mv` it to `/opt/capeify-discord-bot`.

2. **Run the setup script.** It installs Node 22 and the packages, creates `.env` from `.env.example` (chmod 600, owned by a `capeify` system user, `CODE_SECRET` generated), and installs the `capeify-bot` systemd service. It doesn't start the bot while `DISCORD_TOKEN` is empty.
   ```bash
   cd /opt/capeify-discord-bot && sudo bash scripts/setup-ubuntu.sh
   ```

3. **Check it.** All of these should pass:
   - `node -v` prints v22 or newer.
   - `stat -c '%a %U' /opt/capeify-discord-bot/.env` prints `600 capeify`.
   - `grep -c '^CODE_SECRET=.\+' /opt/capeify-discord-bot/.env` prints `1`.
   - `systemctl is-enabled capeify-bot` prints `enabled`.
   - `cd /opt/capeify-discord-bot && sudo -u capeify node --check src/index.js` prints nothing.

4. **Stop here and hand over to the owner.** Tell them:
   - Open the file with `sudo nano /opt/capeify-discord-bot/.env` and fill in:
     - `DISCORD_TOKEN` (Discord developer portal > the app > Bot > Reset Token)
     - `GUILD_ID` (right click the server > Copy Server ID). With this set, the slash commands show up in the server straight away.
     - `BTC_XPUB`, `LTC_XPUB` (the wallet's public key: zpub/xpub/Ltub/Mtub)
     - `ETH_ADDRESS`, `SOL_ADDRESS`
     - `ETHERSCAN_API_KEY` (free at etherscan.io, needed for ETH, USDT, USDC and DAI)
     - Optional: `SOLANA_RPC`, `COINGECKO_API_KEY`, `CODE_CHECK_TOKEN`
   - Leave `CODE_SECRET` alone, and back it up somewhere safe. Without it, stored codes can't be read.
   - Then tell you "done".

5. **When the owner says done**, start the bot and confirm it's up:
   ```bash
   sudo systemctl start capeify-bot
   sleep 10 && sudo journalctl -u capeify-bot -n 50 --no-pager
   ```
   - The log should show the bot logging in and registering its slash commands. That happens on its own at every start.
   - If it prints a "Wallet setup" warning, tell the owner which coins won't work yet and why. That's not a crash.
   - "no Microsoft tokens yet" is expected on first start. The owner adds them with `/tokens add`.
   - If it crashes, show the last 50 log lines and stop.

6. **Back up the data.** Set up a daily backup of `/opt/capeify-discord-bot/data` and `/opt/capeify-discord-bot/.env` to `/var/backups/capeify` with root only access, and keep 14 days:
   ```bash
   sudo mkdir -p /var/backups/capeify && sudo chmod 700 /var/backups/capeify
   echo '15 4 * * * root tar -czf /var/backups/capeify/capeify-$(date +\%F).tgz -C /opt/capeify-discord-bot data .env && find /var/backups/capeify -name "*.tgz" -mtime +14 -delete' | sudo tee /etc/cron.d/capeify-backup
   ```
   Tell the owner to also copy these backups off the server now and then.

## Microsoft tokens (owner does this)
The code checker uses tokens from the owner's Microsoft accounts. **Never ask for them, never open or print `data/ms-tokens.txt` or `data/ms-accounts.enc`, and never run `scripts/ms-accounts.sh add` or `update` for the owner (they type the passwords themselves).** The server renews tokens every 6 hours from checker accounts, see `MS-TOKENS.md`. Tell the owner they can add tokens in Discord with `/tokens add` (admin only), or put them in `/opt/capeify-discord-bot/data/ms-tokens.txt`, one per line, owned by `capeify` with mode `600`. `/tokens status` shows which still work.

## In Discord, after it's running (owner does this)

1. Invite the bot with the `bot` and `applications.commands` scopes and Administrator, or at least Manage Channels, Manage Roles, Send Messages and Embed Links.
2. Run `/setup channels` (vouches channel, ticket category, staff role, staff log, supplier role, general chat).
3. Post each panel in its channel with `/panel`, and post `welcome` last so its channel links work.

## Updating later

```bash
cd /opt/capeify-discord-bot && sudo git pull && sudo bash scripts/setup-ubuntu.sh
```
If `git pull` complains about "dubious ownership", run `sudo git config --global --add safe.directory /opt/capeify-discord-bot` once. The script restarts the bot and never touches `.env`.
