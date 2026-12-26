# Put the store on capeify.com

capeify.com is behind Cloudflare (proxied) and points at this server, where nginx passes it to the old site on port 3000. These steps point it at the bot instead. DNS does not change.

The site opens in maintenance mode, because `store.maintenance` in `config.json` is `true`. The dashboard works straight away.

## Steps

1. Back up `data/`, `.env`, `config.json`, `content.md` and the nginx file for capeify.com.
2. Update the bot: `sudo git -C /opt/capeify-discord-bot pull --ff-only origin main`
3. Add to `/opt/capeify-discord-bot/.env`:
   ```
   STORE_PORT=8080
   STORE_TRUST_PROXY=1
   STORE_ORIGIN=https://capeify.com,https://www.capeify.com
   STORE_ADMIN_PATH=<the path the Cloudflare Access app covers>
   STORE_ACCESS_TEAM=<name>.cloudflareaccess.com
   STORE_ACCESS_AUD=<the Access app's AUD tag>
   ```
   Optional, to email buyers their codes: `RESEND_API_KEY=`. Checkout then asks for an email address.
4. Copy the creator photos from the old site:
   ```
   sudo cp -r ~/enderwebsite123/capeify-preview/public/creators /opt/capeify-discord-bot/src/store/public/
   ```
5. Copy the old vouches in. `--dry` only counts them:
   ```
   sudo -u capeify node scripts/import-vouches.js <a readable copy of the old site's database> --dry
   ```
6. Restart the bot. `journalctl -u capeify-bot -n 30` should show `Website store on http://127.0.0.1:8080`.
7. In nginx, inside the capeify.com `server` block, replace `location /` and turn the access log off:
   ```
   location / {
       proxy_pass http://127.0.0.1:8080;
       proxy_set_header Host $host;
       proxy_set_header X-Real-IP $http_cf_connecting_ip;
   }
   access_log off;
   ```
   Keep the `cloudflare-only.conf` include. Without it anyone could send their own `CF-Connecting-IP` and get around the limits. Then `sudo nginx -t && sudo systemctl reload nginx`.
8. Check that capeify.com shows the maintenance page, that the dashboard asks for the Cloudflare login, and that `curl http://127.0.0.1:8080/api/admin/report` answers 403.
9. To open the shop, set `store.maintenance` to `false` and restart the bot. Buy the cheapest cape to test it.

## Going back

Point nginx at `127.0.0.1:3000` again and reload it. Website orders already open stay in the bot's database, and the bot still delivers them.
