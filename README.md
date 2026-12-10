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
2. Create a bot at https://discord.com/developers/applications, copy its token, and invite it to your server with the `bot` and `applications.commands` scopes and these permissions: Manage Channels, Manage Roles, Send Messages, Attach Files, Embed Links, Read Message History.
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
- Approved suppliers run `/supply add`, pick the cape, set a price and paste codes (one per line). Duplicates are rejected, even ones already sold.
- The shop panel always shows live stock and the lowest price. When someone buys, the bot takes the **cheapest** codes first (oldest first on a tie).
- The buyer picks a coin and amount, a private ticket opens with the payment details, and the bot checks the payment every 20 seconds. Once paid, codes are posted in the ticket (hidden behind spoilers) and DMed.
- **Codes are checked twice**: when the ticket opens and again right after payment, just before delivery. A code fails if its record changed (flagged bad, supplier no longer approved) or, when `codeCheck.url` is set, if that service says it's used. A failed code is flagged bad and swapped for the next cheapest one. If the second check can't pass (no stock, or the checker doesn't answer), the paid order goes on hold and staff get a **Send code anyway** button.
- `codeCheck.url`: optional. The bot POSTs `{"code": "..."}` and expects `{"ok": true}` or `{"ok": false}`. `CODE_CHECK_TOKEN` in `.env` is sent as a Bearer token. Leave it blank to only run the record check.
- The buyer gets the code straight away. Only the **supplier's money** waits: their share (price minus `houseCutPercent`) is held for `supplierHoldHours` so buyers can report a bad code, then it moves to their balance. `/supply payout` sends a request to the staff log with Paid/Reject buttons.
- Staff stock: `/supply add house:true` (no cut).
- Bad code? Staff run `/order replace id:<order> code:<n>`. The bot marks it bad, takes back the supplier's share if it's still held, and delivers a fresh code.
- After delivery the buyer gets a **Leave a vouch** button. The vouch card goes to the vouch channel with a running vouch number, amount, avatar and comment.
- If a buyer hits **Get staff** on a delivered order, the supplier's money for that order is frozen automatically. Staff get Release/Freeze buttons in the staff log.
- Tier roles update by themselves after every order based on total spend (`config.json` > `tiers`, add the role IDs).

## Commands

| Command | Who | What |
| --- | --- | --- |
| `/setup channels`, `/setup show` | Admin | Channels and roles |
| `/panel` | Staff | Post a panel |
| `/reload` | Staff | Reload `content.md` |
| `/product add`, `/product hide`, `/product stock` | Staff | Manage cape types, see stock |
| `/order info`, `/order deliver`, `/order replace` | Staff | Order tools |
| `/giveaway start` | Staff | Giveaway with an Enter button |
| `/funds hold/release` | Staff | Freeze one order's supplier money (deal gone wrong). It won't release after 24h until staff release it |
| `/funds freeze/unfreeze` | Staff | Freeze all of one supplier's money and block their payouts |
| `/funds pause/resume`, `/funds status` | Staff | Pause every payout, see what's held or frozen |
| `/supply add/list/balance/price/remove/payout` | Suppliers | Manage listings and cash out |
| `/maintenance on/off/status` | Admin | Hide the old server behind one maintenance channel, then build the new layout. See below |

## Maintenance mode

For turning an existing server into Capeify without deleting anything.

- `/maintenance on`: asks to confirm, then moves every channel into a hidden **archive** category (admins only, `archive-2` and up past 50 channels) and shows members one read-only **#maintenance** channel. Each channel's old category and permissions are saved in the database.
- `/maintenance off staff_role:@Staff`: builds the channels in `layout.json`, posts every panel (welcome last), saves the `/setup` values, deletes #maintenance and drops the archive to the bottom. If anything fails it stays in maintenance and lists what broke. Run it again and it picks up where it stopped.
- Edit `layout.json` first to rename channels. Give the bot Administrator while you run this. Open tickets get archived too, so finish live orders first.

## Payments

`config.json` > `payments.provider`:

- `"wallet"` (default): your own wallet, no gateway and no fees beyond the network fee. The order ticket is the payment screen: amount, address, network, a QR code your wallet app can scan, Copy address / Copy amount buttons and a live countdown. The bot watches the chain and delivers once the payment confirms.
  - **The bot never holds a private key.** It only gets public info, so a hacked server can't move your money.
  - **BTC / LTC**: put the wallet's account public key in `BTC_XPUB` / `LTC_XPUB` (zpub, xpub, Ltub or Mtub; Electrum: Wallet > Information). Every order gets its own fresh address in your wallet. Use a wallet made just for the bot.
  - **ETH, USDT, USDC, DAI**: one address in `ETH_ADDRESS`. Every order gets a unique amount (eg `22.0003 USDT`) so the bot can tell payments apart. Needs a free `ETHERSCAN_API_KEY`. Confirmations: `wallet.confirmations.eth`.
  - **SOL**: one address in `SOL_ADDRESS`, unique amounts too. Uses the public Solana RPC, or set `SOLANA_RPC` to your own (Helius, QuickNode free tiers) if it rate limits.
  - Prices come from CoinGecko (USDT/USDC/DAI count as $1). Optional `COINGECKO_API_KEY`.
  - Wrong amount or wrong coin: no automatic match. The buyer hits **Get staff** and staff use `/order deliver` once they've checked the wallet. Refunds are sent by hand from your wallet.
  - On start the bot lists any coin it can't take yet because something is missing in `.env`. Drop a coin from `config.json` > `coins` if you don't want it.
- Unpaid orders expire after `reserveMinutes` and the codes go straight back into the supplier's stock.
- Supplier payouts are never automatic: `/supply payout` creates a request in the staff log and nothing is paid until staff press **Paid** (after sending it from the wallet).
- `"nowpayments"`: hosted gateway, about 0.5% per payment. Needs `NOWPAYMENTS_API_KEY`. On start the bot checks the coin codes in `config.json` against NOWPayments and warns about any it doesn't recognise. Set `nowpaymentsSandbox: true` to test with fake money.
- `"manual"`: shows your own wallet address from `manualWallets`, and staff press **Mark paid** to deliver.

## Keep in mind

- Codes are stored encrypted with `CODE_SECRET`. If you lose that value, stored codes can't be read.
- Your data lives in `data/capeify.db`. Back it up.
- The middleman panel opens a ticket with both people and staff and works out the fee. Staff run the actual escrow for now.
