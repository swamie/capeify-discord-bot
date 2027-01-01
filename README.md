# Capeify cape code bot

Discord bot that sells Minecraft cape codes for crypto. Suppliers list codes at their own price, the cheapest code always sells first, the shop keeps a cut, and buyers get their code automatically the moment the payment confirms.

## What's in here

| File | What it's for |
| --- | --- |
| `content.md` | **Every bit of text the bot shows.** Edit this, then run `/reload` in Discord. |
| `config.json` | Numbers and settings: shop cut, hold times, coins, middleman fees, tiers, wallets. |
| `assets/banners/` | The banner images. Rebuild them with `npm run banners` after changing any `banner.` text. |
| `src/` | The bot itself. You shouldn't need to touch this. |

## Run it on Ubuntu

```bash
git clone https://github.com/swamie/capeify-discord-bot.git && cd capeify-discord-bot && sudo bash scripts/setup-ubuntu.sh
```

That installs Node 22, the packages, a `.env` (locked to the bot's user, `CODE_SECRET` generated for you) and a `capeify-bot` systemd service that restarts on crash and on reboot. Then fill in `.env` with `sudo nano .env` and run `sudo systemctl start capeify-bot`. Logs: `sudo journalctl -u capeify-bot -f`. To update later: `git pull && sudo bash scripts/setup-ubuntu.sh`.

Back up `data/` and `.env`. They hold every stored code and the key that unlocks them.

## Setup

1. Install [Node.js 22](https://nodejs.org) or newer.
2. Create a bot at https://discord.com/developers/applications, enable the **Server Members Intent** under Bot (needed for giveaway tag bonus entries and `/setup tagrole`), copy its token, and invite it to your server with the `bot` and `applications.commands` scopes and these permissions: Manage Channels, Manage Roles, Send Messages, Attach Files, Embed Links, Read Message History, Mention Everyone.
3. In this folder:
   ```
   npm install
   cp .env.example .env
   ```
   Fill in `.env`.
4. `npm start`
5. In Discord, run `/setup channels` and pick the vouch channel, ticket category, staff role, staff log channel and supplier role.
6. Go to each channel and post its panel with `/panel name:<panel>`:
   `welcome`, `rules`, `tos`, `guide`, `faq`, `news`, `shop`, `payments`, `vouches`, `supplier`, `middleman`, `trading`, `support`, `tagperks`, `giveaways`.
   Post `welcome` last so its channel links point at the right places.

Run `npm run preview` to build `preview/index.html`, a Discord-style mockup of every panel and bot message.

Put the bot's role **above** the tier and supplier roles so it can hand them out.

## How selling works

- **Suppliers** press Apply on the supplier panel. Staff get Approve/Deny buttons in the staff log.
- Applying opens a private `supplier-<name>` channel (in the **supplier tickets** category, `/setup channels supplier_tickets:`) with the application and Accept / Decline buttons for staff. Accepted suppliers must press **I agree to the rules** (it says the minimum payout) before anything else works; the time is saved and posted to the staff log. Then their **supplier desk** opens in that channel: add codes, set price, pull codes, wallets, cash out, recent sales, market, pricing guide and undercut alerts. `/supply panel` posts a fresh desk (or the rules, if they haven't agreed yet). Every hour, a desk that is no longer the newest message in its channel is posted again at the bottom and the old one is deleted, without a notification.
- Add codes: pick the cape, set a price and paste codes (one per line). Duplicates are rejected, even ones already sold.
- The shop panel always shows live stock and the lowest price. When someone buys, the bot takes the **cheapest** codes first (oldest first on a tie).
- The buyer picks a coin and amount, a private ticket opens with the payment details, and the bot checks the payment every 20 seconds. Once paid, codes are posted in the ticket (hidden behind spoilers) and DMed.
- **Codes are checked twice**: when the ticket opens and again right after payment, just before delivery. A code fails if its record changed (flagged bad, supplier no longer approved) or the code checker says it's used, invalid or a different cape. A failed code is flagged bad and swapped for the next cheapest one. If the second check can't pass (no stock, or the checker doesn't answer), the paid order goes on hold and staff get a **Send code anyway** button.
- **Plug in a code checker** (`config.json` > `codeCheck`), either `"url"` (the bot POSTs `{"code": "..."}`, with `CODE_CHECK_TOKEN` from `.env` as a Bearer token) or `"command"` (eg `["python3", "/opt/checker/check.py"]`, the code is passed as the last argument and the last line of output is read). Reply with JSON: `{"ok": true, "item": "Experience Cape"}` for an unused code and what it unlocks, or `{"ok": false, "reason": "redeemed"}`. With `item`, the bot refuses codes that unlock a different cape than they're listed as, at listing time and again before delivery. If the checker's names differ from the shop's, set them with `/product checkname`.

### Microsoft code checker
The bot asks Microsoft what each code is, without redeeming it (the same call as the owner's own checker). It runs when a supplier lists codes, when a ticket opens and right before delivery.

| Step | What happens |
| --- | --- |
| Tokens | Renewed every 6 hours on the server from checker accounts, see [MS-TOKENS.md](MS-TOKENS.md). Backup: one per line in `data/ms-tokens.txt` (file is `600`, gitignored), add them in Discord with `/tokens add` |
| Check | `tokenState` Active = unused |
| Which cape | Learned product ids first (`/tokens learn`, or `productIds` in config), then a cape name in the reply or Microsoft's store catalog. It must be the cape it's listed as. **If the bot can't tell, the code is never passed**: listings go to staff review and orders wait for staff |
| Pace | Every token checks side by side, `spacingSeconds` (0.75) between uses of the same token, so N tokens check about N codes every 0.75s. A 429 rests that token |
| Token dies | Staff log gets a 🔑 message once. The bot also tests every token every `healthCheckHours` (3) |
| No working tokens | New listings go to staff review instead of on sale. Paid orders wait for staff. Nothing is skipped |
| First reply | Saved to `data/ms-sample.json` with the code masked, so you can see what Microsoft sends back |

Teach it each cape once: `/tokens learn code:<a code> cape:<the cape>`. Used codes work too, so you don't waste fresh ones.

Settings: `config.json` > `codeCheck.microsoft`. If the cape name is read from the wrong field, set `itemPath` (eg `"products.0.title"`). If Microsoft's name for a cape differs from the shop's, use `/product checkname`. Use `/tokens test code:` to see what a code unlocks.

### Cape emojis
Cape names use the server's own emojis, matched by name (Purple Heart Cape uses `:purpleheart:`, Followers Cape uses `:follower:`). To pick a different one, set `capeEmojis` in `config.json`, eg `{ "Experience Cape": "experience" }`. A cape with no matching emoji shows none. New emojis are picked up within 10 minutes or on `/reload`.

### Stopping fake listings
- **New suppliers** (`config.json` > `trust`): every listing waits for staff to Approve it in the staff log, they can only have `newSupplierMaxListed` codes live, and their money is held `newSupplierHoldHours` instead of `supplierHoldHours`. After `trustedAfterSales` sales that made it through the hold with no strikes, they're trusted automatically (or `/vet trust`).
- **Buyers** hit **Report a problem** on a delivered order (wrong cape, already redeemed, doesn't work). The supplier's money for that order freezes and staff get Replace / Refund / Not valid buttons.
- **Replace or Refund** takes the supplier's share back (from the hold, or out of their balance if it was already paid, which can go negative), gives them a strike and puts their other listings back into review. A replacement never comes from the same supplier.
- At `strikesToBan` strikes the supplier is banned: codes pulled, money frozen, role removed. `/vet info|trust|untrust|strike|ban` for staff.
- The buyer gets the code straight away. Only the **supplier's money** waits: their share (price minus `houseCutPercent`) is held for `supplierHoldHours` so buyers can report a bad code, then it moves to their balance. `/supply payout` sends a request to the staff log with Paid/Reject buttons.
- House stock is gone: staff who sell their own codes list them from a supplier desk like everyone else.
- Bad code? Staff run `/order replace id:<order> code:<n>`. The bot marks it bad, takes back the supplier's share if it's still held, and delivers a fresh code.
- **Codes are buyer-only.** They're DMed to the buyer, and the ticket only gets an "Order delivered" card with a **Reveal my codes** button that answers privately to the buyer (staff pressing it get nothing). Replacements work the same way. The staff log says who got which order, never the codes, and transcripts hide any code.
- Admins pick where codes go with `/setup delivery mode:`: **both** (default, DM + Reveal button), **ticket** (Reveal button only, no DM) or **dm** (DMs only, with a Reveal button as backup when DMs are closed). The ticket always gets a delivery message without codes. `/setup show` shows the current mode.
- Need to prove what was delivered? On the server: `sudo node scripts/order-codes.js <order number>` prints the exact codes, suppliers and times for that order. It only prints to that terminal.
- Right after the delivery message the buyer gets a second message with a **Vouch** button, once per order. It goes in the ticket, or in their DMs if the ticket is gone. The vouch card goes to the vouch channel with a running vouch number, the cape, avatar and comment, and the button then turns into "Vouched, thank you".
- If a buyer hits **Get staff** on a delivered order, the supplier's money for that order is frozen automatically. Staff get Release/Freeze buttons in the staff log.
- Tier roles update by themselves after every order based on total spend (`config.json` > `tiers`, add the role IDs).

## After a sale

| What | How |
|---|---|
| Customer role | Every Discord buyer gets the role in `config.json` > `shop.customerRoleId`. Earlier buyers are caught up at start. Website buyers have no Discord account, so they don't get it. |
| Automatic vouch | If a buyer hasn't vouched 24 hours after delivery (`shop.autoVouchHours`, 0 turns it off), the bot posts the sale in the vouches channel, marked as automatic and without the buyer's name. A real vouch later replaces it. It isn't shown on the website. |
| Staff sales | Sales by anyone with the staff role or Administrator, and codes listed on the dashboard, are left out of `/wallet`, "Capeify kept" in `/stats summary` and earnings on the dashboard, along with the fees on them. Each sale keeps what its seller was at the time; sales from before this existed are sorted once, by who is staff at the first start. |
| Undercut pings | A supplier is only pinged when a new price is now the first to sell. |

## Website store

The Discord shop as a website, for capeify.com, built into the bot. Same process, same database, same stock, same order flow.

| | |
|---|---|
| Prices | Always the cheapest code on the shelf, listed in the same order as the Discord panel. Live, refreshes every 20s. |
| Double sales | Impossible. Website and Discord both reserve through one SQLite transaction, and database triggers refuse to reserve or sell a code another order holds. Tested with two processes racing for the same codes (`npm test`). |
| Buyers | No account. Each order gets a private link (`/order#...`). Codes only ever show on that page. Only a hash of the link is stored. |
| Payments | Same wallet watcher, QR, timer (30 min, or what `/shop hold` says) that stops once a payment is seen, codes checked before payment and before delivery. |
| Staff | Website orders show in the staff log as "Website order #N". `/order info`, `/order cancel`, `/order deliver`, `/order replace` all work on them. |
| Look | Same design as the old capeify.com (layout, colours, Outfit + Plus Jakarta Sans fonts, real cape textures). Old links like `/checkout?cape=home` still work. |
| Email | Optional. With `RESEND_API_KEY` set, checkout asks for an email and the codes are emailed after delivery, like the old site. |
| Vouches | After delivery the order page asks for a vouch, once per order. It is posted in the Discord vouches channel as "Website buyer". The home page shows the latest 3 vouches and `/vouches` shows all of them, from Discord and the site. |
| Losing the page | The codes stay on the order's private link. The browser keeps the link under My orders, and the order page has Download codes and Copy link. |
| Get staff | One message per order from the order page to the staff actions channel, with the staff ping. On a delivered order it is a report on each of its codes, like the ticket's report form: the supplier can't cash out until staff press Replace, Refund or Not valid on the card. A replacement code or a refund they are owed shows on their order page. The buyer is told to join the Discord with their order number. |
| Limits | Visitors are counted by IPv4 address or IPv6 /64. Unpaid orders can hold 25 codes per visitor and 100 in all. In any 24 hours, a visitor can leave 20 orders unpaid and everyone together 400, then checkout refuses new ones. Without a payment, a visitor can send staff 2 messages in 24 hours and everyone together 10. Change them in `config.json` > `store`. |
| Old links | `/reviews` goes to `/vouches`. Any page that doesn't exist goes to the home page, so creators' old links still work. |
| Copy | `web.*` keys in content.md. `/reload` updates the site too. |

Turn it on: set `STORE_PORT=8080` and `STORE_TRUST_PROXY=1` in `.env`, restart the bot, then point nginx or Caddy at `127.0.0.1:8080` (see DEPLOY-STORE.md).

Look at it locally with fake stock: `npm run store:preview`, then open http://127.0.0.1:8090. Orders pay themselves after a few seconds, and what would go to Discord is printed in the terminal.

Vouches from the old site: `node scripts/import-vouches.js <old-site.db>` copies them in once. `--dry` only counts them.

## Commands

| Command | Who | What |
| --- | --- | --- |
| `/setup channels`, `/setup show` | Admin | Channels and roles |
| `/panel` | Staff | Post a panel |
| `/reload` | Staff | Reload `content.md` |
| `/product add`, `/product remove`, `/product hide`, `/product stock` | Staff | Add a cape (or bring a removed one back), remove one (unsold codes go back to suppliers, refused while in an open order), hide, see stock |
| `/wallet` | Staff | How much Capeify has made from all sales and where it came from. Only the person who runs it sees it |
| `/order info`, `/order deliver`, `/order recheck`, `/order replace`, `/order cancel`, `/order vouch` | Staff | Order tools. `recheck` looks for an order's crypto payment again in every service the bot can read. If it's confirmed, the order is reopened and delivered, also when it had expired. `deliver` on an order with no confirmed payment is only for the person in `MARK_PAID` (src/guild.js). `cancel` takes an order number or a buyer and puts the codes back on sale. `vouch` posts the delivered card and the Vouch button in the ticket. The buyer leaves the vouch, and the card shows the typed `service` instead of the cape |
| `/giveaway start` | Staff | Giveaway with an Enter button. Pings the Giveaway Pings role from `roles.buttons` in content.md. `tag_only:True` = only members wearing the server tag can enter; the tag is checked on entry, every 5 minutes and again at the draw |
| `/giveaway check`, `/giveaway reroll`, `/giveaway cancel` | Staff | `check` shows which entries look like alt accounts right now. `reroll` picks one more winner with the same checks, never someone who already won |
| `/giveaway member` | Staff | Always allow someone in giveaways, keep them out, or check them like everyone else again |
| `/funds hold/release` | Staff | Freeze one order's supplier money (deal gone wrong). It won't release after its hold until staff release it |
| `/funds freeze/unfreeze` | Staff | Freeze all of one supplier's money and block their payouts |
| `/funds pause/resume`, `/funds status` | Staff | Pause every payout, see what's held or frozen |
| `/stealemoji emoji: name:` | Staff | Copy emojis into the server: paste up to 10, or an emoji ID or image link. Animated works. Shows slots left |
| `/codes lookup code:`, `/codes forget code:` | Staff | See where a code is (on sale, sold, flagged, who listed it), or clear its record so it can be listed again |
| `/tokens status` | Admin | Test every Microsoft token, shows working / expired / rate limited (only the last 4 characters) |
| `/tokens add` | Admin | Private form to paste fresh tokens. Saved to the server, never shown again |
| `/tokens remove which:expired` | Admin | Remove dead tokens (or one by number, or all) |
| `/tokens test code:` | Admin | Check one code without redeeming it. Always says which cape it is (or that it can't tell) and shows Microsoft's reply |
| `/tokens learn code: cape:` | Admin | Teach the checker which cape a code's product id is |
| `/supply panel/add/list/balance/price/remove/payout` | Suppliers | Supplier desk, listings and cash out (minimum `minPayoutUsd`, default $10) |
| `/maintenance on/off/status` | Admin | Hide the server behind one maintenance channel, then bring the channels back. See below |
| `/setup verify` | Admin | `role:@Member` hides the server from anyone without that role, except #verify and #rules. Pressing **Verify** gives the role. `off:True` puts the channels back |
| `/layout sync` | Admin | Tidy the live server to match `layout.json`: moves channels into their categories, fixes bot/@everyone/staff permissions, creates missing ones, posts missing panels. Deletes and renames nothing |

## Maintenance mode

For turning an existing server into Capeify without deleting anything.

- `/maintenance on`: asks to confirm, then moves every channel into a hidden **archive** category (admins only, `archive-2` and up past 50 channels) and shows members one read-only **#maintenance** channel. Each channel's old category and permissions are saved in the database.
- `/maintenance off staff_role:@Staff`: does what `/layout sync` does, with the archived channels: puts them back with their messages and old permissions, makes only what's missing, and posts panels only where the bot has none. Order tickets and supplier desks go back too. Members see nothing until it has all worked. Then it deletes #maintenance and drops the archive to the bottom. If anything fails it stays in maintenance and lists what broke. Run it again and it picks up where it stopped. Channels that aren't in `layout.json` stay in the archive, and it lists them.
- `/layout sync` (no maintenance needed): uses the channels you already have. It matches each layout channel by name, ignoring emoji, separators, fancy fonts and case (`🏦 | buy-cape-codes` counts as cape-codes, `old-rules` doesn't count as rules). Other accepted names live in `aliases` in layout.json. Exact names win over aliases, aliases over close matches. Channels hidden in the maintenance archive are used too, with their old permissions put back. Then it moves them into the right category, sets only the bot, @everyone and staff overwrites, saves the /setup channel ids (so ids of deleted channels get replaced) and posts panels where the bot has none. Only channels with no match get created. `/layout sync preview:True` shows the plan and changes nothing. Needs the staff role set in `/setup channels`.
- The channel the bot already uses for something (`/setup channels`, or where a panel is) wins over any name match.
- Edit `layout.json` first to rename channels. Give the bot Administrator while you run this. Open tickets get archived too, so finish live orders first.

## Payments

`config.json` > `payments.provider`:

- `"wallet"` (default): your own wallet, no gateway and no fees beyond the network fee. The order ticket is the payment screen: amount, address, network, a QR code your wallet app can scan, Copy address / Copy amount buttons and a live countdown. The bot watches the chain and delivers once the payment confirms.
  - **The bot never holds a private key.** It only gets public info, so a hacked server can't move your money.
  - **BTC / LTC**: put the wallet's account public key in `BTC_XPUB` / `LTC_XPUB` (zpub, xpub, Ltub or Mtub; Electrum: Wallet > Information). Every order gets its own fresh address in your wallet. Use a wallet made just for the bot.
  - **ETH, USDT, USDC, DAI**: one address in `ETH_ADDRESS`. Every order gets a unique amount (eg `22.0003 USDT`) so the bot can tell payments apart. Needs a free `ETHERSCAN_API_KEY`. Confirmations: `wallet.confirmations.eth`.
  - **SOL**: one address in `SOL_ADDRESS`, unique amounts too. Uses the public Solana RPC, or set `SOLANA_RPC` to your own (Helius, QuickNode free tiers) if it rate limits.
  - Prices come from CoinGecko (USDT/USDC/DAI count as $1). Optional `COINGECKO_API_KEY`.
  - Wrong amount or wrong coin: no automatic match. The buyer hits **Get staff** and the person in `MARK_PAID` (src/guild.js) uses `/order deliver` once they've checked the wallet. Refunds are sent by hand from your wallet.
  - On start the bot lists any coin it can't take yet because something is missing in `.env`. Drop a coin from `config.json` > `coins` if you don't want it.
- Buyers pick 1 to `maxQuantity` codes from the dropdown, or **Custom amount** to type any number up to `maxCustomQuantity` (config.json, default 25, capped at stock). Every code is checked before payment, so big orders take longer to open.
- Unpaid orders expire after `reserveMinutes` and the codes go straight back into the supplier's stock.
- BTC and LTC addresses are read from several services (`SOURCES` in src/payments/wallet.js). One that is down, or whose newest block is too old, is skipped. An unpaid order only expires after two services answered, or half an hour late if only one does, and never while none of them work.
- A payment that arrives after an order expired is still picked up for 24 hours. After that, or if a buyer says they paid, staff run `/order recheck`.
- The moment a payment (full or part) shows up on chain, the timer stops for good. The order then never expires on its own and the buyer can't cancel it. It ends when it's delivered or staff use `/order deliver` / `/order cancel`. A part payment also posts a note in the staff log.
- Supplier payouts are never automatic: `/supply payout` creates a request in the staff log and nothing is paid until staff press **Paid** (after sending it from the wallet).
- `"nowpayments"`: hosted gateway, about 0.5% per payment. Needs `NOWPAYMENTS_API_KEY`. On start the bot checks the coin codes in `config.json` against NOWPayments and warns about any it doesn't recognise. Set `nowpaymentsSandbox: true` to test with fake money.
- `"manual"`: shows your own wallet address from `manualWallets`, and the person in `MARK_PAID` (src/guild.js) presses **Mark paid** to deliver.

## Keep in mind

- Codes are stored encrypted with `CODE_SECRET`. If you lose that value, stored codes can't be read.
- Your data lives in `data/capeify.db`. Back it up.
- The middleman panel opens a ticket with both people and staff and works out the fee (2%, $5 minimum, `config.json` > `middleman`). Staff run the actual escrow for now.
- Supplier applicants have to press **I accept** on the supplier terms (`supplier.terms` in content.md) before the form opens. The staff application card shows when they accepted.
- The price-changes channel (`/panel prices`) gets a post whenever a cape's lowest price moves, it sells out or it's back in stock.
- Members wearing the server tag get `config.json` > `giveaways.tagBonusEntries` extra entries, checked when winners are drawn. `/setup tagrole` makes the bot give a role to tag wearers (re-checked every `tagRoleSyncMinutes`).
- Giveaways are checked for alt accounts (`giveaways.guard` in config.json). Discord accounts under `minAccountDays` can't enter, and everyone has to be in the server for `minServerHours` before it ends. Right before the draw the bot looks for accounts made in one sitting, made and joined together, joined in one sitting with accounts of the same age, brought in together on one invite, or made or joined around the same time under the same name. Whoever invited most of such a group counts as its owner. Of three or more linked accounts none can win, of two only the one that was here first, and neither if one of them is blocked or a known spam account. Buyers, suppliers, boosters, staff and people allowed with `/giveaway member` are never taken out by these checks. Staff get the winners and the linked accounts in the actions log. The chance maths is in `src/altcheck.js`.
