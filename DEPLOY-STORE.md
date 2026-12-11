# Website store: deploy

## What you need

| Thing | Who |
|---|---|
| capeify.com DNS: A record pointing at the bot server's IP | void (wherever the domain is registered) |
| Ports 80 and 443 open on the server | void / server agent |
| Nothing else. No new keys: it uses the bot's existing .env (wallet, CODE_SECRET) | |

The old capeify.com site stops being used once DNS points here. Keep it up until the new one is live.

## Steps (on the server)

1. Update the bot
   ```
   cd /opt/capeify-discord-bot && sudo git pull && sudo bash scripts/setup-ubuntu.sh
   ```
2. Add to `/opt/capeify-discord-bot/.env`
   ```
   STORE_PORT=8080
   STORE_TRUST_PROXY=1
   STORE_ORIGIN=https://capeify.com,https://www.capeify.com
   ```
3. Restart: `sudo systemctl restart capeify-bot`, then check `journalctl -u capeify-bot -n 30` shows `Website store on http://127.0.0.1:8080`.
4. Install Caddy (does HTTPS by itself)
   ```
   sudo apt install -y caddy
   ```
   `/etc/caddy/Caddyfile`:
   ```
   capeify.com, www.capeify.com {
       encode gzip
       reverse_proxy 127.0.0.1:8080 {
           header_up X-Real-IP {remote_host}
       }
       log {
           output discard
       }
   }
   ```
   `sudo systemctl reload caddy`
5. Point DNS at the server. Caddy gets the certificate on its own within a minute.
6. Test: open https://capeify.com, buy the cheapest cape with a small amount, check the code shows on the order page and the order appears in the staff log.

## Notes

- If capeify.com sits behind Cloudflare, use `header_up X-Real-IP {http.request.header.CF-Connecting-IP}` instead.
- Access logs are off above on purpose. Order links never reach the server anyway (they sit after the `#`).
- Store off again: remove `STORE_PORT` from .env and restart.
