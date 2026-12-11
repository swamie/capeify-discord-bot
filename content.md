<!--
  CAPEIFY COPY FILE
  ======================
  Every piece of text the bot shows lives here. Edit freely, then run /reload in Discord
  (or restart the bot). If you change any "banner." text, run: npm run banners

  How it works:
  - Each "## key" line starts a block. Everything under it, up to the next "## ", is the text.
  - Don't rename the keys (the part after ##). Only change the text under them.
  - {words in curly brackets} get filled in by the bot. Keep them if you want the value shown.
  - Discord markdown works: **bold**, *italic*, > quote, -# small text, `code`.
  - Lines starting with "# " are just section titles for you. The bot ignores them.
  - Use "---" on its own line inside a block to put a divider there.
-->

# Brand

## brand.name
Capeify

## brand.footer
-# Capeify · Minecraft cape codes. Staff only talk to you inside tickets.

# Shop (cape codes)

## banner.shop.headline
Cape Codes

## banner.shop.pill
Instant delivery

## banner.shop.sub
Grab a cape, pay in crypto, code lands in your ticket.

## banner.shop.small
Lowest price first · 7 coins

## shop.title
## Cape Codes

## shop.body
Pick a cape below, choose how many and pay with crypto. Your code drops in a private ticket the moment the payment confirms.

## shop.howitworks
`1` Pick a cape from the menu.
`2` Choose your coin and how many.
`3` Pay the amount shown in your ticket.
`4` Your code drops in automatically.

## shop.stock_header
**In stock right now**

## shop.stock_line
{emoji} **{name}** from **{price}** · {stock} left

## shop.stock_empty
Nothing in stock right now. Check back soon or ping staff.

## shop.select_placeholder
Pick a cape to buy

## shop.select_option
From {price} · {stock} in stock

## shop.out_of_stock
That cape just sold out. Try another one or check back soon.

## shop.choose_title
### {name}

## shop.choose_body
Cheapest code right now is **{price}**. We always sell the cheapest code first.
Pick a coin and how many you want.

## shop.coin_placeholder
Pick a coin

## shop.qty_placeholder
How many?

## shop.qty_option
{qty} for {total}

## shop.confirm_button
Open order

## shop.pending_order
You already have an open order: {channel}. Finish or cancel that one first.

## shop.order_opened
Your order is open in {channel}.

# Order ticket

## order.title
### Order #{id}

## order.summary
**{qty}x {product}**
Total: **{total}**
Coin: **{coin}**

## order.pay_header
**Send exactly this amount**

## order.pay_body
**Amount:** `{amount} {coin}`
**Address:** `{address}`
**Network:** {network}

## order.network_utxo
{name}

## order.network_eth
Ethereum (ERC-20)

## order.network_erc20
Ethereum (ERC-20) only

## order.network_sol
Solana

## order.qr_note
-# Scan with your wallet app. The address and amount fill in for you.

## order.copy_address_button
Copy address

## order.copy_amount_button
Copy amount

## order.pay_link
Or pay on the invoice page: {link}

## order.pay_note
-# Send the **exact** amount in one transaction, down to the last digit. That's how we match it to your order. If your exchange takes its fee out of what you send, add the fee on top. This order expires {expires}. Once we see your payment you get extra time to confirm.

## order.manual_note
-# Staff will confirm your payment by hand. Post your transaction ID here once you've sent it.

## order.status_waiting
⏳ Waiting for payment

## order.status_confirming
🔄 Payment seen, waiting for confirmations

## order.status_partial
⚠️ Only part of the payment arrived. Send the rest or hit **Get staff**.

## order.status_paid
✅ Paid. Delivering your code now.

## order.status_expired
⌛ This order expired and the codes went back on the shelf. Open a new one when you're ready.

## order.status_check_hold
⏸️ Payment received. Your code is getting a final check before we send it. Staff have been pinged and will sort it out shortly.

## order.check_hold_staff
{staff} Order #{id} is paid but on hold: {reason}. Check the code by hand, then hit the button to send it.

## order.force_button
Send code anyway (staff)

## order.already_delivered
This order was already delivered.

## order.status_cancelled
Order cancelled.

## order.cancel_button
Cancel

## order.problem_button
Get staff

## order.close_button
Close

## order.vouch_button
Vouch

## order.markpaid_button
Mark paid (staff)

## order.delivered_title
### Here's your order

## order.delivered_body
Thanks for buying with Capeify. Your {qty_word} below. Click to reveal.

## order.delivered_code
**{n}.** ||`{code}`||

## order.delivered_footer
-# Redeem it at minecraft.net/redeem right away. Wrong cape or not working? Hit **Report a problem** within 24 hours.

## order.dm_intro
Your Capeify order #{id} is done. Here are your codes:

## order.report_button
Report a problem

## report.modal_title
Report a problem

## report.reason_label
What's wrong?

## report.reason_wrong
Wrong cape

## report.reason_used
Already redeemed

## report.reason_invalid
Code doesn't work

## report.reason_other
Something else

## report.code_label
Which code?

## report.note_label
What happened?

## report.note_placeholder
Eg: got the Aurora cape, not Experience. Add a screenshot in the ticket.

## report.thanks
Thanks. Staff have been pinged. Post a screenshot of the redeem page or your capes in this ticket to speed it up.

## report.posted
{staff} Report #{id} is in. Staff will check it shortly.

## report.already
You've already reported that code. Staff are on it.

## report.nothing
Nothing on this order to report.

## report.replaced_buyer
Sorry about that. Here's a replacement:

## report.refund_buyer
Sorry about that. Staff will refund **{amount}** to you in the coin you paid with. Post your wallet address here.

## report.dismissed_buyer
Staff checked your report on order #{id} and couldn't confirm it. Hit **Get staff** if you think that's wrong.

## order.problem_sent
Staff have been pinged and will check this ticket shortly.

## order.problem_staff
{staff} {user} needs help with order #{id}.

## order.closing
Closing this ticket in 10 seconds.

## order.not_yours
That's not your order.

# Vouches

## vouch.modal_title
Leave a vouch

## vouch.modal_label
How did it go?

## vouch.modal_placeholder
smooth deal, chill dude

## vouch.thanks
Thanks! Your vouch is up in {channel}.

## vouch.already
You've already vouched for this order.

## vouch.card_header
**{brand}** · Vouch #{number}

## vouch.card_amount
**{amount}** · {qty}x {product}

## vouch.card_user
{mention}
-# {username}

## vouch.card_comment
> {comment}

## vouch.card_footer
-# {date}

## banner.vouches.headline
Vouches

## banner.vouches.pill
Real orders

## banner.vouches.sub
Posted by the bot after every finished order.

## banner.vouches.small
Numbered · Can't be edited

## vouches.title
## Vouches

## vouches.body
Every vouch below comes from a finished order. The bot posts it, staff can't edit it, and the number only goes up.

# Suppliers

## banner.supplier.headline
Sell With Us

## banner.supplier.pill
Your price

## banner.supplier.sub
List your cape codes and get paid when they sell.

## banner.supplier.small
{cut}% cut · Paid in crypto

## supplier.title
## Become a supplier

## supplier.body
Anyone can sell cape codes through Capeify. You set the price, we handle the buyers, payments and delivery.

## supplier.howitworks
`1` Hit **Apply** and tell us about your stock.
`2` Once approved, add codes with `/supply add`.
`3` The lowest price always sells next, so price smart.
`4` Your share lands in your balance. Cash out with `/supply payout`.

## supplier.fees
**Our cut**
We keep **{cut}%** of each sale. Your code goes to the buyer straight away. Your money is held for {hold} hours after the sale, so a buyer has time to report a bad code, then it moves to your balance.

**New suppliers**
Until you've got {trusted} clean sales, staff check your listings, you can have {maxlive} codes live at once and your money is held for {newhold} hours.

**Selling a fake?** If a buyer gets a different cape than you listed, they get a replacement or refund, your share is taken back and you get a strike. {strikes} strikes and you're banned.

## supplier.apply_button
Apply

## supplier.apply_modal_title
Supplier application

## supplier.apply_q1
Which capes can you supply?

## supplier.apply_q2
Roughly how many codes, and how often?

## supplier.apply_q3
Anything else we should know?

## supplier.apply_sent
Application sent. Staff will get back to you here.

## supplier.apply_already
You're already a supplier or have an application waiting.

## supplier.app_staff
### New supplier application
{mention} ({username})

**Capes:** {q1}
**Volume:** {q2}
**Notes:** {q3}

## supplier.approve_button
Approve

## supplier.deny_button
Deny

## supplier.approved_dm
You're in. You can now add codes with `/supply add`.

## supplier.denied_dm
Your supplier application wasn't approved this time.

## supplier.not_supplier
You need to be an approved supplier for that. Apply in the supplier channel.

## supply.add_modal_title
Add cape codes

## supply.add_product_label
Which cape?

## supply.add_price_label
Price per code (USD)

## supply.add_codes_label
Codes, one per line

## supply.added
Added **{added}** codes at **{price}** each.{skipped}

## supply.skipped
 Skipped {count} that were duplicates or already listed.

## supply.bad_price
Price has to be a number between {min} and {max}.

## supply.list_title
### Your listings

## supply.list_line
{product} · **{price}** · {count} available

## supply.list_empty
You have no codes listed right now.

## supply.balance
### Your balance
Ready to cash out: **{available}**
Unlocking soon: **{pending}**
Sold so far: **{sold}** codes

## supply.price_updated
Updated {count} of your {product} codes to **{price}**.

## supply.removed
Pulled {count} of your {product} codes from the shop.

## supply.payout_sent
Payout request for **{amount}** in {coin} sent. Staff will pay it shortly.

## supply.check_held
**{count}** code(s) couldn't be checked right now, so staff will look at them before they go on sale.

## supply.check_failed
**{count}** code(s) didn't pass the check and weren't listed:
{list}

## supply.limit
New suppliers can have up to **{max}** codes live at once. You've got {live}, so you can add {left} more. The limit goes away once you're trusted.

## supply.added_review
Got it. **{added}** codes at **{price}** are waiting for a quick staff check, then they go on sale. You'll get a DM. {skipped}
-# New suppliers' listings are checked and their money is held a bit longer. That stops once you're trusted.

## supply.review_ok_dm
✅ Your listing of {count}x {product} at {price} is live.

## supply.review_no_dm
❌ Staff didn't approve your listing of {count}x {product} at {price}. Open a ticket in #support if you want to know why.

## supply.strike_dm
⚠️ You got a strike ({strikes}/{max}): {why}. The buyer was made whole and your share for that code was taken back. Your other listings are off sale until staff check them again. At {max} strikes you're banned as a supplier.

## supply.banned_dm
⛔ You've been banned as a supplier. Your listings were pulled and your balance is frozen while staff review it.

## supply.payout_paused
Payouts are on hold right now. Your balance is safe. Open a ticket in #support if you have questions.

## supply.payout_low
You need at least **{min}** ready to cash out. You have **{available}**.

## supply.payout_staff
### Payout request #{id}
{mention} wants **{amount}** in **{coin}**
`{address}`

## supply.payout_paid_button
Mark paid

## supply.payout_reject_button
Reject

## supply.payout_paid_dm
Your payout #{id} for {amount} was sent.

## supply.payout_rejected_dm
Your payout #{id} was rejected and the amount went back to your balance. Ask staff why.

## supply.sold_dm
One of your {product} codes just sold for **{price}**. Your **{share}** is held for {hold} hours, then it moves to your balance.

# Middleman

## banner.middleman.headline
Middleman

## banner.middleman.pill
Escrow

## banner.middleman.sub
Trading with someone? Let staff hold the money.

## banner.middleman.small
Flat fee under $250 · Logged tickets

## middleman.title
## Middleman deals

## middleman.body
Buying or selling something with another member? Open a deal and staff hold the payment in the middle. Nobody gets paid until both of you say it's done.

## middleman.steps
`1` Choose the coin you're trading in from the menu.
`2` Tag the other person, say what's being traded and for how much.
`3` Staff join the ticket and post where to send the money.
`4` Once the goods change hands, staff release the payment.

## middleman.fee
**Fees**
`$0 - $100` · $3 flat
`$100 - $250` · $4 flat
`$250+` · 2%
-# Decide between you who covers it. Network fees aren't included.

## middleman.problem
-# Stuck? Hit **Get staff** in the ticket and someone will jump in.

## middleman.select_placeholder
Choose a coin to open a deal

## middleman.modal_title
Start a middleman deal

## middleman.modal_other
Who's the other person?

## middleman.modal_item
What's being traded?

## middleman.modal_amount
Deal value in USD

## middleman.ticket_title
### Middleman deal #{id}

## middleman.ticket_body
**Opened by** {mention}
**Trading with** {other}
**For** {item}
**Value** {amount} in {coin} · fee {fee}

Wait for staff before sending anything.

## middleman.opened
Your deal ticket is open: {channel}

# Tiers

## Tiers

## tiers.mine
You've spent **{spent}** over **{orders}** orders. Your tier: **{tier}**.{next}

## tiers.next
 **{needed}** more to reach **{name}**.

## tiers.none
No tier yet

# Trading

## banner.trading.headline
Trading

## banner.trading.pill
Community

## banner.trading.sub
Buy, sell and swap with members.

## banner.trading.small
Use a middleman · Stay safe

## trading.title
## Trading

## trading.body
Post what you're buying, selling or swapping. Deals here are between members, not with Capeify.

## trading.rules
**Keep it safe**
`1` Use {middleman} for anything you can't afford to lose. Staff hold the money until both sides are happy.
`2` Staff will never DM you first. Anyone who does is a scammer.
`3` No ads for other servers or shops.
`4` Keep deals in this channel or a middleman ticket so there's a record.

# New members

## banner.guide.headline
Start Here

## banner.guide.pill
New?

## banner.guide.sub
How buying works, plus the words you'll see around.

## banner.guide.small
2 min read

## guide.title
## New here?

## guide.body
Capeify is a marketplace for Minecraft stuff. Check the vouches, browse the market and pay with crypto.

## guide.buying
**How buying works**
`1` Find something you want. Hit **Make an offer** or **Buy it now** on its post. Cape codes go through the shop menu.
`2` A private ticket opens. Only you and staff can see it.
`3` You pay us, then you get your product.
`4` The seller gets paid once you confirm.

## guide.glossary
**Words you'll see**
**C/O** · Current offer. The highest offer so far.
**BIN** · Buy it now. Pay this and it's yours.
**MM** · Middleman. We hold the money until both sides are happy.
**Vouch** · A review from a finished deal.

# Info panels

## banner.rules.headline
Rules

## banner.rules.pill
Read first

## banner.rules.sub
Short list. Break them and you're out.

## banner.rules.small


## rules.title
## Rules

## rules.body
`1` Be respectful. No harassment, slurs or drama.
`2` No scamming, chargebacks or fake vouches.
`3` Deals only happen in tickets. Staff never DM you first.
`4` No advertising or DM advertising.
`5` No alts to dodge bans.
`6` Follow Discord's Terms of Service.

## banner.tos.headline
Terms

## banner.tos.pill
Fine print

## banner.tos.sub
Buying from Capeify means you agree to these.

## banner.tos.small


## tos.title
## Terms of Service

## tos.body
Coming soon. Staff are still writing these up.

## banner.news.headline
News

## banner.news.pill
Updates

## banner.news.sub
Restocks, price drops and what's new.

## banner.news.small
Turn on pings

## news.title
## News

## news.body
Restocks, price drops and server updates get posted here first.

## banner.tagperks.headline
Tag Perks

## banner.tagperks.pill
Rep the tag

## banner.tagperks.sub
Wear the server tag, get stuff.

## banner.tagperks.small
Role · Bonus entries

## tagperks.title
## Tag perks

## tagperks.body
Put the Capeify server tag on your profile and you get:
**·** A special role and colour
**·** Extra giveaway entries
**·** First look at restocks

## banner.giveaways.headline
Giveaways

## banner.giveaways.pill
Free capes

## banner.giveaways.sub
Hit Enter. The bot picks winners at random.

## banner.giveaways.small


## giveaways.title
## Giveaways

## giveaways.body
Giveaways get posted here. Press **Enter** on one to join. The bot picks the winners when the timer ends.

## giveaway.title
### 🎁 {prize}

## giveaway.body
Ends {ends}
**{winners}** winner(s) · **{entries}** entries
-# Hosted by {host}

## giveaway.enter_button
Enter

## giveaway.entered
You're in. Good luck!

## giveaway.left
You've left the giveaway.

## giveaway.ended_body
Ended {ends}
Winner(s): {winnerlist}

## giveaway.no_entries
Nobody entered.

## giveaway.winner_post
🎉 Congrats {winnerlist}! You won **{prize}**. Open a ticket to claim it.

# Generic

## common.no_permission
Only staff can do that.

## common.not_setup
The bot isn't set up yet. Staff need to run `/setup channels` first.

## common.error
Something broke on our end. Try again, or ping staff if it keeps happening.

## common.reloaded
Copy reloaded from content.md.

# Banner extras

## brand.tagline
Minecraft cape codes

## banner.strip.order
Your order

## banner.strip.delivered
Delivered

## banner.strip.vouch
New vouch

## banner.strip.giveaway
Giveaway

## banner.strip.deal
Middleman deal

# Welcome

## banner.welcome.headline
Welcome

## banner.welcome.pill
Capeify

## banner.welcome.sub
The easiest place to grab Minecraft cape codes.

## banner.welcome.small
Instant delivery · Crypto only

## welcome.title
## Welcome to Capeify

## welcome.body
Cape codes, delivered by the bot the second your payment lands. No waiting on staff, no DMs, no stress.

## welcome.channels
**Where to go**
{shop} · buy cape codes
{guide} · new here? start with this
{payments} · coins we take and how paying works
{vouches} · proof from real orders
{support} · need a hand? open a ticket
{general} · hang out and chat
{trading} · buy, sell and swap with members

# Payments

## banner.payments.headline
Payments

## banner.payments.pill
Crypto only

## banner.payments.sub
Seven coins, one simple flow.

## banner.payments.small
LTC · BTC · ETH · SOL · USDT · USDC · DAI

## payments.title
## Paying with crypto

## payments.body
Every order gets its own payment address and exact amount. The bot watches it and hands over your code once it confirms.

## payments.coins
**Coins we take**
{coins}

## payments.how
**How it goes**
`1` Pick your coin when you open an order.
`2` Send the **exact** amount shown to the address in your ticket.
`3` Wait for the network to confirm. LTC and SOL are the quickest.
`4` Your code drops in the ticket and your DMs.

## payments.notes
**Good to know**
Send it in one transaction. Network fees are on you.
You have 30 minutes to send payment. If time runs out, just open a new one.
USDT, USDC and DAI are on Ethereum (ERC-20) only. Don't send them on other chains.
-# Sent the wrong amount or the wrong coin? Hit **Get staff** in your ticket right away.

# Support

## banner.support.headline
Support

## banner.support.pill
Real humans

## banner.support.sub
Something not right? We'll sort it.

## banner.support.small
Private tickets · Fast replies

## support.title
## Need help?

## support.body
Open a ticket and tell us what's up. Only you and staff can see it.

## support.topics
**Good reasons to open one**
A code didn't work
Payment sent but no code
Questions before you buy
Supplier or partner stuff

## support.button
Open a ticket

## support.modal_title
Open a support ticket

## support.modal_q1
What do you need help with?

## support.modal_q2
Order number (if you have one)

## support.ticket_body
### Support ticket
{mention}

**Issue:** {q1}
**Order:** {q2}

Staff will be with you shortly.

## support.opened
Your ticket is open: {channel}

# FAQ

## banner.faq.headline
FAQ

## banner.faq.pill
Quick answers

## banner.faq.sub
The stuff everyone asks.

## banner.faq.small
Read before opening a ticket

## faq.title
## Frequently asked

## faq.body
**How fast do I get my code?**
Right after your payment confirms. Usually a couple of minutes.

**How do I redeem it?**
Go to minecraft.net/redeem, sign in and paste the code.

**Why is one listing cheaper than another?**
Suppliers set their own prices. We always sell you the cheapest one first.

**Do you check codes?**
Twice. Once when your ticket opens and again right before we send it. If one fails, the bot swaps in the next one.

**What if I get the wrong cape, or the code doesn't work?**
Hit **Report a problem** in your order ticket within 24 hours. You get a replacement or a refund, and the supplier pays for it.

**Can I pay with card or PayPal?**
Not right now. Crypto only.

**Will staff ever DM me first?**
Never. Anyone DMing you claiming to be staff is a scammer.

## banner.strip.support
Support

# Maintenance mode (/maintenance on)

## banner.maintenance.headline
Back soon

## banner.maintenance.pill
Maintenance

## banner.maintenance.sub
We're setting up the new Capeify. Stay in the server, the channels come back on their own.

## banner.maintenance.small
New shop · New channels

## maint.title
### We're rebuilding

## maint.body
Capeify is getting a fresh setup. The old channels are tucked away while we put the new shop together, so there's nothing to click just yet.

Stay in the server. The new channels will show up for you on their own once we're done.

## maint.footer
-# Updates land here first. Staff only talk to you inside tickets, so ignore any DMs claiming otherwise.

## maint.topic
Capeify is being rebuilt. Back soon.
