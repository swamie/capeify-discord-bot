# Website store

## What it does

The website store is the Discord shop as a website. It runs inside the bot. It sells the same codes as the Discord shop, from the same database, at the same prices.

- Buyers fill a cart with one or more capes, pick a coin, then pay in crypto. One cart is one order with one payment and one service fee.
- The cart only lives in the buyer's browser. An order with several capes lists them in `orders.items` (read it with `orders.items(o)` and `orders.capeName(o)`, never `product_id` alone).
- Orders use the same `orders.reserveItems()` as Discord, so a code can never be sold twice.
- Buyers don't log in. Each order gets a private link (`/order#<token>`). Codes only show on that page.
- The bot's payment loop (`pollPayments` in `src/features/shop.js`) spots the payment and delivers the codes. The store only shows the result.
- After delivery the order page asks for a vouch, once per order. It is posted in the Discord vouches channel. The site shows every vouch at `/vouches`.
- **Get staff** on the order page sends one message to the staff actions channel before delivery and one after. After delivery it is a report on each of the order's codes, the same as a Discord buyer's report: the supplier can't cash out until staff settle it from the card. The buyer has no account to message, so a replacement code, or a refund they are owed, shows on their order page.
- The limits on unpaid orders and messages are in `config.json` under `store`. They count a visitor by IPv4 address or IPv6 /64.
- If `RESEND_API_KEY` is set, buyers also get their codes by email.

## Main files

| File | What it is |
|---|---|
| `src/store/server.js` | The web server: pages, `/api/catalog`, `/api/vouches`, `/api/checkout`, `/api/order`, rate limits and the maintenance switch. |
| `src/store/public/cape3d.js` | The 3D capes and the player for "Try it on". Textures are in `src/store/public/capes/`, one `<key>.png` per cape. A cape without one is built from its front in `scripts/capes.json`. |
| `src/store/skins.js` | Looks up a player's skin on Mojang's API for "Try it on". |
| `src/features/shopswitch.js` | `/shop`: pauses the Discord shop and the website together, and sets how long unpaid orders hold codes. |
| `src/store/email.js` | Emails the codes after delivery. |
| `src/features/shop.js` | `webVouch` and `webProblem` post what a website buyer sends to Discord. `addVouch` is the one place a vouch is made, for Discord and the site. |
| `src/features/trust.js` | `webReport` makes the reports for a delivered order, and the report buttons settle them. |
| `src/buyertext.js` | Cleans what buyers type: one line, no codes or order links, no pings or formatting in Discord. |
| `scripts/import-vouches.js` | Copies the old site's vouches in. |
| `src/store/public/` | The pages (`index.html`, `checkout.html`, `order.html`, `vouches.html`, `maintenance.html`), their scripts and CSS. |
| `content.md` | All website text, under the `web.` keys. |
| `config.json` | Settings under `store`. |
| `test/store.test.js`, `test/storelimits.test.js`, `test/orderpage.test.js`, `test/webstaff.test.js`, `test/webvouch.test.js` | The store tests. |
| `scripts/store-preview.js` | `npm run store:preview` runs the store with fake stock on a throwaway database. |
| `DEPLOY-STORE.md` | How to put the store on capeify.com. |

## Maintenance mode

`store.maintenance` in `config.json` puts the website behind a maintenance page.

It is separate from the Discord `/maintenance` command. The Discord shop stays open.

When it is on:

- Every page shows the maintenance page with HTTP 503 and `Retry-After`.
- `/api/checkout` and `/api/catalog` return 503 with `{ "error": "maintenance" }`. No new website orders can be made.
- Orders opened before it was turned on still work. The private order page, `/api/order`, `/api/order/cancel`, `/api/order/vouch`, `/api/order/problem` and the files they load stay open. The vouches page is closed. The bot still detects the payment and delivers the codes.

The page text is in `content.md` under `web.maintenance_title`, `web.maintenance_heading`, `web.maintenance_body` and `web.maintenance_button`. The button links to `web.discord_url`.

`npm run store:preview -- --maintenance` shows the page. Without it the preview shop is open, whatever the switch says.

## The code before this change

The git tag `website-before-maintenance` marks the store code from before maintenance mode was added.

## Admin dashboard

A private page on the same site with sales charts, best sellers, busy times, stock and recent orders. Admins can also list codes, change their price and take them down.

- **Login:** Cloudflare Access covers the dashboard path and `/api/admin`. The server checks the Access token again on every request (`src/store/access.js`), so a request that skips Cloudflare gets a 403.
- **Who gets in:** the emails on the Access app's "Admins" policy in the Cloudflare dashboard.
- **On or off:** it is off unless `STORE_ADMIN_PATH`, `STORE_ACCESS_TEAM` and `STORE_ACCESS_AUD` are all set in `.env`. The path stays out of this repo because the repo is public.
- **Maintenance:** the dashboard keeps working while the website is closed.
- **Numbers:** they come from the same tables as `/stats` and `/wallet` (`src/store/report.js`). A test checks that the total kept matches `/wallet`.
- **Listing codes:** they go on sale as Capeify's own stock, so Capeify keeps the whole price. Microsoft checks each code first, the same as in Discord. The dashboard never shows a whole code.

`node scripts/admin-preview.js 7` runs it with made-up sales on a throwaway database.

## Opening and closing the site

1. Set `"maintenance"` under `store` in `config.json` to `false` to open it, or `true` to close it.
2. Restart the bot. `config.json` is only read when the bot starts.

The store only runs if `STORE_PORT` is set in `.env` or `store.enabled` is `true`. `DEPLOY-STORE.md` covers putting it on capeify.com.

## The old site

capeify.com moved to this store on 26 December 2026. Before that it was a separate Next.js app on the same server: `~/enderwebsite123/capeify-preview`, service `capeify-preview`. It is not in this repo. It still runs on port 3000, in maintenance mode, so nginx can be pointed back at it.

The new site does not carry over card and PayPal payments, discount codes or referral counting. Creators' links (`capeify.com/<name>`) still open the shop.
