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
-# Staff only talk to you inside tickets.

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
Pick a cape below, then a coin. Your order opens in a private ticket.

## shop.howitworks
`1` Pick a cape.
`2` Pick a coin and how many.
`3` Pay the amount shown in your ticket.
`4` Your code arrives by itself.

## shop.stock_header
**In stock right now**
-# Prices include our {fee}% service fee.

## shop.stock_line
{emoji} **{name}** from **{price}** · {stock} left

## shop.stock_empty
Nothing in stock right now. Check back soon or ping staff.

## shop.paused
**The shop is paused.** New orders are off for now. Orders you already paid for keep their codes and arrive when it opens again.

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
Cheapest code right now is **{price}**. The cheapest code always sells first.
Pick a coin and how many.
-# Prices include our {fee}% service fee (at least {feemin} per order). You see the total before you open the order.

## shop.summary
---
**Your order**
{qty}x {name} · {sub}
Service fee ({pct}%, at least {feemin}) · {fee}
### Total {total}
-# Paid in {coin}. Hit **Open order** to get your payment address.

## shop.summary_card
---
**Your order**
{qty}x {name} · {sub}
Service fee ({pct}%, at least {feemin}) · {fee}
### Total {total}
-# Paid by card, Apple Pay or Google Pay. Hit **Open order** to get your payment link. Sales tax for your country may be added at checkout.

## shop.card_limits
Card orders have to be between **{min}** and **{max}** in total. Change how many you want, or pick a coin.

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
Setting up your payment. This takes a few seconds.

## shop.order_held
Order #{id} can't be cancelled here because a payment for it came in. Staff have been told. Open a ticket if you need help.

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

## order.pay_body_card
**Pay {amount}** by card, Apple Pay or Google Pay
Press **Pay by card** below. You pay on Whop's secure page, and we never see your card details. Whop may add sales tax for your country and show the price in your own currency.

## order.pay_card_button
Pay by card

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
-# Send the **exact** amount in one transaction. That's how we match it to your order. Exchanges often take their fee out of the amount, so check what arrives. Wrong amount? Press **Get staff**. This order expires {expires}. The timer stops once we see your payment.

## order.pay_note_card
-# This order expires {expires}. The timer stops once we see your payment. Your bank may ask you to approve it.

## order.manual_note
-# Staff will confirm your payment by hand. Post your transaction ID here once you've sent it.

## order.status_waiting
Waiting for payment

## order.status_confirming
Payment seen, waiting for confirmation (0/{n})

## order.payment_slow_msg
{user} your **{coin}** payment for order #{id} hasn't been confirmed by the network yet. Your order is safe and stays open. Your code is sent as soon as it confirms.

## order.payment_seen_staff
Payment seen for order #{id} ({coin}), waiting for confirmation (0/{n}).{link} {buyer}

## order.payment_slow_staff
Order #{id}'s {coin} payment is still unconfirmed after {minutes} minutes. {why}{link} The order stays open and delivers by itself once it confirms. {buyer}

## order.payment_slow_fee
The buyer paid a low network fee ({rate} sat/vB, the usual is {usual}), so miners are slow to pick it up.

## order.payment_slow_network
The fee looks normal, so the network is just slow to make the next block.

## order.payment_slow_unknown
The bot couldn't read why.

## order.timer_stopped
-# We've seen your payment, so the timer is stopped. This ticket stays open until you get your codes.

## order.cancel_after_payment
A payment for this order is already on the way, so it can't be cancelled here. Press **Get staff** if something's wrong.

## order.payment_seen_msg
{user} we've seen your **{coin}** payment for order #{id}. Your code is sent once the network confirms it. You don't need to do anything.

## order.status_paused
Payment received. The shop is paused, so your codes arrive when it opens again.

## order.shop_paused
{user} Your payment is in and your codes are held for you. The shop is paused right now, so they arrive as soon as it opens again. You don't need to do anything.

## order.payment_partial_msg
{user} part of your **{coin}** payment for order #{id} arrived, but it's less than the amount shown. Send the rest to the same address, or press **Get staff**.

## order.payment_partial_msg_card
{user} we got a card payment for order #{id}, but the amount doesn't match. Please don't pay again. Staff will sort it out here.

## order.card_late
{user} your card payment for order #{id} came in after the order ended. Staff have been told and will refund it or send your code. Please don't pay again.

## order.card_back
{user} your card payment for order #{id} was refunded or taken back before your code went out, so this order is closed. You can open a new one any time.

## order.status_partial
Only part of the payment arrived. Send the rest or hit **Get staff**.

## order.status_partial_card
The payment doesn't match this order. Staff are checking it.

## order.status_paid
Paid. Sending your code now.

## order.status_expired
This order expired and the codes went back on the shelf. Open a new one when you're ready.

## order.status_check_hold
Payment received. Staff are checking your code before it's sent.

## order.check_hold_staff
{staff} Order #{id} is paid but on hold: {reason}. Check the code by hand, then hit the button to send it.

## order.force_short
Order #{id} is still missing a code and there's no stock to fill it at the price they paid. Add stock, or refund the buyer for the missing code by hand.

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

## order.vouch_ask
Thanks for buying from Capeify! Please leave a vouch with the button below.

## order.vouched_button
Vouched, thank you

## order.markpaid_button
Mark paid (staff)

## order.delivered_title
### Order delivered

## order.delivered_body
{user} order #{id} is done. Thanks for buying with Capeify. Your {qty_word} ready.

## order.delivered_dm_ok
Your codes are in your DMs. You can also press **Reveal my codes** below. Only you can see them.

## order.delivered_dm_closed
Only you can see your codes. Your DMs are closed, so press **Reveal my codes** to see them.

## order.delivered_ticket_only
Only you can see your codes. Press **Reveal my codes** to see them, any time.

## order.delivered_dm_only
We've sent your codes to your DMs. Only you can see them.

## order.service_delivered_body
{user} your **{service}** is done. Thanks for buying with Capeify.

## order.service_delivered_note
The service is finished on your account.

## order.service_delivered_footer
-# Something wrong? Hit **Report a problem**.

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
Thanks. Staff have been pinged. A screenshot of the redeem page or your capes helps them check it faster.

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

## report.refund_buyer_card
Sorry about that. Staff will refund **{amount}** to the card you paid with. It can take your bank a few days to show it.

## report.dismissed_buyer
Staff checked your report on order #{id} and couldn't confirm it. Hit **Get staff** if you think that's wrong.

## order.problem_sent
Staff have been pinged and will check this ticket shortly.

## order.problem_staff
{staff} {user} needs help with order #{id}.

## order.problem_web_staff
{staff} A website buyer needs help with order #{id} ({qty}x {product}, {state}).
> {message}
-# They were told to join the Discord and give their order number.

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

## vouch.failed
Your vouch couldn't be posted. Try again in a minute.

## vouch.website_buyer
Website buyer

## vouch.auto_header
**{brand}** · Automatic vouch

## vouch.auto_body
> Verified purchase, delivered by the bot.
-# Posted automatically because the buyer didn't leave a vouch within {hours} hours.

## vouch.card_header
**{brand}** · Vouch #{number}

## vouch.card_item
**{qty}x** {product}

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
Every vouch here comes from a finished order. The bot posts it and nobody can edit it.

# Suppliers

## banner.supplier.headline
Become A Supplier

## banner.supplier.pill
Your price

## banner.supplier.sub
List your cape codes and get paid when they sell.

## banner.supplier.small
{cut}% cut · ${min} min payout

## supplier.title
## Become a supplier

## supplier.body
Sell your cape codes through Capeify. You set the price. We handle the buyers, payments and delivery.

## supplier.howitworks
`1` Press **Apply**. A private channel opens for you and staff.
`2` Once you're accepted, agree to the supplier rules.
`3` Your supplier desk opens in that channel. Add codes, set prices and cash out from there.
`4` The cheapest code sells first. Cash out once you have **{minpayout}**.

## supplier.hold_on
Your share is held for {hold} hours ({newhold} while you're new) so buyers can report a bad code, then it moves to your balance.

## supplier.hold_off
Your share moves to your balance a few minutes after the sale. Staff approve every payout before it's sent.

## supplier.fees
**Our cut**
We keep **{cut}%** of each sale. {holdline}

**Cashing out**
You can cash out once your balance reaches **{minpayout}**.

**New suppliers**
Until you have {trusted} clean sales, staff check your listings and you can have {maxlive} codes live.

**Bad codes**
If a buyer gets the wrong cape, they get a replacement or refund, your share is taken back and you get a strike. {strikes} strikes and you're banned.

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
Your price: **{price}**
Capeify fee (paid by the buyer, {pct}%, at least {feemin} per order): **{fee}**
Buyer pays: **{market}**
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
Checking your **{count}** codes with Microsoft. This takes about **{time}**, so hold on.
-# This message updates by itself when it's done. You don't need to press anything.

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
Added **{added}** codes. {skipped}
{prices}

## supply.skipped
 Skipped {count} that were duplicates or already listed.

## supply.bad_price
Price has to be a number between {min} and {max}, like 3.99.

## supply.list_title
### Your listings

## supply.prices
Your price: **{price}** · Buyer pays: **{market}**

## supply.list_line
{product} · {count} available
{prices}

## supply.list_fee
-# Buyer pays is the total for one cape, with the {pct}% service fee (at least {feemin} per order) included. Several capes in one order can cost less each.

## supply.list_page
-# Page {page} of {pages}

## supply.list_prev
Previous

## supply.list_next
Next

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
-# {count} more are in a buyer's open order. They keep the old price unless that order falls through.

## supply.price_updated
Updated {count} of your {product} codes.

## supply.price_wait
You changed your {product} price a moment ago. You can change it again in {time}.

## supply.removed
Pulled {count} of your {product} codes from the shop.

## supply.payout_sent
Payout request for **{amount}** in {coin} sent. Staff will pay it shortly.
{breakdown}

## supply.cashout_title
### Cash out {amount}

## supply.cashout_breakdown
{n} {sales}, {sold} sold. Capeify keeps {kept} ({pct}%). You receive **{receive}**.

## supply.cashout_breakdown_staff
{n} {sales}, {sold} sold. Capeify keeps {kept} ({pct}%). They receive **{receive}**.

## supply.cashout_once
-# The {pct}% came off each sale when it sold, so your balance already has it removed. Nothing more is taken here.

## supply.cashout_held
-# {held} is still on hold. It is not part of this payout.

## supply.cashout_other
-# {other} of this is from a balance change that isn't tied to a sale.

## supply.cashout_to
Paid in **{coin}** to `{address}`

## supply.cashout_go
Confirm cash out

## supply.cashout_sales
View sales

## supply.cashout_cancel
Cancel

## supply.cashout_cancelled
Nothing was cashed out.

## supply.cashout_expired
That cash out timed out. Press **Cash out** again.

## supply.payout_sales_title
### Sales in this payout
-# Page {page} of {pages} · {n} {sales}

## supply.payout_sales_none
No sales are tied to this payout.

## supply.payout_sale_line
{date} · {cape} · sold {price} · Capeify kept {kept} · supplier's share {share}{part}

## supply.payout_sale_part
 ({part} of it in this payout)

## supply.payout_sales_prev
Newer

## supply.payout_sales_next
Older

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
Got it. **{added}** codes are waiting for a quick staff check, then they go on sale. You'll get a DM. {skipped}
{prices}
-# New suppliers' listings are checked{holdnote}. That stops once you're trusted.

## supply.review_ok_dm
Staff approved your listing: **{count}x {product}** is on sale now.
{prices}

## supply.review_no_dm
Staff didn't approve your listing of **{count}x {product}**, so those codes aren't on sale. Ask staff here if you want to know why.
{prices}

## supply.strike_dm
You got a strike ({strikes}/{max}): {why}. The buyer was made whole and your share for that code was taken back. Your other listings are off sale until staff check them again. At {max} strikes you're banned as a supplier.

## supply.banned_dm
You've been banned as a supplier. Your listings were pulled and your balance is frozen while staff review it.

## supply.payout_paused
Payouts are on hold right now. Your balance is safe. Open a ticket in #support if you have questions.

## supply.payout_reported
A buyer reported one of your codes and staff are still checking it. You can cash out once they decide. Your balance is safe.

## supply.payout_stop_report
Don't send this yet. A buyer's report on {mention} is still open. Settle the report first, or press Reject to put the money back in their balance.

## supply.payout_stop_owes
Don't send this yet. {mention} owes {owes} for bad codes. Press Reject: the money goes back to their balance and covers it, and they can ask again for what's left.

## supply.payout_warn
Payout #{id} ({amount}): {why}

## supply.payout_not_posted
Your payout request couldn't reach staff right now, so nothing was taken from your balance. Try again in a few minutes, or open a ticket.

## supply.payout_requote_sent
A payment for this payout is already on its way, so it can't be quoted again. [View the transaction]({link})

## supply.payout_chain_down
Couldn't read the {coin} chain just now ({error}), so this wasn't done: the bot can't tell yet whether the payment already went out. Try again in a minute. If you already sent it, use **Mark paid**.

## supply.payout_reject_sent
A payment for this payout is already on its way, so it can't be rejected. If it's wrong, sort it out with the supplier first. [View the transaction]({link})

## supply.payout_low
The minimum payout is **{min}**. You have **{available}** ready. Your balance keeps growing with each sale.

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
**Payment seen**, waiting for the network to confirm it. This card updates by itself. [View the transaction]({link})

## supply.payout_done
Paid payout #{id}, {amount} ({coinAmount}) to {mention}. [View the transaction]({link})

## supply.payout_quote_failed
Couldn't get the {coin} price right now ({error}). Try **Approve & pay** again in a minute.

## supply.payout_check_warn
The bot couldn't look up this wallet on the {coin} network ({error}). Check the address with the supplier before sending. If you send anyway and the bot doesn't spot it, press **Mark paid**.

## supply.payout_paid_dm_tx
Your payout #{id} for {amount} was sent: **{coinAmount}**. [View the transaction]({link})

## supply.payout_reject_button
Reject

## supply.payout_paid_dm
Your payout #{id} for **{amount}** was sent to your wallet.

## supply.payout_rejected_dm
Your payout #{id} for **{amount}** was rejected and the money went back to your balance. Ask staff here if you want to know why.

## supply.sold_dm
One of your **{product}** codes just sold for **{price}** (order #{order}). Your **{share}** is held for {hold} hours, then it moves to your balance.

## supply.sold_now
One of your **{product}** codes just sold for **{price}** (order #{order}). Your **{share}** is in your balance now.

## supply.sold_many
**{count}** of your **{product}** codes just sold for **{price}** in total (order #{order}). Your **{share}** is held for {hold} hours, then it moves to your balance.

## supply.sold_many_now
**{count}** of your **{product}** codes just sold for **{price}** in total (order #{order}). Your **{share}** is in your balance now.

## supply.sold_dm_card
One of your **{product}** codes just sold for **{price}** (order #{order}). The buyer paid by card, so your **{share}** is held for {days} days in case their bank takes the payment back. Then it moves to your balance.

## supply.sold_many_card
**{count}** of your **{product}** codes just sold for **{price}** in total (order #{order}). The buyer paid by card, so your **{share}** is held for {days} days in case their bank takes the payment back. Then it moves to your balance.

## supply.payout_approved_note
Staff approved your payout #{id} for **{amount}**. **{coinAmount}** is being sent to your {coin} wallet. You'll get the transaction link here once it lands.

## supply.report_opened
A buyer reported one of your **{product}** codes from order #{order} ({reason}). Staff are checking it. You can't cash out until they decide.

## supply.report_dismissed
The report on order #{order} wasn't valid, so nothing was taken from you.

## supply.report_bad
Staff found your **{product}** code on order #{order} was bad, so the buyer was {fix}. {back}

## supply.report_fix_replaced
sent a replacement

## supply.report_fix_refunded
refunded

## supply.report_taken_back
Your share for it ({amount}) was taken back from your {from}.

## supply.code_failed_check
One of your **{product}** codes failed the check when a buyer ordered it ({why}), so it was taken off sale and the buyer got another code. Make sure your other codes are unused.

## supply.frozen_note
Staff froze your supplier money. Nothing moves to your balance and you can't cash out until they unfreeze it.{reason}

## supply.unfrozen_note
Staff unfroze your supplier money. Held money releases as normal again.{reason}

## supply.trusted_note
You're now a **trusted supplier**. Your listings skip staff review. The bot still checks every code.{holdnote}

## supply.untrusted_note
You're back on new supplier rules. Your listings need a staff check.{holdnote}

## supply.hold_note
Your money is held {hold}h after a sale.

## supply.card_rule
 Sales paid by card are held for **{days} days** first, because the buyer's bank can still take the payment back. If that happens, you don't get that share.

## supply.removed_dm
You're no longer a supplier on Capeify. Your listings were taken off sale.{balance}

## supply.removed_dm_balance
 Your balance of {amount} is still yours, ask staff to pay it out.

## supply.pulled_log
{mention} pulled **{count}x {product}** from sale{codes}. {left} left on sale.

## supply.pulled_some
Pulled **{count}** {product} codes from sale: {codes}

## supply.pulled_none
Nothing was pulled. Every code in the box is still on sale.

## supply.pull_typos
{count} line(s) looked like one of your codes with a typo, so that code was kept as it was: {codes}. Your codes are never changed from this box.

## supply.shop_paused
The shop is paused, so listings, wallets and cash outs are locked for now. Your codes and balance are safe, and everything works again when it opens.

## supply.pull_only_reserved
These **{count}** code(s) are in a buyer's open order right now, so you can't pull them yet. If the buyer doesn't pay in time, they come back and you can pull them.

## supply.pull_reserved
{count} more of your codes for this cape are in a buyer's open order right now, so they couldn't be pulled. If the order doesn't go through, they come back to you here.

## supply.pull_stray
{count} line(s) didn't match any of your codes and were ignored. Use **Add codes** to list new ones.

# Supplier application ticket (opens when someone applies)

## apply.opened
Your application is in. Head to {channel}, staff will reply there.

## apply.staff_log
New supplier application from {mention}: {channel}

## apply.ticket_title
### Supplier application

## apply.ticket_details
{mention} wants to sell cape codes with us.

**Capes** {capes}
**How many** {amount}
**Note** {note}
**Strikes in the last 30 days** {strikes}
**Applied** {applied}

## apply.ticket_welcome
Hey {mention}, thanks for applying. Only you and staff can see this channel. Staff will reply here.

## apply.accept_button
Accept

## apply.decline_button
Decline

## apply.accepted
**Accepted** by {staff}, {time}

## apply.declined
**Declined** by {staff}, {time}
**Reason:** {reason}

## apply.already_decided
This application has already been handled.

## apply.decline_modal_title
Decline application

## apply.decline_reason_label
Reason (the applicant sees this)

## apply.accepted_ping
{mention} you're accepted as a supplier. Read the rules above and press the button to agree. Your supplier desk then opens here.

## apply.accepted_dm
You've been accepted as a Capeify supplier. Go to {channel}, read the rules and press the button to agree. Your supplier desk opens there.

## apply.declined_dm
Your supplier application wasn't accepted this time.
**Reason:** {reason}
You're welcome to apply again later.

## apply.closing
{mention}, your application wasn't accepted this time.
**Reason:** {reason}
This channel closes in a minute. Staff keep a copy.

## apply.rules_title
### Supplier rules
Read these before you start. Your desk opens once you agree.

## apply.rules
`1` Only list unused codes that you own. Every code is checked when you add it and again before a buyer gets it.
`2` List each code as the cape it really is. A wrong cape is a strike, and your share for it is taken back.
`3` You set the price. We keep **{cut}%** of each sale. It comes off when the code sells, so your balance already has it removed. Nothing more is taken when you withdraw.
`4` The cheapest code sells first. At the same price, the older listing sells first.
`5` {holdline}
`6` **The minimum payout is {minpayout}.** Please don't open a ticket to cash out less.
`7` Payouts go in crypto to the wallet saved on your desk. Check the address. A payment sent to a wrong address can't be recovered.
`8` New suppliers can have **{maxlive}** codes live at once, and staff check their listings. This stops after {trusted} clean sales.
`9` **{strikes} strikes** and you're out. Your codes come off sale and your money is frozen while staff review it.
`10` Don't sell a code here and somewhere else at the same time. Pull it from your desk first.

## apply.rules_button
I agree to the rules

## apply.rules_read
{mention} agreed to these rules, {time}

## apply.agreed_log
{mention} agreed to the supplier rules, {time}

## apply.agree_first
You need to agree to the supplier rules first. Run `/supply panel` and press **I agree to the rules**.

## apply.agree_first_here
The supplier rules are waiting for you in {channel}. Press **I agree to the rules** and your desk opens.

## apply.desk_intro
You're all set, {mention}. This is your supplier desk. Use the buttons below. It updates by itself as you sell.
-# Lost it? Run `/supply panel` to post a new one.

# Supplier desk (the panel in each supplier's private channel)

## desk.opened
Your supplier desk is in {channel}.

## desk.title
### Supplier desk
{mention}

## desk.money
## {ready} ready to cash out
-# {held} still on hold from recent sales
**Sold** {sold} codes · {gross} in sales · {earned} yours after our {cut}% fee

## desk.live
**On the shelf** {listed} codes · **Waiting for a staff check** {review}

## desk.live_reserved
**In a buyer's open order** {count}, back on the shelf if not paid in time

## desk.listings_title
**Your listings**

## desk.listings_empty
Nothing listed yet. Press **Add codes** to get started.

## desk.wallets_title
**Payout wallets**

## desk.wallets_empty
No wallet saved. Press **Wallets** to add one, you need it to cash out.

## desk.footer
-# Minimum payout {minpayout}, updated {updated}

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

## desk.btn_close
Close ticket (staff)

## desk.close_confirm
### Close {mention}'s supplier ticket?
On sale **{listed}** · waiting for a staff check **{review}** · in open orders **{reserved}**
Ready to cash out **{ready}** · on hold **{held}** · open payouts **{payouts}** ({payout_total})

Closing saves a transcript and deletes this channel. Nothing else changes. Their codes stay on sale, their money stays in their balance and open payouts still work. The bot DMs them from now on, and `/supply panel` opens a new desk.

## desk.close_yes
Close ticket

## desk.close_no
Keep it open

## desk.close_cancelled
Not closed.

## desk.close_pending
This application hasn't been decided yet. Accept or decline it first.

## desk.close_wrong_channel
Press this in the supplier's own ticket channel.

## desk.close_done
Closing this ticket in 10 seconds.

## desk.closed_dm
Staff closed your supplier ticket. Your codes and balance are unchanged. Run `/supply panel` to open your desk again.

## desk.closed_log
{staff} closed {mention}'s supplier ticket.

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
{count} of yours · {prices}

## desk.market_mine_many
{count} of yours, cheapest one · {prices}

## desk.market_footer
-# The cheapest code sells next. These are listed prices. Buyers pay this plus our fee. List under the cheapest to sell first.

## desk.guide
### How pricing works
You set the price per code. The cheapest codes sell first. At the same price, the older listing sells first.

We keep **{cut}%** and you get the rest. {holdline}

**Tips**
- **Market** shows the cheapest price for each cape.
- **Undercut alerts** tell you when someone lists under you.
- Cash out once you have **{minpayout}**.

## desk.undercut
{mention}, someone listed **{product}** at **{price}** ({market} on the shop), under your cheapest code:
{prices}
Their codes now sell first. Use **Set price** on your desk to match or beat it.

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
Trading with another member? Open a deal and staff hold the payment until you both say it's done.

## middleman.steps
`1` Pick the coin you're trading in.
`2` Tag the other person and say what's traded and for how much.
`3` Staff join the ticket and post where to send the money.
`4` Staff release the payment once the goods change hands.

## middleman.fee
**Fee**
**2%** of the deal, **$5 minimum**
-# Deals up to $250 pay $5. You decide who pays it. Network fees are extra.

## middleman.problem
-# Stuck? Press **Get staff** in the ticket.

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
**Value** {amount} in {coin}, fee {fee}

Wait for staff before sending anything.

## middleman.opened
Your deal ticket is open: {channel}

# Cape services: work done on the buyer's account, no codes involved (/panel golemhero, /panel showdown).
# After editing this text, run /reload and the posted messages update by themselves.

## banner.golemhero.headline
Snow Golem + Hero

## banner.golemhero.pill
Account service

## banner.golemhero.sub
Both capes, added to your account.

## banner.golemhero.small
No code to redeem

## golemhero.name
Snow Golem + Hero Cape

## golemhero.title
### Snow Golem + Hero Cape
Get both capes in one go for **$10**.

## golemhero.body
- Both capes are added to your account
- Takes up to 5 minutes once we start
- We log in with a one-time code. No email or password needed
- Sold as a pair only. If you already have one, it's still $10 and you'll get the one you're missing
- Available until **December 31**

## golemhero.how
To buy, open a ticket. Only share your code inside your ticket, never in a public channel or DMs.

## banner.showdown.headline
Snowball Showdown

## banner.showdown.pill
Account service

## banner.showdown.sub
We complete the challenges on your account.

## banner.showdown.small
No code to redeem

## showdown.name
Snowball Showdown Cape Service

## showdown.title
### Snowball Showdown Cape Service
**All 4 capes are guaranteed from now on.** We'll log in to your account and complete all 56 challenges. **$20 total.**

<:pounce:1587103408245055588>  Pounce
<:winter_wings:1587103410006663238>  Winter Wings
<:cold_shoulder:1587103411285922055>  Cold Shoulder
<:avalanche:1587103412976230451>  Avalanche, the rare winner's cape

## showdown.body
- Missed some days? Challenges from earlier days stay open, so we'll go back and do those too. It's still $20
- Starting late is fine too. The last challenges open on January 1, and we'll finish all 56 before the event ends
- The time depends on the day, because some challenges take longer than others. We'll give you a time estimate in your ticket
- Event ends **January 2 at 11:59 PM PT**, so don't leave it to the last day

## showdown.avalanche
**About the Avalanche Cape**
This is the one to go for. You only get it by finishing all 56 challenges or being on the winning team, so we think it'll end up rarer than a lot of the other capes Minecraft has been giving out lately.

## showdown.how
**How to order**
1. Open a ticket and tell us which day you're up to
2. Once we confirm in the ticket, DM <@1225822912959742099> with the account information
3. Change your password as soon as we tell you it's done

Only send your login to <@1225822912959742099>, and only after your ticket is confirmed. Click the name here to message the right person. If anyone messages you first asking for it, it's a scam.

## capeservice.risk
-# We'll be logging in to your account for this. Minecraft can remove capes or act on accounts if it thinks its rules were broken, so buy at your own risk. Not affiliated with Mojang or Microsoft.

## capeservice.button
Open a ticket

## capeservice.form_note
Don't write any code, email or password in this form.

# Tiers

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
Post what you're buying, selling or swapping. These deals are between members, not with Capeify.

## trading.rules
**Stay safe**
`1` Use {middleman} for anything you can't afford to lose.
`2` Staff never DM you first. Anyone who does is a scammer.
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
Capeify sells Minecraft cape codes. You pay with crypto and the bot delivers your code.

## guide.body_cards
Capeify sells Minecraft cape codes. You pay by card or crypto and the bot delivers your code.

## guide.buying
**How buying works**
`1` Pick a cape from the shop menu.
`2` Choose a coin and how many. A private ticket opens that only you and staff can see.
`3` Send the exact amount shown in your ticket.
`4` The bot sends your code once the payment confirms.

## guide.buying_cards
**How buying works**
`1` Pick a cape from the shop menu.
`2` Choose card or a coin, and how many. A private ticket opens that only you and staff can see.
`3` Pay with the link or the address in your ticket.
`4` The bot sends your code once the payment confirms.

## guide.glossary
**Words you'll see**
**MM**: Middleman. Staff hold the money in a trade until both sides are happy.
**Vouch**: A review from a finished order.
**Service fee**: What we add on top of the cape price.

# Verify panel (/setup verify)
## banner.verify.headline
Verify

## banner.verify.pill
One click

## banner.verify.sub
Press the button and the server opens up.

## banner.verify.small
Free · Takes a second

## verify.body
Read {rules}, then press **Verify** to see the rest of the server. By verifying you agree to the rules.

## verify.button
Verify

## verify.done
You're verified. The rest of the server is open to you now.

## verify.already
You're already verified.

## verify.off
Verification is off right now. If you can't see the server, message a staff member.

## verify.error
That didn't work. Try again in a minute. If it keeps happening, message a staff member.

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
-# Last updated 22 Dec 2026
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
{paying}
**Delivery.** Codes are normally delivered instantly through the ticket once payment is confirmed. Every code is checked twice: when the ticket opens and again right before delivery. Make sure your ticket and order details are right before you pay.
**Which listing you get.** The bot fills each order from the cheapest listing first.

## tos.body2
### 5. Suppliers
Suppliers can list codes at {minprice} to {maxprice} each, and there is no minimum stock, so you can list a single code. Buyers also pay a service fee of at least {feemin} per order on top of the listing price (see section 6). By listing a code you promise that:
- you have the right to sell it and it hasn't been redeemed, shared or sold to anyone else
- it is valid and works at the time of delivery
- it was obtained legitimately

Codes that fail either check are removed, and the listing may be removed with them. Listing a code you know is used or invalid can get you banned and your held funds withheld.

### 6. Fees and payouts
**Shop cut.** Capeify keeps {cut}% of every supplier sale. The supplier gets the rest. The bot delivers the code to the buyer straight away, and the supplier's share goes to their balance after the sale. There is no hold period, but staff approve every payout before it is sent.{cardhold}

**Service fee.** Buyers pay a {feepct}% service fee on top of the cape price, at least {feemin} per order. Prices in the shop already include it, and the order shows the price, the fee and the total before you pay.
**Payouts.** You can request a payout once your balance reaches the {minpayout} minimum. After staff approve it, the money is sent to the wallet address you gave us. Check that address carefully. A payout sent to a wrong address is your loss. Network fees come out of the payout.
**House stock.** If the code comes from our own stock, no supplier is paid.
**Release is final.** Once a payout is sent, it can't be reversed.

### 7. Faulty codes, disputes and refunds
**Faulty codes.** If a code we deliver is invalid, was already redeemed before delivery, is defective, or can't be redeemed through no fault of yours, we will replace it at no extra cost. If we can't give you a working replacement within a reasonable time, you get a full refund of the price you paid for that code, minus the network fee.
**How to report it.** Press **Get staff** in your ticket within {reportHours} hours of delivery, with proof such as a screenshot of the error. If the supplier's money for that order hasn't reached their balance yet, it freezes. If it has, staff can freeze the supplier's balance. Frozen money isn't paid out until staff release it.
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

## tos.paying
**Paying.** Payment is in crypto only. We accept LTC, BTC, ETH, SOL, USDT, USDC and DAI. Pay the exact invoice shown in your ticket, in the right coin and on the right network, before the timer on your order runs out. If the timer runs out, the order closes. Crypto sent to the wrong address, in the wrong coin, on the wrong network, or after the timer ends may be lost, and that loss is yours. Prices are in US dollars and can change without notice, but never after you've opened an order.

## tos.paying_cards
**Paying.** You can pay by card, Apple Pay or Google Pay, or in crypto (LTC, BTC, ETH, SOL, USDT, USDC and DAI). Card payments are taken on Whop's own page and Whop handles your card details, we never see them. If you ask your bank to take back a payment for a code that worked, we can refuse future orders. For crypto, pay in the right coin and on the right network. Pay the exact amount shown in your order before its timer runs out. If the timer runs out, the order closes. Crypto sent to the wrong address, in the wrong coin, on the wrong network, or after the timer ends may be lost, and that loss is yours. Prices are in US dollars and can change without notice, but never after you've opened an order.

## tos.card_hold
Sales the buyer pays for by card are the one exception: the supplier's share is held for {days} days, because a bank can still take a card payment back. If that happens, the share for that sale isn't paid.

## banner.roles.headline
Pick Your Pings

## banner.roles.pill
Notifications

## banner.roles.sub
Only get pinged for the stuff you care about.

## banner.roles.small
Updates · Giveaways · Cape prices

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
The bot posts here when a cape's lowest price changes, sells out or comes back. It waits a few minutes first, so a price that moves twice is one post. Buy in {shop}.

## prices.down
{cape} dropped to **{price}** ~~{old}~~ (-{pct}%), listed at {listed}

## prices.up
{cape} went up to **{price}** (was {old}, +{pct}%), listed at {listed}

## prices.soldout
{cape} is sold out (last price {old})

## prices.restock
{cape} is back in stock from **{price}**, listed at {listed}

## prices.footer
-# {time}. Lowest price on the shop, fee included. "Listed at" is the supplier's price before the fee.

# Staff: supplier changes (the staff side of #price-changes, in the supplier-changes log channel)
# {desk} is a link to that supplier's desk channel, never a ping.

## changes.price
{desk} changed **{cape}** from **{from}** to **{to}** ({count} codes)

## changes.listed
{desk} put **{count}x {cape}** on sale at **{to}**

## changes.pulled
{desk} pulled **{count}x {cape}** from sale

## changes.down
Lowest **{cape}** went **{old}** → **{price}**, cheapest now {now} (before: {before})

## changes.up
Lowest **{cape}** went **{old}** → **{price}**, cheapest now {now} (before: {before})

## changes.holder
**{cape}** cheapest is now {now} at **{price}** (before: {before})

## changes.soldout
**{cape}** sold out (last cheapest: {before} at {old})

## changes.restock
**{cape}** is back in stock from **{price}**, {now}

## changes.still
-# Cheapest **{cape}** is still {now} at {price}

## changes.footer
-# {time}. Listed prices, before the buyer's fee

## banner.tagperks.headline
Tag Perks

## banner.tagperks.pill
Rep the tag

## banner.tagperks.sub
Wear the server tag, get stuff.

## banner.tagperks.small
Role · Bonus entries

# Ping roles panel (/panel roles). One button per line in roles.buttons: role ID | label
## roles.title
## Pick your pings

## roles.body
Press a button to get that role. Press it again to remove it.

## roles.list
**General pings**
**Cape News Ping**: news and server updates
**Giveaway Pings**: giveaways

## roles.buttons
1536243435017867314 | Cape News Ping
1477732025833226320 | Giveaway Pings

## roles.capes
**Cape price pings**
Pick a cape to get pinged in {prices} when its price changes, it sells out or it comes back.

## roles.cape_role_name
{cape} pings

## roles.cape_added
You'll get pinged when **{cape}** changes price. Press it again to stop.

## roles.cape_removed
You won't get pinged for **{cape}** any more.

## roles.added
Added **{role}**. Press it again to remove it.

## roles.removed
Removed **{role}**.

## roles.error
Couldn't change that role. Ask staff to check the bot's permissions.

## tagperks.title
## Tag perks

## tagperks.body
Wear the CAPE server tag on your profile and you get:
- **+{bonus}** giveaway entry, counted at the draw
- A special role and colour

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
Press **Enter** on a giveaway to join. The bot picks the winners when the timer ends.

## giveaway.title
### {prize}

## giveaway.body
Ends {ends}
**{winners}** winner(s), **{entries}** entries
-# Hosted by {host}

## giveaway.enter_button
Enter

## giveaway.entered
You're in. Good luck!
-# Wear the Capeify server tag at the draw for extra entries.

## giveaway.entered_tag
You're in with **{entries} entries** (+{bonus} for wearing the Capeify tag). Keep it on until the draw. Good luck!

## giveaway.tag_note
-# Wear the Capeify server tag when the timer ends and you get **+{bonus}** bonus entry.

## giveaway.tag_only_note
**Only for members wearing the Capeify server tag.** Keep it on until the draw. If you take it off, you lose your entry.

## giveaway.need_tag
This giveaway is only for members wearing the Capeify server tag. Put it on in your profile, then press **Enter** again.

## giveaway.entered_tag_only
You're in. Keep the Capeify tag on until the draw, or you can lose your entry. Pressing **Enter** again takes you out. Good luck!

## giveaway.guard_note
-# One entry per person. Your Discord account has to be {days} days old, and you have to be in the server for {hours} hours before it ends. Alt accounts are taken out before the draw.

## giveaway.too_new
Your Discord account has to be at least {days} days old to enter. You can enter giveaways from {when}.

## giveaway.joined_late
You have to be in the server for {hours} hours before a giveaway ends, and this one ends too soon. You can enter the next one.

## giveaway.blocked
You can't enter giveaways here. If you think that's a mistake, open a support ticket.

## giveaway.no_eligible
No entry met the giveaway rules.

## giveaway.no_tagged
Nobody who entered was wearing the tag at the draw.

## giveaway.closed
This giveaway is over. The winners are being drawn.

## giveaway.left
You've left the giveaway.

## giveaway.ended_body
Ended {ends}
Winner(s): {winnerlist}

## giveaway.no_entries
Nobody entered.

## giveaway.winner_post
Congrats {winnerlist}! You won **{prize}**. Open a ticket to claim it.

# Generic

## common.no_permission
Only staff can do that.

## common.mark_paid_only
Only <@{user}> can mark an order as paid or deliver one the bot hasn't seen a payment for.

## common.payers_only
Only the two payout owners can approve, mark paid, reject or refund.

## common.not_setup
The bot isn't set up yet. Staff need to run `/setup channels` first.

## common.error
Something went wrong. Try again, or open a ticket.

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

## banner.welcome.small_cards
Instant delivery · Card or crypto

## welcome.title
## Welcome to Capeify

## welcome.body
Buy a Minecraft cape code with crypto. The bot sends it once your payment confirms.

## welcome.body_cards
Buy a Minecraft cape code by card or with crypto. The bot sends it once your payment confirms.

## welcome.channels
**Where to go**
{shop}: buy cape codes
{guide}: start here if you're new
{payments}: coins we take
{vouches}: reviews from real orders
{support}: open a ticket
{general}: chat

# Payments

## banner.payments.headline
Payments

## banner.payments.pill
Crypto only

## banner.payments.pill_cards
Card or crypto

## banner.payments.sub
Seven coins, one simple flow.

## banner.payments.sub_cards
Cards, Apple Pay, Google Pay and seven coins.

## banner.payments.small
LTC · BTC · ETH · SOL · USDT · USDC · DAI

## payments.title
## Paying with crypto

## payments.title_cards
## Paying by card or crypto

## payments.body
Each order gets its own address and exact amount. The bot sends your code once the payment confirms.

## payments.body_cards
Card orders get their own pay link. Coin orders get their own address and exact amount. The bot sends your code once the payment confirms.

## payments.coins
**Coins we take**
{coins}

## payments.coins_cards
**Ways to pay**
{coins}

## payments.how
**How it goes**
`1` Pick a coin when you open an order.
`2` Send the **exact** amount to the address in your ticket.
`3` Wait for the network to confirm. LTC and SOL are fastest.
`4` Your code arrives in the ticket and your DMs.

## payments.how_cards
**How it goes**
`1` Pick **Card** or a coin when you open an order.
`2` By card: press **Pay by card** in your ticket. By coin: send the **exact** amount to the address in your ticket.
`3` Cards go through in seconds. Coins wait for the network, LTC and SOL are fastest.
`4` The bot sends your code.

## payments.notes
**Good to know**
Send it in one transaction. You pay the network fee.
Pay before the timer in your order runs out. If it does, open a new order.
USDT, USDC and DAI are Ethereum (ERC-20) only.
-# Wrong amount or wrong coin? Press **Get staff** in your ticket right away.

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
**Open one if**
A code didn't work
You paid but got no code
You have a question before buying
You want to supply or partner with us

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
A few minutes, once your payment confirms.

**How do I redeem it?**
Follow the steps here: https://discord.com/channels/1472349516416942295/1580722043677179925

**Why do prices differ?**
Suppliers set their own prices. You always get the cheapest code first.

**Do you check codes?**
Yes. Once when your ticket opens and again before delivery. If one fails, the bot sends another.

**Wrong cape, or the code doesn't work?**
Press **Report a problem** in your order ticket within 24 hours. You get a replacement or a refund.

**Can I pay with card or PayPal?**
{cardanswer}

**Will staff DM me first?**
Never. Anyone who does is a scammer.

## faq.card_answer
No. Crypto only.

## faq.card_answer_cards
Yes, by card, Apple Pay and Google Pay on most orders. We don't take PayPal.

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
Capeify is getting a new setup. The old channels are hidden while we build the new shop.

Stay in the server. The new channels appear by themselves when we're done.

## maint.footer
-# Staff only talk to you in tickets. Ignore DMs that say otherwise.

## maint.topic
Capeify is being rebuilt. Back soon.

# Website store (src/store). Same look as the old capeify.com. Plain text only, no Discord markdown. {placeholders} are filled in by the page.

## web.title
Capeify | Minecraft Cape Codes

## web.description
Minecraft cape codes from official events. Pay with crypto and get your code once the payment confirms.

## web.description_cards
Minecraft cape codes from official events. Pay by card or crypto and get your code once the payment confirms.

## web.summary_fee
Service fee

## web.discord_url
https://discord.gg/capeify

## web.support_email
support@capeify.com

## web.maintenance_title
Capeify | Back soon

## web.maintenance_heading
We're working on the new site

## web.maintenance_body
The website shop is closed while we build it. You can still buy capes in our Discord.

## web.maintenance_button
Join the Discord

## web.paused
The shop is paused right now, so new orders are off. Check back soon.

## web.state_paused_order
Payment received

## web.state_paused_order_body
Your payment is in and your codes are held for you. The shop is paused right now, and they show here when it opens again. You don't need to do anything.

## web.nav_cart
Cart

## web.spin_hint
Drag to rotate it

## web.add_to_cart
Add to cart

## web.added
Added to cart

## web.add_another
Add another ({n} in cart)

## web.cart_all
No more in stock

## web.cart_full
Limit of {max} codes per order

## web.cart_empty
Your cart is empty. Pick a cape and press Add to cart.

## web.only_left
Only {n} left

## web.remove
Remove

## web.one_less
One less

## web.one_more
One more

## web.pick_label
Capes

## web.try_title
Try it on

## web.try_placeholder
Minecraft username

## web.try_button
Done

## web.try_no_player
There's no Minecraft player with that name.

## web.try_no_skin
That player hasn't set a skin.

## web.try_failed
Couldn't load that skin. Try again in a minute.

## web.nav_orders
My orders

## web.nav_vouches
Vouches

## web.hero_pre
The Minecraft

## web.hero_body
Codes from official Minecraft events, delivered once your payment confirms.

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

## web.more_title
More

## web.more_title_blue
Capes

## web.more_body
Other capes we have codes for.

## web.sold_out
Sold out

## web.loading
Loading...

## web.trust_title
Buying from

## web.trust_body
Codes are checked before delivery. Open a ticket if anything goes wrong.

## web.trust_discord
Chat with us on Discord

## web.trust_1_title
Instant Delivery

## web.trust_1_body
Delivered automatically once your payment confirms.

## web.trust_2_title
Secure Checkout

## web.trust_2_body
You pay straight to our wallet. You don't need an account, and your order page is private.

## web.trust_2_body_cards
Cards go through Whop, crypto goes straight to our wallet. You don't need an account with us, and your order page is private.

## web.trust_3_title
Verified Authentic

## web.trust_3_body
Every code is checked with Microsoft before you pay and again right before it's delivered.

## web.trust_4_title
Real Support

## web.trust_4_body
Message us on Discord and a staff member will help.

## web.creators_title
Featured

## web.creators_title_blue
creators

## web.creators_body
Minecraft creators who use our capes.

## web.creators_subs
{subs} subscribers

## web.how_title
How it works

## web.how_1_title
Pick your capes

## web.how_1_body
Add as many as you want to your cart. Stock is updated live and shared with our Discord shop.

## web.how_2_title
Pay with crypto

## web.how_2_title_cards
Pay by card or crypto

## web.how_2_body
Scan the QR code or copy the address. Takes about 30 seconds.

## web.how_2_body_cards
Press Pay by card, or scan the QR code for crypto. Takes about 30 seconds.

## web.how_3_title
Get your code

## web.how_3_body
Your code shows on your order page once the payment confirms.

## web.vouches_title
Customer

## web.vouches_title_blue
vouches

## web.vouches_body
Posted by buyers on Discord and on this site.

## web.vouches_all
See all vouches

## web.vouches_page_title
Vouches

## web.vouches_none
No vouches yet.

## web.vouches_newer
Newer

## web.vouches_older
Older

## web.vouches_page
Page {page} of {pages}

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
From official Minecraft events. Each code is checked with Microsoft before you pay and again before it's delivered.

## web.faq_q3
What can I pay with?

## web.faq_a3
Crypto: Bitcoin, Litecoin, Ethereum, Solana, USDT, USDC and DAI. You pay straight to our wallet.

## web.faq_a3_cards
Card, Apple Pay, Google Pay or crypto: Bitcoin, Litecoin, Ethereum, Solana, USDT, USDC and DAI. Card payments go through Whop, and we never see your card details.

## web.faq_q4
How long does delivery take?

## web.faq_a4
As soon as your payment confirms on the network. Litecoin and Solana take a minute or two, Bitcoin can take longer. Once we see your payment the timer stops, so you never lose your order.

## web.faq_a4_cards
Cards go through in seconds. Crypto takes until the network confirms it: Litecoin and Solana take a minute or two, Bitcoin can take longer.

## web.faq_q5
Is this the same stock as the Discord shop?

## web.faq_a5
Yes. The website and our Discord shop share one stock list, so prices always match.

## web.faq_q6
Something went wrong with my order?

## web.faq_a6
Open your order page and press Get staff. You can also message us on Discord or email support@capeify.com with your order number.

## web.cta_title
Your cape is waiting

## web.cta_body
Stock depends on events and goes fast.

## web.cta_button
Get the Cape

## web.footer_tag
Minecraft cape codes, sourced directly from events.

## web.footer_copy
© 2026 Capeify. Not affiliated with Mojang Studios or Microsoft.

## web.footer_crypto
Crypto accepted

## web.footer_crypto_cards
Card and crypto accepted

## web.back
Back

## web.checkout_title
Checkout

## web.checkout_sub
Your code shows on your private order page once your payment confirms.

## web.checkout_sub_email
Your code is emailed and shown on your order page once your payment confirms.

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

## web.pay_button_card
Continue to card payment

## web.card_button
Pay by card

## web.card_note
Card, Apple Pay or Google Pay on Whop's secure page. We never see your card details. Whop may add sales tax for your country and show the price in your own currency. Keep this page open, your code shows up here.

## web.card_limits
Card orders have to be between {min} and {max} in total. Change the quantity or pick a coin.

## web.each_note
Cheapest codes are sold first, so a bigger order can cost a little more per code.

## web.secure_1
256-bit SSL encrypted

## web.secure_2
Codes checked twice before delivery

## web.secure_3
Paid straight to our wallet, no middleman

## web.secure_3_cards
Card payments on Whop's secure page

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

## web.too_many_unpaid
You've opened a lot of orders today without paying for them. Try again tomorrow, or buy in our Discord.

## web.slow_down
Too many tries. Wait a minute and try again.

## web.busy
The shop is very busy right now. Try again in a minute.

## web.error
Something went wrong. Try again, or ask in our Discord.

## web.order_title
Order #{ref}

## web.order_private
Refreshing or closing this page is safe. Your codes stay on this link and under My orders on this device. Keep the link private and save it if you switch device.

## web.order_save
Save this link

## web.save_codes
Download codes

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

## web.state_waiting_card_body
Pay with the button below. Your codes are held for you until the timer runs out.

## web.state_confirming
Payment detected

## web.state_confirming_body
We've seen your {coin} payment, so the timer is stopped. It needs {confirmations} on the network, then your codes show here. You don't need to do anything.

## web.state_partial
Partially paid

## web.state_partial_body
Part of your {coin} payment arrived, but not all of it. Send the rest to the same address. Not sure how much is missing? Press Get staff before you send more.

## web.state_partial_card_body
We got a card payment, but the amount doesn't match this order. Please don't pay again. Press Get staff and we'll sort it out.

## web.state_confirming_card_body
Your payment went through. We're checking your codes one last time, then they show here.

## web.state_late_card
Payment came in late

## web.state_late_card_body
Your card payment came in after this order ended. Staff have been told and will refund it or send your code. Please don't pay again. Questions? Press Get staff and mention order #{ref}.

## web.state_card_back
Payment taken back

## web.state_card_back_body
Your card payment was refunded or taken back before your code went out, so this order is closed. You can open a new one any time.

## web.state_partial_missing_body
Part of your {coin} payment arrived. {missing} {coin} is still missing. Send that to the same address. Exchanges often take their fee out of the amount, so check what arrives.

## web.state_held
Under review

## web.state_held_body
Your payment is in. Staff are checking your code before it goes out.

## web.state_delivered
Your codes

## web.state_delivered_body
Redeem them at minecraft.net/redeem right away. Each one only works once. Wrong cape or not working? Press Get staff within 24 hours.

## web.state_refund
Refund owed

## web.state_refund_body
Staff found your code was bad, so you are owed a refund. Not had it yet? Join our Discord and give your order number, #{ref}.

## web.state_expired
Order expired

## web.state_expired_body
The timer ran out before a payment was seen, so the codes went back on sale. If you already sent money, press Get staff.

## web.state_cancelled
Order cancelled

## web.state_cancelled_body
This order was cancelled and nothing was charged.

## web.state_paid_body
A payment came in for this order, but the order is cancelled, so you are owed a refund. To get it, press Get staff or join our Discord and give your order number, #{ref}.

## web.state_out_of_stock_body
A code failed our check and there was no other stock to swap in, so the order was cancelled. Nothing was charged.

## web.state_setup_failed_body
We couldn't set up the payment for this order, so it was cancelled. Nothing was charged. Try again in a minute.

## web.state_price_changed_body
The cheapest code failed our check and the next available code costs more than the total you confirmed, so this order was cancelled and nothing was charged. Return to the shop to order at the current price.

## web.state_missing
Order not found

## web.state_missing_body
This link doesn't match any order. Check you copied the whole link.

## web.amount_label
Amount

## web.missing_label
Still missing

## web.address_label
Address

## web.network_label
Network

## web.confirmations_label
Needs

## web.confirmations_one
1 confirmation

## web.confirmations_many
{n} confirmations

## web.qr_note
Scan the code with your wallet app. The address and amount fill in for you.

## web.pay_note
Send the exact amount in one transaction. That's how we match it to your order. Exchanges often take their fee out of the amount, so check what arrives. The timer stops once we see your payment.

## web.pay_note_card
The timer stops once we see your payment. Your bank may ask you to approve it.

## web.copy
Copy

## web.copied
Copied

## web.time_left
Time left

## web.timer_stopped
Timer stopped, payment detected

## web.cancel_order
Cancel order

## web.cancel_confirm
Press again to cancel

## web.code_replaced
Replaced by staff

## web.code_refund
This code was bad. You are owed a refund for it. Not had it yet? Join our Discord and give your order number, #{ref}.

## web.vouch_title
Leave a vouch

## web.vouch_body
It shows in our Discord and on this site as "Website buyer".

## web.vouch_placeholder
How did it go?

## web.vouch_button
Vouch

## web.vouched_title
Thanks for your vouch

## web.vouched_body
It has been posted.

## web.staff_button
Get staff

## web.staff_title
Get staff

## web.staff_body
Say what's wrong in one message. Don't put your code in it.

## web.staff_placeholder
My code says it was already used

## web.staff_send
Send to staff

## web.staff_sent_title
Message sent

## web.staff_sent_body
Join our Discord and give staff your order number, #{ref}. They will reply there.

## web.box_empty
Type something first.

## web.box_failed
That didn't send. Try again in a minute.

## web.staff_full
We can't send more messages from here today. Join our Discord and give staff your order number, #{ref}.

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


# Capeify Credit (draft text — review before enabling)

## credit.tos
**Capeify Credit**
- 1 Capeify Credit = $1.00 USD, stored in whole cents.
- Capeify Credit can only be spent on Capeify. It cannot be withdrawn, exchanged, or converted into cryptocurrency, cash, or supplier earnings under any circumstances.
- Gift card top-ups are irreversible once redeemed. Only submit gift cards you purchased yourself; cards bought at someone else's request are likely a scam.
- If a gift card is later cancelled or reported stolen, any remaining credit from it (including credit gifted to others) and unpaid supplier shares linked to it will be frozen.
- Refunds on orders paid with Capeify Credit return as Capeify Credit. Split credit + crypto orders return the credit portion as credit and follow normal crypto refund rules for the crypto portion (never exceeding the crypto sent).

## credit.faq
**What is Capeify Credit?**
A store balance (1 credit = $1 USD) you can top up with supported gift cards, receive from friends with `/pay`, win in giveaways, or convert from supplier earnings.

**Can I cash out Capeify Credit to crypto or cash?**
No. Capeify Credit can only be spent at Capeify.

**How do gift card top-ups work?**
Use `/topup` or the Top up button in `/balance` to get a private 15-minute link on capeify.com. Never paste a gift card code in Discord. An owner checks and redeems the card, then your USD balance is added at the locked rate (rounded down to the cent).

**How do refunds and help work?**
If a code on a credit order fails or has no stock, your exact credit is returned automatically. If a gift card is rejected as already used or invalid, use the **Get help** button in your DM to open a support ticket with your reference number (never paste the code).

## credit.payment_note
You can pay with **Capeify Credit** (full balance or credit + crypto) or directly with **crypto** for instant checkout.
