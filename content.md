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
Buy Your Cape

## banner.shop.pill
Instant delivery

## banner.shop.sub
Grab a cape, pay in crypto, code lands in your ticket.

## banner.shop.small
Lowest price first · 7 coins

## shop.title
## Buy Your Cape

## shop.body
Pick a cape below, choose how many and pay with crypto. Your code drops in a private ticket the moment the payment confirms.

## shop.howitworks
`1` Pick a cape from the menu.
`2` Choose your coin and how many.
`3` Pay the amount shown in your ticket.
`4` Your code drops in automatically.

## shop.stock_header
**In stock right now**
-# Prices include our {fee}% service fee. What you see is what you pay.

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

## shop.own_only
You can't buy your own cape. The only **{name}** codes in stock right now are yours.

## shop.choose_title
### {name}

## shop.choose_body
Cheapest code right now is **{price}**. We always sell the cheapest code first.
Pick a coin and how many you want.
-# Prices include our {fee}% service fee (at least {feemin} per order). The full breakdown shows below before you open the order.

## shop.summary
---
**Your order**
{qty}x {name} · {sub}
Service fee ({pct}%, at least {feemin}) · {fee}
### Total {total}
-# Paid in {coin}. Hit **Open order** to get your payment address.

## shop.coin_placeholder
Pick a coin

## shop.qty_placeholder
How many?

## shop.qty_option
{qty} for {total}

## shop.qty_custom
Custom amount

## shop.qty_custom_desc
Type any amount up to {max}

## shop.qty_custom_chosen
{qty} for {total} (custom)

## shop.qty_modal_title
How many codes?

## shop.qty_modal_label
Amount

## shop.qty_modal_placeholder
A number from 1 to {max}

## shop.qty_bad
That amount doesn't work. Type a whole number from 1 to {max}.

## shop.confirm_button
Open order

## shop.generating
⏳ Generating your payment, please wait. This can take a few seconds while we check your codes.

## shop.order_held
Your order #{id} is waiting on staff: a payment for it came in, so it can't be cancelled from here. Staff have been told. Open a ticket if you need help.

## shop.order_setting_up
Your order is still being set up. Your ticket will show up in a moment.

## shop.order_cancelled_note
Order #{id} is cancelled. Pick your cape again to start a new one.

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

## order.summary_fee
**{qty}x {product}**
Price: **{price}**
Service fee ({pct}%): **{fee}**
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
Ethereum (mainnet)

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
-# Send the **exact** amount in one transaction, down to the last digit. That's how we match it to your order. Sending from an exchange? Check the amount that arrives is exact, as some take their fee out of it. If it doesn't match, hit **Get staff**. This order expires {expires}. Once we see your payment the timer stops.

## order.manual_note
-# Staff will confirm your payment by hand. Post your transaction ID here once you've sent it.

## order.status_waiting
⏳ Waiting for payment

## order.status_confirming
🔄 Payment seen, waiting for confirmations

## order.timer_stopped
-# ⏸️ We've seen your payment, so the timer is stopped. This ticket stays open until your codes are delivered.

## order.cancel_after_payment
A payment for this order is already on the way, so it can't be cancelled here. Press **Get staff** if something's wrong.

## order.payment_seen_msg
💸 {user} we've spotted your **{coin}** payment for order #{id}. It's waiting for network confirmations now, and your code is sent automatically as soon as it confirms. You don't need to do anything.

## order.payment_partial_msg
⚠️ {user} part of your **{coin}** payment for order #{id} arrived, but it's less than the amount shown. Send the rest to the same address, or press **Get staff**.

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

## order.force_short
⚠️ Order #{id} is still missing a code and there's no stock to fill it at the price they paid. Add stock, or refund the buyer for the missing code by hand.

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
### Order delivered

## order.delivered_body
{user} order #{id} is done. Thanks for buying with Capeify. Your {qty_word} ready.

## order.delivered_dm_ok
🔒 Only you can see your codes. We've DMed them to you, and you can press **Reveal my codes** any time to see them again.

## order.delivered_dm_closed
🔒 Only you can see your codes. Your DMs are closed, so press **Reveal my codes** to see them.

## order.delivered_ticket_only
🔒 Only you can see your codes. Press **Reveal my codes** to see them, any time.

## order.delivered_dm_only
📬 We've sent your codes to your DMs. Only you can see them.

## order.reveal_button
Reveal my codes

## order.reveal_title
### Your codes for order #{id}
-# Only you can see this.

## order.reveal_not_yours
Only the buyer can see these codes.

## order.replaced_code
**{n}.** ~~replaced~~

## order.replacement_title
### Replacement code for order #{id}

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

## report.code_done
That code was already replaced or refunded, so there's nothing more to report on it. Open a ticket if something's still wrong.

## report.nothing
Nothing on this order to report.

## report.replaced_buyer
Sorry about that. We've sent you a replacement code.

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
{cut}% cut · ${min} min payout

## supplier.title
## Become a supplier

## supplier.body
Anyone can sell cape codes through Capeify. You set the price, we handle the buyers, payments and delivery.

## supplier.howitworks
`1` Hit **Apply** and tell us about your stock. A private channel opens for you and staff.
`2` Once you're accepted, read the supplier rules and agree to them.
`3` Your supplier desk opens in that channel: add codes, set prices and cash out from there.
`4` The lowest price always sells next, so price smart. Cash out once you have **{minpayout}** or more.

## supplier.fees
**Our cut**
We keep **{cut}%** of each sale. Your code goes to the buyer straight away. Your money is held for {hold} hours after the sale, so a buyer has time to report a bad code, then it moves to your balance.

**Minimum payout: {min}**
You can only cash out once your balance is **{min} or more**. Anything under that stays safe in your balance until you sell more.

**New suppliers**
Until you've got {trusted} clean sales, staff check your listings, you can have {maxlive} codes live at once and your money is held for {newhold} hours.

**Cashing out**
The minimum payout is **{minpayout}**. Anything under that stays safe in your balance until it gets there.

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
Application sent. Staff will get back to you soon.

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
You're in. Run `/supply panel` to read and agree to the supplier rules, then your supplier desk opens.

## supplier.denied_dm
Your supplier application wasn't approved this time.

## supplier.not_supplier
You need to be an approved supplier for that. Apply in the supplier channel.

## supply.add_modal_title
Add cape codes

## supply.add_product_label
Which cape?

## supply.add_price_label
Your price per code (USD)

## supply.add_price_help
What you get before our cut. Buyers pay this plus our {pct}% fee. You'll see the breakdown next.

## supply.add_codes_label
Codes, one per line

## supply.check_title
### Check your listing
**{count}x {cape}**

## supply.check_lines
Supplier cape price: **{price}**
Capeify fee (paid by the buyer, {pct}%, at least {feemin} per order): **{fee}**
Final price on market: **{market}**
You get per sale: **{yours}** (after our {cut}% supplier fee)
{rank}

## supply.check_rank_alone
Nobody else is selling this cape right now.

## supply.check_rank_first
You'll be the cheapest on the market (next cheapest: {next}).

## supply.check_rank_tie
Same price as the cheapest on the market ({market}). Whoever listed first sells first.

## supply.check_rank_behind
Not the cheapest: the cheapest on the market is {market} (listed at {listed}). List under {listed} to sell first.

## supply.check_review
-# New suppliers' listings get a quick staff check before they go on sale.

## supply.check_footer
-# Nothing is listed until you press **List them**.

## supply.check_go
List them

## supply.check_edit
Change

## supply.check_cancel
Cancel

## supply.checking
Checking your **{count}** codes with Microsoft before they go on sale. This takes about **{time}**, so hold on: this message updates by itself when it's done.
-# No need to press anything again.

## supply.checking_progress
Checked **{done}** of **{count}** codes, about **{time}** to go. Hold on, this message updates by itself.

## supply.check_crashed
Something went wrong while checking your codes, so nothing was listed. Press **Add codes** and try again, or ping staff if it keeps happening.

## supply.recheck_done
Your **{product}** codes that couldn't be checked earlier have been checked again: **{live}** on sale, **{waiting}** waiting for staff approval, **{failed}** failed, **{unknown}** still to check (the bot keeps trying).

## supply.check_crashed_after
Something went wrong partway through. **{count}** of your codes were already listed; check **Market** or your desk, then add any missing ones again.

## supply.check_old
That's an older check. Use the newest one, or press **Add codes** again.

## supply.checking_retry
Microsoft asked us to slow down, so **{count}** code(s) are being checked again in a moment. Hold on, this message updates by itself.

## supply.check_busy
Still checking your codes, hold on. The message above updates by itself when it's done.

## supply.check_expired
That listing check timed out. Press **Add codes** again.

## supply.check_cancelled
Cancelled. Nothing was listed.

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
-# You can cash out once you have **{min}** ready.

## supply.house_gone
House stock is gone. List your codes from your own supplier desk with **Add codes**, like every other supplier.

## supply.price_reserved
-# {count} more are in a buyer's open order: they keep the old price for that buyer, and switch to the new price if that order doesn't go through.

## supply.price_updated
Updated {count} of your {product} codes to **{price}**.

## supply.removed
Pulled {count} of your {product} codes from the shop.

## supply.payout_sent
Payout request for **{amount}** in {coin} sent. Staff will pay it shortly.

## supply.check_held
**{count}** code(s) couldn't be checked right now (Microsoft was busy). The bot checks them again by itself over the next few minutes and tells you how it went.

## supply.cape_removed_dm
Staff removed **{product}** from the shop, so your {count} unsold {product} code(s) were taken off sale. Nothing was sold or lost. They're still yours.

## supply.already
**{count}** code(s) are already in the system, so they weren't added:
{list}

## supply.none_added
No codes were added.

## supply.check_failed
**{count}** code(s) didn't pass the check and weren't listed:
{list}

## supply.limit
New suppliers can have up to **{max}** codes live at once. You've got {live}, so you can add {left} more. The limit goes away once you're trusted.

## supply.added_review
Got it. **{added}** codes at **{price}** are waiting for a quick staff check, then they go on sale. You'll get a DM. {skipped}
-# New suppliers' listings are checked and their money is held a bit longer. That stops once you're trusted.

## supply.review_ok_dm
✅ Staff approved your listing: **{count}x {product}** at **{price}** is on sale now.

## supply.review_no_dm
❌ Staff didn't approve your listing of **{count}x {product}** at **{price}**, so those codes aren't on sale. Ask staff here if you want to know why.

## supply.strike_dm
⚠️ You got a strike ({strikes}/{max}): {why}. The buyer was made whole and your share for that code was taken back. Your other listings are off sale until staff check them again. At {max} strikes you're banned as a supplier.

## supply.banned_dm
⛔ You've been banned as a supplier. Your listings were pulled and your balance is frozen while staff review it.

## supply.payout_paused
Payouts are on hold right now. Your balance is safe. Open a ticket in #support if you have questions.

## supply.payout_not_posted
⚠️ Your payout request couldn't reach staff right now, so nothing was taken from your balance. Try again in a few minutes, or open a ticket.

## supply.payout_requote_sent
A payment for this payout is already on its way, so it can't be quoted again. [View the transaction]({link})

## supply.payout_chain_down
Couldn't read the {coin} chain just now ({error}), so this wasn't done: the bot can't tell yet whether the payment already went out. Try again in a minute. If you already sent it, use **Mark paid**.

## supply.payout_reject_sent
A payment for this payout is already on its way, so it can't be rejected. If it's wrong, sort it out with the supplier first. [View the transaction]({link})

## supply.payout_low
The minimum payout is **{min}** and you have **{available}** ready. Your balance stays put and keeps growing with each sale until it reaches {min}.

## supply.payout_staff
### Payout request #{id}
{mention} wants **{amount}** in **{coin}**
`{address}`

## supply.payout_paid_button
Mark paid

## supply.payout_approve_button
Approve & pay

## supply.payout_requote_button
New quote

## supply.payout_approved
**Send exactly `{amount} {coin}`** to the address above ({usd} at the price {time})
Scan the QR code with your wallet app, or copy the address and amount.
-# Pay link: `{uri}`
-# Approved by {staff}. The bot is watching {mention}'s wallet and marks this paid by itself once the payment confirms. Prices move, so press **New quote** if you send it much later.

## supply.payout_seen
🔄 **Payment seen**, waiting for the network to confirm it. This card updates by itself. [View the transaction]({link})

## supply.payout_done
✅ Paid payout #{id} · {amount} ({coinAmount}) to {mention} · [View the transaction]({link})

## supply.payout_quote_failed
Couldn't get the {coin} price right now ({error}). Try **Approve & pay** again in a minute.

## supply.payout_check_warn
⚠️ The bot couldn't look up this wallet on the {coin} network ({error}). Check the address with the supplier before sending. If you send anyway and the bot doesn't spot it, press **Mark paid**.

## supply.payout_paid_dm_tx
💸 Your payout #{id} for {amount} was sent: **{coinAmount}**. [View the transaction]({link})

## supply.payout_reject_button
Reject

## supply.payout_paid_dm
💸 Your payout #{id} for **{amount}** was sent to your wallet.

## supply.payout_rejected_dm
↩️ Your payout #{id} for **{amount}** was rejected and the money went back to your balance. Ask staff here if you want to know why.

## supply.sold_dm
💰 One of your **{product}** codes just sold for **{price}** (order #{order}). Your **{share}** is held for {hold} hours, then it moves to your balance.

## supply.sold_now
💰 One of your **{product}** codes just sold for **{price}** (order #{order}). Your **{share}** is in your balance now.

## supply.sold_many
💰 **{count}** of your **{product}** codes just sold for **{price}** in total (order #{order}). Your **{share}** is held for {hold} hours, then it moves to your balance.

## supply.sold_many_now
💰 **{count}** of your **{product}** codes just sold for **{price}** in total (order #{order}). Your **{share}** is in your balance now.

## supply.payout_approved_note
✅ Staff approved your payout #{id} for **{amount}**. **{coinAmount}** is being sent to your {coin} wallet. You'll get the transaction link here once it lands.

## supply.report_opened
🚩 A buyer reported one of your **{product}** codes from order #{order} ({reason}). Staff are checking it. Your money from that order is frozen until they decide.

## supply.report_dismissed
✅ The report on order #{order} wasn't valid. Your money from that order is unfrozen.

## supply.report_bad
🚫 Staff found your **{product}** code on order #{order} was bad, so the buyer was {fix}. {back}

## supply.report_fix_replaced
sent a replacement

## supply.report_fix_refunded
refunded

## supply.report_taken_back
Your share for it ({amount}) was taken back from your {from}.

## supply.code_failed_check
🚫 One of your **{product}** codes failed the check when a buyer ordered it ({why}), so it was taken off sale and the buyer got another code. Make sure your other codes are unused.

## supply.frozen_note
🧊 Staff froze your supplier money. Nothing moves to your balance and you can't cash out until they unfreeze it.{reason}

## supply.unfrozen_note
✅ Staff unfroze your supplier money. Held money releases as normal again.{reason}

## supply.trusted_note
⭐ You're now a **trusted supplier**. Your listings skip staff review and your money is held {hold}h after a sale.

## supply.untrusted_note
↩️ You're back on new supplier rules. Your listings need a staff check and your money is held {hold}h after a sale.

## supply.removed_dm
🚫 You're no longer a supplier on Capeify. Your listings were taken off sale.{balance}

## supply.removed_dm_balance
 Your balance of {amount} is still yours, ask staff to pay it out.

## supply.pulled_log
📤 {mention} pulled **{count}x {product}** from sale{codes}. {left} left on sale.

## supply.pulled_some
📤 Pulled **{count}** {product} codes from sale: {codes}

## supply.pulled_none
Nothing was pulled. Every code in the box is still on sale.

## supply.pull_typos
✏️ {count} line(s) looked like one of your codes with a typo, so that code was kept as it was: {codes}. Your codes are never changed from this box.

## supply.pull_only_reserved
Your **{count}** code(s) are in a buyer's open order right now, so they can't be pulled yet. If the buyer doesn't pay in time (30 minutes) they come back on your shelf and you can pull them then.

## supply.pull_reserved
⏳ {count} more of your codes for this cape are in a buyer's open order right now, so they couldn't be pulled. If the order doesn't go through, they come back to you here.

## supply.pull_stray
❔ {count} line(s) didn't match any of your codes and were ignored. Use **Add codes** to list new ones.

# Supplier application ticket (opens when someone applies)

## apply.opened
Your application is in. Head to {channel}, staff will reply there.

## apply.staff_log
📦 New supplier application from {mention}: {channel}

## apply.ticket_title
### 📦 Supplier application

## apply.ticket_details
{mention} wants to sell cape codes with us.

**Capes** {capes}
**How many** {amount}
**Note** {note}
**Strikes in the last 30 days** {strikes}
**Applied** {applied}

## apply.ticket_welcome
Hey {mention}, thanks for applying. Only you and staff can see this channel. Someone from the team will look over your application and reply right here, so keep an eye on it.

## apply.accept_button
Accept

## apply.decline_button
Decline

## apply.accepted
✅ **Accepted** by {staff} · {time}

## apply.declined
❌ **Declined** by {staff} · {time}
**Reason:** {reason}

## apply.already_decided
This application has already been handled.

## apply.decline_modal_title
Decline application

## apply.decline_reason_label
Reason (the applicant sees this)

## apply.accepted_ping
🎉 {mention} you've been **accepted as a supplier**! Read the rules above and press the button to agree, then your supplier desk opens right here.

## apply.accepted_dm
🎉 You've been accepted as a Capeify supplier! Head to {channel}, read the rules and press the button to agree. Your supplier desk opens there.

## apply.declined_dm
Your supplier application wasn't accepted this time.
**Reason:** {reason}
You're welcome to apply again later.

## apply.closing
{mention}, your application wasn't accepted this time.
**Reason:** {reason}
This channel closes in a minute. Staff keep a copy.

## apply.rules_title
### 📜 Supplier rules
Read these before you start. Your desk opens once you agree.

## apply.rules
`1` Only list codes that are unused and that you own. Every code is checked when you add it and checked again before a buyer gets it.
`2` List each code as the cape it really is. A wrong cape means a strike, and your share for that code is taken back.
`3` You set your price. We keep **{cut}%** of each sale and the rest is yours.
`4` The cheapest code on the shelf sells first. Same price? The one listed earlier goes first.
`5` Your money from a sale is held for **{hold} hours** ({newhold} hours while you're new) so buyers can report a bad code. After that it moves to your balance.
`6` **The minimum payout is {minpayout}.** You can't cash out less than that. Anything under {minpayout} stays in your balance until it gets there, so please don't open a ticket to cash out a smaller amount.
`7` Payouts are sent in crypto to the wallet you save on your desk. Double check the address, we can't get back a payment sent to a wrong one.
`8` New suppliers can have **{maxlive}** codes live at once and their listings are checked by staff. That stops after {trusted} clean sales.
`9` **{strikes} strikes** and you're out. Your codes come off sale and your money is frozen while staff review it.
`10` Don't sell a code here and somewhere else at the same time. Take it back off your desk first.

## apply.rules_button
I agree to the rules

## apply.rules_read
✅ {mention} agreed to these rules · {time}

## apply.agreed_log
📜 {mention} agreed to the supplier rules · {time}

## apply.agree_first
You need to agree to the supplier rules first. Run `/supply panel` and press **I agree to the rules**.

## apply.agree_first_here
The supplier rules are waiting for you in {channel}. Press **I agree to the rules** and your desk opens.

## apply.desk_intro
You're all set, {mention}. This is your supplier desk. Everything you need is on the buttons below, and it updates on its own as you sell.
-# Lost it? Run `/supply panel` to post a fresh one.

# Supplier desk (the panel in each supplier's private channel)

## desk.opened
Your supplier desk is in {channel}.

## desk.title
### 📦 Supplier desk
{mention}

## desk.money
## {ready} ready to cash out
-# {held} still on hold from recent sales
**Sold** {sold} codes · {gross} in sales · {earned} yours after our {cut}% fee
-# Our fee on suppliers is {cut}% of each sale. The rest is yours.

## desk.live
**On the shelf** {listed} codes · **Waiting for a staff check** {review}

## desk.live_reserved
**In a buyer's open order** {count}: they come back on the shelf if the order isn't paid in time

## desk.listings_title
**Your listings**

## desk.listings_empty
Nothing listed yet. Press **Add codes** to get started.

## desk.wallets_title
**Payout wallets**

## desk.wallets_empty
No wallet saved. Press **Wallets** to add one, you need it to cash out.

## desk.footer
-# Minimum payout {minpayout} · Updated {updated}

## desk.btn_add
Add codes

## desk.btn_price
Set price

## desk.btn_pull
Pull codes

## desk.btn_wallets
Wallets

## desk.btn_cashout
Cash out

## desk.btn_sales
Sales

## desk.btn_market
Market

## desk.btn_guide
Pricing guide

## desk.btn_pings_on
Undercut alerts: on

## desk.btn_pings_off
Undercut alerts: off

## desk.not_yours
That button isn't for you.

## desk.cape_label
Which cape?

## desk.price_modal_title
Set a new price

## desk.price_label
New price per code (USD)

## desk.pull_modal_title
Pull codes off sale

## desk.pull_pick_cape
Which cape do you want to pull codes from?

## desk.pull_codes_label
Your {product} codes on sale

## desk.pull_codes_help
Delete the line of each code you want off sale. Leave the rest. Clear the box to pull all.

## desk.pull_codes_help_some
Your oldest {shown} of {total} codes. Delete a line to pull that code. Clearing it pulls these {shown}.

## desk.pull_expired
That list is out of date. Press **Pull codes** again.

## desk.wallet_modal_title
Payout wallet

## desk.wallet_coin_label
Coin

## desk.wallet_address_label
Address (leave empty to remove it)

## desk.wallet_saved
Saved your {coin} wallet.

## desk.wallet_removed
Removed your {coin} wallet.

## desk.no_wallets
Save a payout wallet first with the **Wallets** button.

## desk.cashout_modal_title
Cash out your balance

## desk.cashout_coin_label
Pay me in

## desk.sales_title
### Your last sales

## desk.sales_empty
No sales yet. Once a code sells it shows up here.

## desk.sales_empty_staff
{mention} hasn't sold anything yet.

## desk.sales_title_staff
### {mention}'s sales
**{n}** sold · {gross} in sales · {earned} theirs after our {cut}% fee · {ready} ready to cash out · {held} on hold

## desk.sales_more
-# {n} older sales didn't fit in this message.

## desk.sale_line
{product} · **{price}** · you get {share} · order #{order} · {when} · {state}

## desk.sale_held
unlocks {unlocks}

## desk.sale_frozen
frozen by staff

## desk.sale_ready
in your balance

## desk.sale_reversed
taken back (bad code)

## desk.market_title
### Market right now

## desk.market_line
{product} · {listed} on the shelf · cheapest listed **{lowest}** ({market} on the shop) · {sold} sold this week{mine}

## desk.market_mine
 · yours: {count} from {price}

## desk.market_footer
-# The cheapest code sells next. Prices here are listed prices (what you set); buyers pay that plus our service fee. Price under the cheapest listed one to sell first.

## desk.guide
### How pricing works
You pick the price per code. When a buyer orders, the shop hands out the **cheapest** codes first. If two suppliers ask the same price, the code listed earlier goes first.

We keep **{cut}%** of the price and you get the rest. Your share is held for {hold} hours ({newhold} hours while you're new), then it lands in your balance.

**Tips**
- Check **Market** to see the cheapest price for each cape.
- Turn on **Undercut alerts** to hear when someone lists under you.
- Cash out once you have **{minpayout}** or more.

## desk.undercut
🔔 {mention}, someone just listed **{product}** at **{price}** ({market} on the shop), under your **{yours}**. Their codes sell before yours now. Use **Set price** on your desk if you want to match or beat it.

# Middleman

## banner.middleman.headline
Middleman

## banner.middleman.pill
Escrow

## banner.middleman.sub
Trading with someone? Let staff hold the money.

## banner.middleman.small
2% fee · $5 minimum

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
**Fee**
**2%** of the deal value, **$5 minimum**
-# Deals up to $250 pay $5. Above that it's 2%. Decide between you who covers it. Network fees aren't included.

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
-# Last updated 10 Dec 2026
By joining the Capeify Discord server or placing an order, you agree to these Terms. If you don't agree, please leave the server and don't use the bot.

### 1. About Capeify
Capeify is a Discord server that sells redeemable Minecraft cape codes. Orders are handled by a bot, and staff step in only when something goes wrong. Capeify is not affiliated with, endorsed by or connected to Minecraft, Mojang, Microsoft or any event organizer or promotion provider.

### 2. Definitions
- **Buyer** is anyone who buys a code through the server.
- **Supplier** is anyone who lists codes for sale through the server.
- **Code** is a redeemable Minecraft cape code.
- **Order** is a purchase of a code, opened as a ticket.
- **Delivered** means the bot has sent the code to the buyer. A delivered code that turns out to be invalid, already used before delivery, or impossible to redeem through no fault of the buyer does not count as successfully delivered.
- **House stock** is a code Capeify owns and sells itself, with no supplier involved.

### 3. Using the server
You must follow Discord's Terms of Service and Community Guidelines. You agree to:
- give accurate information, including your wallet address and the account you want to redeem on
- follow all laws that apply to you
- not use the server for fraud, scams, money laundering or anything unlawful
- not use alt accounts to avoid a ban, abuse the bot, or fake orders or listings
- not harass staff, buyers or suppliers

### 4. Buying
**Placing an order.** Orders are subject to availability. We can refuse or cancel any order. If an order is cancelled before delivery, you get a full refund of what you paid.
**Paying.** Payment is in crypto only. We accept LTC, BTC, ETH, SOL, USDT, USDC and DAI. Pay the exact invoice shown in your ticket, in the right coin and on the right network, within 30 minutes. If the timer runs out, the order closes. Crypto sent to the wrong address, in the wrong coin, on the wrong network, or after the timer ends may be lost, and that loss is yours. Prices are in US dollars and can change without notice, but never after you've opened an order.
**Delivery.** Codes are normally delivered instantly through the ticket once payment is confirmed. Every code is checked twice: when the ticket opens and again right before delivery. Make sure your ticket and order details are right before you pay.
**Which listing you get.** The bot fills each order from the cheapest listing first.

## tos.body2
### 5. Suppliers
Suppliers can list codes at $1 to $5,000 each, and there is no minimum stock, so you can list a single code. By listing a code you promise that:
- you have the right to sell it and it hasn't been redeemed, shared or sold to anyone else
- it is valid and works at the time of delivery
- it was obtained legitimately

Codes that fail either check are removed, and the listing may be removed with them. Listing a code you know is used or invalid can get you banned and your held funds withheld.

### 6. Fees and payouts
**Shop cut.** Capeify keeps 10% of every supplier sale. The supplier gets the rest. The bot delivers the code to the buyer straight away, but the supplier's money stays on hold for 24 hours (12 hours for trusted suppliers).

**Service fee.** Buyers pay a 7.5% service fee on top of the cape price, at least $0.50 per order. Prices in the shop already include it, and the order shows the price, the fee and the total before you pay.
**Payouts.** After the hold, the money is paid out to the wallet address you gave us, once your balance reaches the $10 minimum. Check that address carefully. A payout sent to a wrong address is your loss. Network fees come out of the payout.
**House stock.** If the code comes from our own stock, no supplier is paid.
**Release is final.** Once a payout is sent, it can't be reversed.

### 7. Faulty codes, disputes and refunds
**Faulty codes.** If a code we deliver is invalid, was already redeemed before delivery, is defective, or can't be redeemed through no fault of yours, we will replace it at no extra cost. If we can't give you a working replacement within a reasonable time, you get a full refund of the price you paid for that code, minus the network fee.
**How to report it.** Press **Get staff** in your ticket within 24 hours of delivery, with proof such as a screenshot of the error. When you press it, the supplier's money for that order freezes. Staff can also freeze it themselves with `/funds hold`. It won't be paid out until staff release it.
**Deciding disputes.** Staff decide from the ticket, the proof and the blockchain. Their decision is final. If a supplier delivered a bad code, the money goes back to the buyer. If the buyer's claim is false or the problem is their own doing, the money goes to the supplier.
**Customer error.** Once a working code has been delivered, we are not responsible for mistakes on your side. That includes typing the code wrong, redeeming it on the wrong account, losing access to your Minecraft or Microsoft account, or not following the redemption steps.
**Final sale.** Codes are digital, so every sale is final once a working code has been delivered. This does not take away your right to a replacement or refund for a faulty code under this section.

## tos.body3
### 8. Our guarantee
Every code we deliver will be valid and working at the time of delivery, subject to the replacement and refund terms in section 7.

### 9. After the sale
Once a working code is delivered and the 24 hour report window has passed, the code and every risk that comes with it belong to the buyer. Capeify is not responsible for anything that happens afterwards, including lost access to your account or changes in the code's value.

### 10. Records
Every message, edit and payment in a ticket is saved and kept after the ticket closes. We use it to settle disputes and stop fraud. Don't share personal details or passwords in a ticket that you aren't willing to have stored. If you shared a login for any reason, change it once the deal is done.

### 11. Intellectual property
Capeify does not own Minecraft, Mojang, Microsoft or any official cape design, name or trademark. The server's own branding, bot, graphics and written content belong to Capeify. Don't copy or reuse them without written permission.

### 12. Limits of liability
To the fullest extent the law allows, Capeify, its owners and staff are not liable for crypto price changes, network delays or outages, Discord or platform outages, or anything else outside our control. We are also not liable for indirect, incidental or consequential losses. If we are ever found responsible for a loss, the most we owe is the fee we earned on that order, or the price you paid for that code if that is less. This section doesn't limit any consumer rights you have that the law won't let us remove.

### 13. Indemnity
You agree to cover Capeify, its owners and staff against any claims, losses or costs that come from your use of the server or your breach of these Terms.

### 14. Bans and refusing service
We can refuse service, remove listings, freeze funds that are under investigation, or ban anyone who breaks these Terms or looks like they are committing fraud. Staff decisions on bans are final.

### 15. Changes
We may update these Terms at any time. The new version is posted in the server with its date and applies from then on. If you keep using Capeify after a change, you accept it.

## banner.roles.headline
Pick Your Pings

## banner.roles.pill
Notifications

## banner.roles.sub
Only get pinged for the stuff you care about.

## banner.roles.small
Updates · Sales · Giveaways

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

## banner.prices.headline
Price Changes

## banner.prices.pill
Live prices

## banner.prices.sub
Every price drop, rise and restock, as it happens.

## banner.prices.small
Lowest price per cape · Posted by the bot

## prices.title
## Price changes

## prices.body
The bot posts here every time a cape's lowest price changes, when one sells out and when it comes back. Buy in {shop}.

## prices.down
📉 {cape} dropped to **{price}** ~~{old}~~ (-{pct}%) · listed at {listed}

## prices.up
📈 {cape} went up to **{price}** (was {old}, +{pct}%) · listed at {listed}

## prices.soldout
⛔ {cape} sold out (last price {old})

## prices.restock
✅ {cape} is back in stock from **{price}** · listed at {listed}

## prices.footer
-# {time} · lowest price on the shop, fee included. "Listed at" is the supplier's price before the fee.

# Staff: supplier changes (the staff side of #price-changes, in the supplier-changes log channel)
# {desk} is a link to that supplier's desk channel, never a ping.

## changes.price
🏷️ {desk} changed **{cape}** from **{from}** to **{to}** ({count} codes)

## changes.listed
🆕 {desk} put **{count}x {cape}** on sale at **{to}**

## changes.pulled
📤 {desk} pulled **{count}x {cape}** from sale

## changes.down
📉 Lowest **{cape}** went **{old}** → **{price}** · cheapest now {now} (before: {before})

## changes.up
📈 Lowest **{cape}** went **{old}** → **{price}** · cheapest now {now} (before: {before})

## changes.holder
🔁 **{cape}** cheapest is now {now} at **{price}** (before: {before})

## changes.soldout
⛔ **{cape}** sold out (last cheapest: {before} at {old})

## changes.restock
✅ **{cape}** back in stock from **{price}** · {now}

## changes.still
-# Cheapest **{cape}** is still {now} at {price}

## changes.footer
-# {time} · listed prices, before the buyer's fee

## banner.tagperks.headline
Tag Perks

## banner.tagperks.pill
Rep the tag

## banner.tagperks.sub
Wear the server tag, get stuff.

## banner.tagperks.small
Role · Bonus entries

# Ping roles panel (/panel roles). One button per line in roles.buttons: role ID | label | emoji
## roles.title
## Pick your pings

## roles.body
Choose which notifications you want. Press a button to add the role, press it again to remove it.

## roles.list
• **Update Ping** · Get notified for upcoming giveaways and news posted by me
• **Store Sales Pings** · Get notified for global store sales
• **Giveaway Pings** · Get notified for giveaways
• **Discount Drops** · Get notified when we drop a discount code

## roles.buttons
1536243435017867314 | Update Ping | 🔔
1477731964986462279 | Store Sales Pings | 🛒
1477732025833226320 | Giveaway Pings | 🎉
1477805286726176920 | Discount Drops | 🏷️

## roles.added
Added **{role}**. Press it again to remove it.

## roles.removed
Removed **{role}**.

## roles.error
Couldn't change that role. Ask staff to check the bot's permissions.

## tagperks.title
## Tag perks

## tagperks.body
Put the Capeify server tag on your profile and you get:
**·** A special role and colour
**·** **+{bonus}** bonus entry in every giveaway, counted when the winners are drawn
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
-# Wear the Capeify server tag before the draw and you get extra entries.

## giveaway.entered_tag
You're in with **{entries} entries** (+{bonus} for wearing the Capeify tag). Keep it on until the draw. Good luck!

## giveaway.tag_note
-# 🪪 Wearing the Capeify server tag when the timer ends? You get **+{bonus}** bonus entry.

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

## common.payers_only
Only the two payout owners can approve, mark paid, reject or refund.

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
Follow the full claim steps here: https://discord.com/channels/1472349516416942295/1580722043677179925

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

# Website store (src/store). Same look as the old capeify.com. Plain text only, no Discord markdown. {placeholders} are filled in by the page.

## web.title
Capeify | Minecraft Cape Codes

## web.description
Minecraft cape codes, sourced directly from events. Pay with crypto, get your code the moment the payment confirms.

## web.summary_fee
Service fee

## web.discord_url
https://discord.gg/capeify

## web.support_email
support@capeify.com

## web.nav_checkout
Buy a cape

## web.nav_orders
My orders

## web.hero_pre
The Minecraft

## web.hero_body
Sourced directly from official Minecraft events. Limited codes, instant delivery.

## web.hero_in_stock
{stock} in stock

## web.hero_out
Out of stock

## web.hero_lowest
Lowest price

## web.buy_now
Buy Now

## web.more_capes_button
More Capes

## web.feat_1
Instant delivery

## web.feat_2
Verified codes

## web.feat_3
24/7 Discord support

## web.more_title
More

## web.more_title_blue
Capes

## web.more_body
Looking for something different? We've got you covered.

## web.sold_out
Sold out

## web.loading
Loading...

## web.trust_title
Why people trust

## web.trust_body
Real codes, fast delivery, and a team that actually responds when you need help.

## web.trust_discord
Chat with us on Discord

## web.trust_1_title
Instant Delivery

## web.trust_1_body
Your code shows up the moment your payment confirms. No waiting, no manual processing.

## web.trust_2_title
Secure Checkout

## web.trust_2_body
Pay with crypto straight to our wallet. No account needed, and your order page is private to you.

## web.trust_3_title
Verified Authentic

## web.trust_3_body
Every code is checked with Microsoft before you pay and again right before it's delivered.

## web.trust_4_title
Real Support

## web.trust_4_body
We're here when you need us. Reach out on Discord anytime and talk to an actual person.

## web.creators_title
Backed by creators you

## web.creators_title_blue
watch

## web.creators_body
Minecraft creators who actually use and recommend our capes to their communities.

## web.creators_subs
{subs} subscribers

## web.how_title
How it works

## web.how_1_title
Pick your quantity

## web.how_1_body
Choose how many capes you want. Stock is updated live and shared with our Discord shop.

## web.how_2_title
Pay with crypto

## web.how_2_body
Scan the QR code or copy the address. Takes about 30 seconds.

## web.how_3_title
Get your code

## web.how_3_body
Your code shows on your order page the moment the payment confirms, and lands in your inbox too.

## web.reviews_title
What people are

## web.reviews_title_blue
saying

## web.reviews_body
Real reviews from our Discord community.

## web.reviews_all
See all reviews

## web.faq_title
Questions

## web.faq_body
Anything else? Ask us on

## web.faq_q1
How do I redeem my cape?

## web.faq_a1
Go to minecraft.net/redeem and enter your 25-character code, then equip the cape on your profile. You'll also need to open Bedrock Edition and equip it there, then log out and back in on minecraft.net. After that, go to your skin settings and select the cape.

## web.faq_q2
Where do the codes come from?

## web.faq_a2
Every code comes from official Minecraft events. Nothing is recycled or reused, and each one is checked with Microsoft before you pay and again before it's delivered.

## web.faq_q3
What can I pay with?

## web.faq_a3
Crypto: Bitcoin, Litecoin, Ethereum, Solana, USDT, USDC and DAI. You pay straight to our wallet.

## web.faq_q4
How long does delivery take?

## web.faq_a4
As soon as your payment confirms on the network. Litecoin and Solana take a minute or two, Bitcoin can take longer. Once we see your payment the timer stops, so you never lose your order.

## web.faq_q5
Is this the same stock as the Discord shop?

## web.faq_a5
Yes. The website and our Discord shop share one stock list, so a code can only ever be sold once and the prices always match.

## web.faq_q6
Something went wrong with my order?

## web.faq_a6
Message us on Discord or email support@capeify.com with your order number. We'll sort it out.

## web.cta_title
Your cape is waiting

## web.cta_body
We restock when we can, but availability depends on events. If it's in stock, don't sleep on it.

## web.cta_button
Get the Cape

## web.footer_tag
Minecraft cape codes, sourced directly from events.

## web.footer_copy
© 2026 Capeify. Not affiliated with Mojang Studios or Microsoft.

## web.footer_crypto
Crypto accepted

## web.back
Back

## web.checkout_title
Checkout

## web.checkout_sub
Your code shows on your private order page the moment your payment confirms.

## web.checkout_sub_email
Your code is emailed and shown on your order page the moment your payment confirms.

## web.cape_label
Cape

## web.qty_label
Quantity

## web.email_label
Delivery Email

## web.email_placeholder
your-email@example.com

## web.email_confirm_label
Confirm email

## web.email_confirm_placeholder
Type the same email again

## web.email_note
Your redemption code(s) are sent to this address, so type it twice to make sure there's no typo.

## web.email_mismatch
The two emails don't match.

## web.email_bad
That email doesn't look right.

## web.coin_label
Pay with

## web.terms
I understand that cape codes are non-refundable once delivered.

## web.terms_needed
Tick the box above to continue.

## web.summary_title
Order Summary

## web.summary_item
25-character redemption code

## web.summary_each
each

## web.summary_subtotal
Subtotal

## web.summary_delivery
Delivery

## web.summary_instant
Instant

## web.summary_total
Total

## web.pay_button
Continue to payment

## web.pay_button_sold_out
Sold out

## web.each_note
Cheapest codes are sold first, so a bigger order can cost a little more per code.

## web.secure_1
256-bit SSL encrypted

## web.secure_2
Codes checked twice before delivery

## web.secure_3
Paid straight to our wallet, no middleman

## web.help
Need help?

## web.help_discord
Join our Discord

## web.help_email
or email

## web.price_changed
The price just changed to {total}. Check it and press the button again.

## web.out_of_stock
Someone just bought the last ones. The stock has been updated.

## web.too_many_open
You already have unpaid orders open. Pay or cancel one of them first.

## web.slow_down
Too many tries. Wait a minute and try again.

## web.busy
The shop is very busy right now. Try again in a minute.

## web.error
Something went wrong. Try again, or ask in our Discord.

## web.order_title
Order #{ref}

## web.order_private
This page is private. Anyone with the link can see your codes, so don't share it.

## web.order_save
Save this link

## web.order_copy_link
Copy link

## web.order_emailed
Codes also go to {email}

## web.step_1
Pay

## web.step_2
Confirming

## web.step_3
Delivered

## web.state_preparing
Getting your order ready

## web.state_preparing_body
We're checking your codes with Microsoft before you pay. This usually takes a few seconds.

## web.state_waiting
Waiting for payment

## web.state_waiting_body
Send exactly {amount} {coin}. Your codes are held for you until the timer runs out.

## web.state_confirming
Payment seen

## web.state_confirming_body
We've spotted your payment. The timer is stopped, your codes stay held, and they'll show here once it confirms.

## web.state_partial
Part paid

## web.state_partial_body
We've only received part of the amount. Send the rest to the same address, or message us on Discord with your order number.

## web.state_held
Waiting on staff

## web.state_held_body
Your payment is in, but a code needs a quick staff check before it goes out. Message us on Discord with your order number if you want an update.

## web.state_delivered
Your codes

## web.state_delivered_body
Redeem them at minecraft.net/redeem. Each one only works once.

## web.state_expired
Order expired

## web.state_expired_body
The timer ran out before a payment was seen, so the codes went back on sale. If you already sent money, message us on Discord with your order number.

## web.state_cancelled
Order cancelled

## web.state_cancelled_body
This order was cancelled and nothing was charged.

## web.state_out_of_stock_body
A code failed our check and there was no other stock to swap in, so the order was cancelled. Nothing was charged.

## web.state_setup_failed_body
We couldn't set up the payment for this order, so it was cancelled. Nothing was charged. Try again in a minute.

## web.state_missing
Order not found

## web.state_missing_body
This link doesn't match any order. Check you copied the whole link.

## web.amount_label
Amount

## web.address_label
Address

## web.network_label
Network

## web.copy
Copy

## web.copied
Copied

## web.time_left
Time left

## web.timer_stopped
Timer stopped, payment seen

## web.cancel_order
Cancel order

## web.cancel_confirm
Press again to cancel

## web.code_replaced
Replaced by staff

## web.back_to_shop
Back to shop

## web.orders_title
Your orders on this device

# Codes email (sent through Resend when RESEND_API_KEY is set). {codes} is one code per line.

## web.email_subject
Your Capeify order #{ref}

## web.email_body
Thanks for your order!

Order #{ref}: {qty} x {product}

Your codes:
{codes}

Redeem them at minecraft.net/redeem, then pick the cape in your skin settings. Each code only works once.

Your order page: {link}

Need help? Message us on Discord ({discord}) or reply to support@capeify.com with your order number.

## web.order_summary_qty
Quantity: {qty}
