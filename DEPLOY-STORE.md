# Website store: deploy

## What you need

capeify.com is on Cloudflare (proxied, SSL mode Full strict). Right now capeify.com and www point at `148.113.239.113`, which serves the old site.

| Case | What to do |
|---|---|
| The bot server IS 148.113.239.113 | No DNS change. Point the web server that already serves capeify.com (it already has a valid cert) at `127.0.0.1:8080`. Skip step 4 and use the "Existing nginx" block below. |
| The bot server is a different box | Change the `capeify.com` and `www` A records to the bot server's IP (keep them proxied, orange cloud). Then follow step 4. |

No new keys needed: it uses the bot's existing .env (wallet, CODE_SECRET). Keep the old site up until the new one works.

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
   Optional, to email buyers their codes like the old site: `RESEND_API_KEY=...` (from resend.com, same account the old site used for receipt.capeify.com).
3. Copy the creator photos from the old site before DNS moves:
   ```
   cd /opt/capeify-discord-bot && sudo mkdir -p src/store/public/creators && for n in jooonah dewier xflxme; do sudo curl -fsSL https://capeify.com/creators/$n.jpg -o src/store/public/creators/$n.jpg; done
   ```
   (Without them the site shows the creators' initials.)
4. Restart: `sudo systemctl restart capeify-bot`, then check `journalctl -u capeify-bot -n 30` shows `Website store on http://127.0.0.1:8080`.
5. Only for a new box: install Caddy with a Cloudflare Origin Certificate (Cloudflare dashboard > SSL/TLS > Origin Server > Create, save as `/etc/caddy/origin.pem` and `/etc/caddy/origin.key`). Normal Let's Encrypt won't work behind Cloudflare's proxy with "Always use HTTPS" on.
   ```
   sudo apt install -y caddy
   ```
   `/etc/caddy/Caddyfile`:
   ```
   capeify.com, www.capeify.com {
       tls /etc/caddy/origin.pem /etc/caddy/origin.key
       encode gzip
       reverse_proxy 127.0.0.1:8080 {
           header_up X-Real-IP {http.request.header.CF-Connecting-IP}
       }
       log {
           output discard
       }
   }
   ```
   `sudo systemctl reload caddy`
6. If the IP changed, update the A records in Cloudflare.
7. Test: open https://capeify.com, buy the cheapest cape with a small amount, check the code shows on the order page and the order appears in the staff log.

## Notes

- Existing nginx on 148.113.239.113, inside the capeify.com `server` block:
  ```
  location / {
      proxy_pass http://127.0.0.1:8080;
      proxy_set_header Host $host;
      proxy_set_header X-Real-IP $http_cf_connecting_ip;
  }
  access_log off;
  ```
  then `sudo nginx -t && sudo systemctl reload nginx`.
- The visitor IP comes from Cloudflare's `CF-Connecting-IP` header, which the rate limits use. When running with `STORE_TRUST_PROXY=1`, restrict port 443 on the VPS firewall to Cloudflare IP ranges (or enable Authenticated Origin Pulls) and do not pass untrusted `X-Forwarded-For` headers so direct requests to the origin cannot spoof IPs.
- Access logs are off above on purpose. Order links never reach the server anyway (they sit after the `#`).
- Store off again: remove `STORE_PORT` from .env and restart.
