// Stops suppliers passing off a cheap cape code as a pricier one.
//
// Nothing public tells you which cape a code unlocks without redeeming it, so the bot can't spot a fake
// listing on its own. It makes cheating not pay instead:
//   1. New suppliers' listings wait for staff review, and they can only have a few codes live at once.
//   2. New suppliers' money is held longer (config.trust.newSupplierHoldHours), so there's time for a buyer to redeem and report.
//   3. Buyers report a wrong cape from their order ticket or their website order page. The supplier's money for that order freezes straight away.
//   4. Staff confirm: the buyer gets a replacement or a refund, the supplier's share is taken back and they get a strike.
//   5. At config.trust.strikesToBan strikes the supplier is banned, their codes are pulled and their money frozen.
// Suppliers become trusted after config.trust.trustedAfterSales sales that got through the hold with no strikes.
const {
  ModalBuilder, LabelBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, MessageFlags,
} = require('discord.js');
const config = require('../../config.json');
const { Card, button, note, usd, ButtonStyle, buyerTag, t, asEdit } = require('../ui');
const ansi = require('../ansi');
const { db, trust, suppliers, orders, products, funds, codes } = require('../db');
const guild = require('../guild');
const { notifySupplier } = require('./notify');
const cards = require('../payments/cards');
const { forDiscord } = require('../buyertext');

const TR = config.trust || {};

// ---------- listing review ----------
/** Staff log card for a listing waiting on review. */
function reviewCard(r, added, extra = '') {
  const s = suppliers.get(r.supplier_id);
  const p = products.get(r.product_id);
  const lowest = db.prepare(`SELECT MIN(price_cents) m FROM codes WHERE product_id = ? AND status = 'available'`).get(r.product_id).m;
  return new Card().text(`### Listing review #${r.id}`)
    .text([
      `${r.supplier_id === 'house' ? 'Staff' : `<@${r.supplier_id}>`} wants to list **${added}x ${p?.label}** at **${usd(r.price_cents)}** each.`,
      r.supplier_id === 'house' ? 'House stock' : `Supplier: ${s?.strikes || 0} strikes, ${trust.cleanSales(r.supplier_id)} clean sales, ${trust.isTrusted(r.supplier_id) ? 'trusted' : 'not trusted yet'}`,
      `Cheapest ${p?.label} on the shelf now: ${lowest ? usd(lowest) : 'none'}`,
      extra || (`-# A price far below the rest is a red flag. Approving puts the codes on sale.${trust.holdHours(r.supplier_id) > 0 ? ` Their money is held for ${trust.holdHours(r.supplier_id)} hours after each sale.` : ''}`),
    ].join('\n'))
    .row(button(`vet:ok:${r.id}`, 'Approve listing', ButtonStyle.Success), button(`vet:no:${r.id}`, 'Reject listing', ButtonStyle.Danger))
    .payload();
}

/**
 * Called by /supply add. Returns { status, reviewId?, error? } telling the add flow where the codes go.
 * Trusted suppliers and house stock go straight on sale.
 */
function gate(supplierId, productId, priceCents, count, { dry = false } = {}) {
  if (trust.isTrusted(supplierId)) return { status: 'available' };
  const max = TR.newSupplierMaxListed || 0;
  const live = trust.liveCount(supplierId);
  if (max && live + count > max) return { error: t('supply.limit', { max, live, left: Math.max(0, max - live) }) };
  if (!TR.reviewNewListings) return { status: 'available' };
  return dry ? { status: 'review' } : { status: 'review', reviewId: trust.openReview(supplierId, productId, priceCents) };
}

async function afterAdd(client, g, added) {
  if (g.status !== 'review') return;
  if (!added) return trust.dropReview(g.reviewId);
  trust.setReviewCount(g.reviewId, added);
  await guild.log(client, reviewCard(trust.review(g.reviewId), added), 'actions');
}

/**
 * Codes the checker couldn't check (no working tokens, checker down) go into their own review,
 * so they never go on sale unchecked. Returns how many were held.
 */
async function holdUnchecked(client, supplierId, productId, priceCents, list, why) {
  const rid = trust.openReview(supplierId, productId, priceCents);
  const { added } = codes.add(productId, supplierId, priceCents, list, 'review', rid);
  if (!added) { trust.dropReview(rid); return 0; }
  trust.setReviewCount(rid, added);
  const extra = `**Not checked yet:** ${why}. The bot checks them again by itself every few minutes and updates this card. Approve now to put them on sale without waiting (they're still checked when someone orders them).`;
  const msg = await guild.log(client, reviewCard(trust.review(rid), added, extra), 'actions');
  trust.markUnchecked(rid, Date.now() + RECHECK_MIN[0] * 60000, msg ? `${msg.channelId}:${msg.id}` : null);
  return added;
}

const RECHECK_MIN = [2, 5, 10, 20, 30, 60];
const RECHECK_GIVE_UP_MS = 24 * 3600000;
let rechecking = false;

async function recheckHeld(client) {
  const codecheck = require('../codecheck');
  if (rechecking || !codecheck.enabled()) return;
  rechecking = true;
  try {
    for (const r of trust.dueRechecks()) {
      try { await recheckOne(client, r); } catch (e) {
        console.error(`recheck listing #${r.id}:`, e.message);
        const tries = (r.recheck_tries || 0) + 1;
        trust.setRecheck(r.id, Date.now() - r.created_at > RECHECK_GIVE_UP_MS ? { unchecked: 0, recheck_tries: tries } : { recheck_tries: tries, recheck_at: Date.now() + RECHECK_MIN[Math.min(tries, RECHECK_MIN.length - 1)] * 60000 });
      }
    }
  } finally {
    rechecking = false;
  }
}

async function editCard(client, loc, payload) {
  const [ch, msg] = String(loc || '').split(':');
  if (!ch || !msg) return false;
  const c = await client.channels.fetch(ch).catch(() => null);
  const m = c && (await c.messages.fetch(msg).catch(() => null));
  return Boolean(m && (await m.edit({ ...asEdit(payload), attachments: [] }).then(() => true).catch(() => false)));
}

async function recheckOne(client, r) {
  const codecheck = require('../codecheck');
  const rows = db.prepare(`SELECT * FROM codes WHERE review_id = ? AND status = 'review'`).all(r.id);
  const product = products.get(r.product_id);
  const house = r.supplier_id === 'house';
  const from = house ? 'House stock' : `<@${r.supplier_id}>`;
  if (!rows.length || !product || !(house || suppliers.get(r.supplier_id)?.status === 'approved')) {
    trust.setRecheck(r.id, { unchecked: 0 });
    if (rows.length) await editCard(client, r.card, reviewCard(trust.review(r.id), rows.length, '**Not re-checked:** the supplier or cape is gone, so the bot stopped. Approve or reject by hand.'));
    return;
  }
  const list = rows.map((row) => codes.reveal(row));
  const chk = await codecheck.checkListing(r.product_id, list);
  if (trust.review(r.id)?.status !== 'open') return;
  const rowOf = new Map(list.map((c, i) => [c, rows[i]]));
  const good = chk.good.map((c) => rowOf.get(c));
  const bad = chk.bad.map((b) => ({ row: rowOf.get(b.code), why: b.why, wrongItem: b.wrongItem }));
  const unknown = chk.unknown.length;
  const goLive = trust.isTrusted(r.supplier_id) || !TR.reviewNewListings;
  let onSale = 0;
  for (const g of good) if (goLive) onSale += db.prepare(`UPDATE codes SET status = 'available' WHERE id = ? AND status = 'review'`).run(g.id).changes;
  for (const b of bad) db.prepare(`UPDATE codes SET status = 'removed' WHERE id = ? AND status = 'review'`).run(b.row.id);
  const left = db.prepare(`SELECT COUNT(*) n FROM codes WHERE review_id = ? AND status = 'review'`).get(r.id).n;
  trust.setReviewCount(r.id, left);
  let gaveUp = false;
  if (unknown) {
    const tries = (r.recheck_tries || 0) + 1;
    gaveUp = Date.now() - r.created_at > RECHECK_GIVE_UP_MS;
    trust.setRecheck(r.id, gaveUp ? { unchecked: 0, recheck_tries: tries } : { recheck_tries: tries, recheck_at: Date.now() + RECHECK_MIN[Math.min(tries, RECHECK_MIN.length - 1)] * 60000 });
    if (gaveUp) await guild.log(client, new Card().text(`Listing review #${r.id}: ${unknown} code(s) still couldn't be checked after a day, so the bot stopped trying. Check the checker (\`/tokens status\`), then approve or reject the listing.`).payload(), 'actions');
  } else {
    if (!left) db.prepare(`UPDATE reviews SET status = ? WHERE id = ? AND status = 'open'`).run(onSale ? 'approved' : 'rejected', r.id);
    trust.setRecheck(r.id, { unchecked: 0 });
  }
  if (!good.length && !bad.length) return;
  const p = product;
  const summary = `Re-checked: **${onSale}** on sale${good.length - onSale ? `, **${good.length - onSale}** passed and wait for approval` : ''}${bad.length ? `, **${bad.length}** failed (${bad.slice(0, 5).map((b) => b.why).join('; ')}${bad.length > 5 ? '; …' : ''})` : ''}${unknown ? `, **${unknown}** still couldn't be checked (${gaveUp ? 'the bot stopped trying, approve or reject by hand' : 'trying again later'})` : ''}.`;
  const review = trust.review(r.id);
  const card = left ? reviewCard(review, left, summary) : new Card().text(`### Listing review #${r.id}`).text(`${from}, **${p.label}** at **${usd(r.price_cents)}**\n${summary}\n-# Done by the bot, nothing to approve.`).payload();
  if (!(await editCard(client, r.card, card))) {
    const msg = await guild.log(client, card, 'actions');
    if (msg) trust.setRecheck(r.id, { card: `${msg.channelId}:${msg.id}` });
  }
  if (bad.some((b) => b.wrongItem)) await guild.log(client, new Card().text(`${from} listed ${bad.filter((b) => b.wrongItem).length} code(s) as **${p.label}** that unlock a different cape (found on re-check).${house ? '' : ' Consider `/vet strike`.'}`).payload(), 'suppliers');
  await notifySupplier(client, r.supplier_id, t('supply.recheck_done', { product: p.label, live: onSale, waiting: good.length - onSale, failed: bad.length, unknown }));
  const sup = require('./suppliers');
  if (onSale) {
    require('./prices').note(r.product_id, { uid: r.supplier_id, kind: 'listed', to: r.price_cents, count: onSale });
    sup.pingUndercut(client, r.product_id, r.price_cents, r.supplier_id).catch(() => {});
  }
  require('./shop').refreshShop(client);
  await sup.refreshPanel(client, r.supplier_id).catch(() => {});
}

// ---------- strikes ----------
async function giveStrike(interaction, supplierId, why) {
  const r = trust.strike(supplierId);
  if (r.banned) {
    const role = guild.get('supplierRole');
    if (role) await interaction.guild?.members.fetch(supplierId).then((m) => m.roles.remove(role)).catch(() => {});
    await notifySupplier(interaction.client, supplierId, t('supply.banned_dm'));
    await guild.log(interaction.client, new Card().text(`<@${supplierId}> hit ${r.strikes} strikes and is banned as a supplier. ${r.pulled} codes pulled from sale, their money is frozen. Reason: ${why}`).payload(), 'suppliers');
  } else {
    const reviews = trust.requeue(supplierId);
    await notifySupplier(interaction.client, supplierId, t('supply.strike_dm', { strikes: r.strikes, max: TR.strikesToBan || 2, why }));
    require('./suppliers').refreshPanel(interaction.client, supplierId);
    await guild.log(interaction.client, new Card().text(`Strike ${r.strikes}/${TR.strikesToBan || 2} for <@${supplierId}>: ${why}. Trust removed. Their ${reviews.length ? 'listings are off sale until you review them below' : 'new listings need review'}.`).payload(), 'suppliers');
    for (const rid of reviews) await guild.log(interaction.client, reviewCard(trust.review(rid), trust.review(rid).count), 'actions');
  }
  require('./shop').refreshShop(interaction.client);
  return r;
}

// ---------- buyer reports ----------
const mask = (code) => (code.length > 6 ? `…${code.slice(-5)}` : code);

function reportModal(o, codeRows, reveal) {
  const reason = new StringSelectMenuBuilder().setCustomId('reason').setRequired(true).addOptions(
    { label: t('report.reason_wrong'), value: 'wrong_cape' },
    { label: t('report.reason_used'), value: 'already_used' },
    { label: t('report.reason_invalid'), value: 'invalid' },
    { label: t('report.reason_other'), value: 'other' },
  );
  const which = new StringSelectMenuBuilder().setCustomId('code').setRequired(true).addOptions(
    codeRows.slice(0, 25).map((c, i) => ({ label: `Code ${i + 1}, ${mask(reveal(c))}`.slice(0, 100), value: String(c.id), default: codeRows.length === 1 })),
  );
  const lbl = (s) => s.slice(0, 45);
  return new ModalBuilder().setCustomId(`rep:modal:${o.id}`).setTitle(lbl(t('report.modal_title'))).addLabelComponents(
    new LabelBuilder().setLabel(lbl(t('report.reason_label'))).setStringSelectMenuComponent(reason),
    new LabelBuilder().setLabel(lbl(t('report.code_label'))).setStringSelectMenuComponent(which),
    new LabelBuilder().setLabel(lbl(t('report.note_label'))).setTextInputComponent(
      new TextInputBuilder().setCustomId('note').setStyle(TextInputStyle.Paragraph).setMaxLength(500).setRequired(true).setPlaceholder(t('report.note_placeholder').slice(0, 100)),
    ),
  );
}

const REASONS = { wrong_cape: 'Wrong cape', already_used: 'Already redeemed', invalid: "Code doesn't work", other: 'Other', website: 'Buyer report from the website' };

/** ping: a role to put at the top of the card. */
function reportCard(r, { ping = null } = {}) {
  const o = orders.get(r.order_id);
  const web = o.source === 'web';
  const s = suppliers.get(r.supplier_id);
  const code = db.prepare('SELECT * FROM codes WHERE id = ?').get(r.code_id);
  const p = products.get(code?.product_id ?? o.product_id);
  const money = db.prepare('SELECT state, amount_cents, release_at FROM ledger WHERE code_id = ?').get(r.code_id);
  const moneyTxt = !money ? 'house stock, no supplier money'
    : money.state === 'released' ? `${usd(money.amount_cents)} already paid into their balance (will be taken back out)`
      : `${usd(money.amount_cents)} ${money.state === 'frozen' ? 'frozen' : 'on hold'}`;
  const hours = Math.round((Date.now() - (o.paid_at || o.created_at)) / 3600000);
  const which = `code ${r.code_n} (**${p?.label}**, ${usd(code?.price_cents || 0)})`;
  return new Card().text(`### Report #${r.id}, order #${o.id}`)
    .text([
      ping && `<@&${ping}>`,
      !web ? `${buyerTag(r.user_id)} says ${which} is: **${REASONS[r.reason] || r.reason}**`
        : o.quantity === 1 ? `A website buyer says something is wrong with ${which}:`
          : `A website buyer says something is wrong with this order, but not which of the ${o.quantity} codes. This card is for ${which}. The others have their own.`,
      `> ${web ? forDiscord(r.note) : r.note.replace(/\n/g, ' ')}`,
      `Supplier: ${r.supplier_id === 'house' ? 'house stock' : `<@${r.supplier_id}>, ${s?.strikes || 0} strikes, ${s?.trusted ? 'trusted' : 'not trusted'}`}`,
      `Money: ${moneyTxt}`,
      `Reported ${hours}h after delivery, ${web ? 'website order, no ticket' : `ticket <#${o.channel_id}>`}`,
      r.supplier_id === 'house' ? null : `They can't cash out while this is open.${suppliers.openPayouts(r.supplier_id).n ? ` **They have a payout of ${usd(suppliers.openPayouts(r.supplier_id).s)} waiting, don't send it yet.**` : ''}`,
      `-# ${web ? "The bot can't message them. Their order page tells them to join the Discord and give their order number. Ask for a screenshot of that page and of the redeem page. Replace puts a new code on their order page. Refund tells them there that they are owed one."
        : 'Ask for a screenshot of the redeem page or their capes.'} Replace and Refund both take the supplier's share back and give them a strike.`,
    ].filter(Boolean).join('\n'))
    .row(
      button(`rep:replace:${r.id}`, 'Replace code + strike', ButtonStyle.Success),
      button(`rep:refund:${r.id}`, 'Refund buyer + strike', ButtonStyle.Primary),
      button(`rep:dismiss:${r.id}`, 'Not valid', ButtonStyle.Secondary),
    )
    .payload(ping ? { allowedMentions: { parse: [], roles: [ping] } } : {});
}

async function postReport(client, id, opts) {
  const msg = await guild.log(client, reportCard(trust.report(id), opts), 'actions');
  if (msg) trust.reportCarded(id);
  return msg;
}

const CARD_GRACE_MS = 5 * 60000; // a big order's cards take a while to go out
/** Posts the cards Discord refused, or that a restart cut off. */
async function postMissingReports(client, at = Date.now()) {
  for (const r of trust.uncarded(at - CARD_GRACE_MS)) await postReport(client, r.id);
}

/** Delivered order: buyer hits Get staff -> report form. */
async function openReport(interaction, o) {
  const { orderCodes } = require('./shop');
  const { codes } = require('../db');
  const rows = orderCodes(o.id).filter((c) => c.status === 'sold');
  if (!rows.length) return interaction.reply(note(t('report.nothing')));
  return interaction.showModal(reportModal(o, rows, (c) => codes.reveal(c)));
}

async function submitReport(interaction, orderId) {
  const o = orders.get(orderId);
  if (!o || o.user_id !== interaction.user.id) return interaction.reply(note(t('order.not_yours')));
  const codeId = Number(interaction.fields.getStringSelectValues('code')[0]);
  const reason = interaction.fields.getStringSelectValues('reason')[0];
  const noteTxt = interaction.fields.getTextInputValue('note').trim();
  const { orderCodes } = require('./shop');
  const list = orderCodes(o.id);
  const code = list.find((c) => c.id === codeId);
  if (!code) return interaction.reply(note(t('common.error')));
  if (code.status !== 'sold') return interaction.reply(note(t('report.code_done')));
  const open = db.prepare(`SELECT id FROM reports WHERE code_id = ? AND status IN ('open', 'handling')`).get(codeId);
  if (open) return interaction.reply(note(t('report.already')));

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const id = trust.addReport({ orderId: o.id, codeN: list.indexOf(code) + 1, codeId, supplierId: code.supplier_id, userId: o.user_id, reason, note: noteTxt });
  funds.holdOrder(o.id); // freeze this order's supplier money while staff look
  await postReport(interaction.client, id);
  await notifySupplier(interaction.client, code.supplier_id, t('supply.report_opened', { product: products.get(code.product_id)?.label || 'cape', order: o.id, reason: REASONS[reason] || reason }));
  if (code.supplier_id !== 'house') await require('./suppliers').warnOpenPayouts(interaction.client, code.supplier_id);
  const role = guild.get('staffRole');
  await interaction.channel?.send({ content: t('report.posted', { staff: role ? `<@&${role}>` : '', id }), allowedMentions: { roles: role ? [role] : [] } }).catch(() => {});
  return interaction.editReply(asEdit(note(t('report.thanks'))));
}

/**
 * Get staff on a delivered website order: the same report a Discord buyer makes from the ticket, one for each of the order's codes,
 * because the page doesn't ask which one is bad. Returns false, with nothing changed, if staff never got it.
 */
async function webReport(client, o, message) {
  const list = require('./shop').orderCodes(o.id);
  const rows = list.filter((c) => c.status === 'sold');
  const ids = rows.map((c) => trust.addReport({ orderId: o.id, codeN: list.indexOf(c) + 1, codeId: c.id, supplierId: c.supplier_id, userId: o.user_id, reason: 'website', note: message }));
  funds.holdOrder(o.id);
  if (!(await postReport(client, ids[0], { ping: guild.get('staffRole') }))) {
    trust.dropReports(ids);
    funds.releaseAfterReport(o.id);
    return false;
  }
  for (const id of new Set(rows.map((c) => c.supplier_id))) {
    const capes = [...new Set(rows.filter((c) => c.supplier_id === id).map((c) => products.get(c.product_id)?.label || 'cape'))].join(', ');
    await notifySupplier(client, id, t('supply.report_opened', { product: capes, order: o.id, reason: REASONS.website }));
    if (id !== 'house') await require('./suppliers').warnOpenPayouts(client, id);
  }
  for (const id of ids.slice(1)) await postReport(client, id);
  return true;
}

async function sendToBuyer(client, o, card) {
  if (o.source === 'web') return; // no account and no ticket: their order page shows what happened
  const ch = o.channel_id && (await client.channels.fetch(o.channel_id).catch(() => null));
  if (ch) await ch.send({ ...card.payload(), allowedMentions: { users: [o.user_id] } }).catch(() => {});
  const u = await client.users.fetch(o.user_id).catch(() => null);
  if (u) await u.send(card.payload()).catch(() => {});
}

/** Tells the buyer a refund is coming and puts it in staff-actions. Credit portions return automatically as credit. */
async function refundOwed(client, o, cents, { codeId = null, actorId = null } = {}) {
  const creditTotal = o.credit_cents || 0;
  if (creditTotal > 0) {
    const creditLedger = require('../credit/ledger');
    const orderCreditLeft = db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) s FROM credit_ledger WHERE account = ?`).get(`order:${o.id}`).s;
    const creditBack = Math.min(cents, orderCreditLeft);
    const cryptoBack = Math.min(Math.max(0, cents - creditBack), o.crypto_cents || 0);
    if (creditBack > 0) {
      creditLedger.refundOrder({
        txKey: `order-refund:${o.id}:code:${codeId || 'manual'}`,
        userId: o.user_id,
        orderId: o.id,
        amountCents: creditBack,
        actorId,
        note: `Refund for order #${o.id}${codeId ? ` code #${codeId}` : ''}`,
      });
      await guild.log(client, new Card().text(`Refunded **${usd(creditBack)}** Capeify Credit to ${buyerTag(o.user_id)} for order #${o.id}.`).payload(), 'credit');
    }
    if (cryptoBack > 0) {
      await sendToBuyer(client, o, new Card().text(`We returned **${usd(creditBack)}** to your Capeify Credit balance. Staff will refund the remaining **${usd(cryptoBack)}** in **${o.coin.toUpperCase()}**.`));
      await guild.log(client, new Card().text(`Order #${o.id}: returned **${usd(creditBack)}** Capeify Credit automatically. Send ${buyerTag(o.user_id)} the remaining crypto refund of **${usd(cryptoBack)}** in ${o.coin.toUpperCase()} (max crypto paid on this order: ${usd(o.crypto_cents)}).`).payload(), 'actions');
    } else {
      await sendToBuyer(client, o, new Card().text(`We returned **${usd(creditBack)}** to your Capeify Credit balance for order #${o.id}.`));
    }
    return { creditBack, cryptoBack };
  }
  await sendToBuyer(client, o, new Card().text(t(cards.isCard(o.coin) ? 'report.refund_buyer_card' : 'report.refund_buyer', { amount: usd(cents) })));
  const reach = o.source === 'web' ? `\nThe bot can't message them. Their order page says they are owed a refund and to join the Discord with order number #${o.id}. Ask for a screenshot of that page before you pay, so you know it's them.` : '';
  await guild.log(client, new Card().text(`Send ${buyerTag(o.user_id)} a refund of **${usd(cents)}** for order #${o.id} ${cards.isCard(o.coin) ? "in the card company's dashboard, back to the card they paid with. Don't send crypto for it" : `from the wallet, in the coin they paid with (${o.coin.toUpperCase()})`}.${reach}`).payload(), 'actions');
  return { creditBack: 0, cryptoBack: cents };
}

/** A report whose button press never finished. Opens it again, or closes it if the code was already taken back. */
async function recoverReport(client, r) {
  const code = r.code_id && db.prepare('SELECT status FROM codes WHERE id = ?').get(r.code_id);
  if (code?.status === 'bad') {
    trust.finishReport(r.id, 'refunded');
    funds.releaseAfterReport(r.order_id);
    const web = orders.get(r.order_id).source === 'web';
    await guild.log(client, new Card().text(web
      ? `Report #${r.id} on order #${r.order_id} stopped halfway. The code is marked bad and the supplier's share was taken back, but no strike was given. It's a website order: the buyer's order page shows the replacement code, or that they are owed a refund if there was none. Run \`/order info id:${r.order_id}\` to see which.`
      : `Report #${r.id} on order #${r.order_id} stopped halfway. The code is marked bad and the supplier's share was taken back, but the buyer ${buyerTag(r.user_id)} may not have been told and no strike was given. Run \`/order info id:${r.order_id}\`: if there's a replacement code, \`/order deliver id:${r.order_id}\` sends it again. If not, they're owed a refund.`).payload(), 'actions');
  } else if (trust.reopenReport(r.id)) {
    await guild.log(client, new Card().text(`Report #${r.id} on order #${r.order_id} stopped halfway and nothing was changed, so it's open again.`).payload(), 'actions');
    await guild.log(client, reportCard(trust.report(r.id)), 'actions');
  }
}

/** Run at start with the reports left at 'handling' by the last run: nothing is still working on them. */
async function recoverReports(client, list = trust.halfReports()) {
  for (const r of list) await recoverReport(client, r);
}

async function decideReport(interaction, action, id) {
  await interaction.deferUpdate(); // first, so a Discord error here leaves the report open
  const r = trust.report(id);
  if (!r || !trust.claimReport(id)) return interaction.followUp(note('Already handled.'));
  try {
    return await settleReport(interaction, action, id, r);
  } catch (e) {
    console.error(`report #${id}`, e);
    if (trust.report(id).status !== 'handling') throw e;
    await recoverReport(interaction.client, r);
    return interaction.followUp(note('Something went wrong partway. See staff-actions for where it stopped.')).catch(() => {});
  }
}

async function settleReport(interaction, action, id, r) {
  const o = orders.get(r.order_id);
  const by = interaction.user.id;
  const shop = require('./shop');
  const done = (txt) => interaction.editReply(asEdit(new Card().text(`${txt} (report #${r.id}, order #${o.id}) by <@${by}>`).payload()));

  const now = db.prepare('SELECT status FROM codes WHERE id = ?').get(r.code_id);
  if (r.code_id && now && now.status !== 'sold') {
    trust.finishReport(id, 'dismissed');
    funds.releaseAfterReport(o.id);
    if (r.supplier_id && r.supplier_id !== 'house') await require('./suppliers').refreshOpenPayouts(interaction.client, r.supplier_id);
    return done(`Closed: that code was already ${now.status === 'bad' ? 'replaced or refunded' : now.status}, so nothing more is owed`);
  }

  if (action === 'dismiss') {
    trust.finishReport(id, 'dismissed');
    funds.releaseAfterReport(o.id);
    if (r.supplier_id && r.supplier_id !== 'house') await require('./suppliers').refreshOpenPayouts(interaction.client, r.supplier_id);
    await sendToBuyer(interaction.client, o, new Card().text(t('report.dismissed_buyer', { id: o.id })));
    await notifySupplier(interaction.client, r.supplier_id, t('supply.report_dismissed', { order: o.id }));
    return done(`Not valid, money unfrozen${o.source === 'web' ? ". The website buyer isn't told, so answer them if they come to the Discord" : ''}`);
  }

  let line;
  let earlier = null;
  let badBack = null;
  if (action === 'replace') {
    const res = shop.replaceById(o.id, r.code_id);
    if (res.error && !res.bad) {
      trust.reopenReport(id);
      return interaction.followUp(note(res.error));
    }
    if (res.error) {
      // No stock to swap in: the code is flagged and the money is back, so refund instead.
      action = 'refund';
      earlier = res.back;
    } else {
      await shop.sendCodesToBuyer(interaction.client, o, { title: t('report.replaced_buyer'), dmLines: [t('order.delivered_code', { n: res.n, code: res.code })] });
      line = `Replaced (${usd(res.back.cents)} taken back from the supplier's ${res.back.from})${o.source === 'web' ? ', the new code is on their order page' : ''}`;
      if (res.soldTo) await shop.tellSupplierSold(interaction.client, res.soldTo, o.id);
      badBack = res.back;
    }
  }
  if (action === 'refund') {
    const code = db.prepare('SELECT * FROM codes WHERE id = ?').get(r.code_id);
    let back = earlier || { cents: 0, from: 'none' };
    if (code.status !== 'bad') {
      db.prepare(`UPDATE codes SET status = 'bad' WHERE id = ?`).run(code.id);
      codes.oweRefund(code.id);
      back = trust.clawBack(code.id);
    }
    const refunded = await refundOwed(interaction.client, o, code.price_cents, { codeId: code.id, actorId: by });
    line = refunded.creditBack > 0
      ? `Refunded ${usd(refunded.creditBack)} Capeify Credit${refunded.cryptoBack ? ` + ${usd(refunded.cryptoBack)} crypto owed` : ''}${back.cents ? ` (${usd(back.cents)} taken back from the supplier's ${back.from})` : ''}`
      : `Refund owed: ${usd(code.price_cents)}${back.cents ? ` (${usd(back.cents)} taken back from the supplier's ${back.from})` : ''}`;
    badBack = back;
  }
  trust.finishReport(id, action === 'replace' ? 'replaced' : 'refunded');
  funds.releaseAfterReport(o.id);
  let strikeTxt = '';
  if (r.supplier_id && r.supplier_id !== 'house') {
    await require('./suppliers').warnOpenPayouts(interaction.client, r.supplier_id);
    await notifySupplier(interaction.client, r.supplier_id, t('supply.report_bad', {
      product: products.get(db.prepare('SELECT product_id FROM codes WHERE id = ?').get(r.code_id)?.product_id)?.label || 'cape', order: o.id, fix: t(action === 'replace' ? 'supply.report_fix_replaced' : 'supply.report_fix_refunded'),
      back: badBack?.cents ? t('supply.report_taken_back', { amount: usd(badBack.cents), from: badBack.from === 'balance' ? 'balance' : 'money on hold' }) : '',
    }));
    const s = await giveStrike(interaction, r.supplier_id, `${REASONS[r.reason] || r.reason} on order #${o.id}`);
    strikeTxt = s.banned ? `, supplier banned (${s.strikes} strikes)` : `, strike ${s.strikes}/${TR.strikesToBan || 2}`;
  }
  require('./shop').refreshShop(interaction.client);
  return done(line + strikeTxt);
}

// ---------- /vet (staff) ----------
async function command(interaction) {
  if (!guild.isStaff(interaction.member)) return interaction.reply(note('Staff only.'));
  const sub = interaction.options.getSubcommand();
  const user = interaction.options.getUser('supplier');
  const s = suppliers.get(user.id);
  if (!s) return interaction.reply(note(`<@${user.id}> isn't a supplier.`));
  if (sub === 'remove') {
    const r = await require('./suppliers').removeSupplier(interaction.client, interaction.guild, user.id, interaction.user.id);
    if (!r) return interaction.reply(note(`<@${user.id}> isn't a pending or current supplier (status: ${s.status}).`));
    return interaction.reply(note(`<@${user.id}> is no longer a supplier (was ${r.was}). ${r.pulled} codes pulled from sale.${r.balance ? ` Their balance of ${usd(r.balance)} is left as is. Pay it out with \`/vet payout\`.` : ''}${r.channel ? ` They no longer see <#${r.channel}>.` : ''}`));
  }
  if (sub === 'payout') {
    if (!guild.canPay(interaction.user)) return interaction.reply(note(t('common.payers_only')));
    if (!['removed', 'banned', 'denied'].includes(s.status)) return interaction.reply(note(`<@${user.id}> is still a supplier (status: ${s.status}). They ask for payouts from their own desk.`));
    if (s.frozen) return interaction.reply(note(`<@${user.id}>'s money is frozen. Run \`/funds unfreeze\` first if you want to pay them.`));
    if (s.balance_cents <= 0) return interaction.reply(note(`<@${user.id}> has nothing to pay out (balance ${usd(s.balance_cents)}).`));
    const coin = config.coins.find((c) => c.id === interaction.options.getString('coin'));
    const address = interaction.options.getString('address')?.trim() || suppliers.addresses(user.id).find((a) => a.coin === coin?.id)?.address;
    if (!address) return interaction.reply(note(`<@${user.id}> has no saved ${coin?.label} wallet. Add the \`address\` option.`));
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    return interaction.editReply(asEdit(note(await require('./suppliers').payout(interaction.client, user.id, coin, address, { byStaff: true }))));
  }
  if (sub === 'info') {
    const live = trust.liveCount(user.id);
    const reports = db.prepare(`SELECT status, COUNT(*) n FROM reports WHERE supplier_id = ? GROUP BY status`).all(user.id).map((x) => `${x.status} ${x.n}`).join(', ') || 'none';
    if (ansi.enabled()) {
      const stColor = s.status === 'approved' ? ansi.green : s.status === 'pending' ? ansi.yellow : ansi.red;
      const bal = s.balance_cents < 0 ? ansi.red(usd(s.balance_cents)) : s.balance_cents > 0 ? ansi.green(usd(s.balance_cents)) : usd(0);
      const strikes = (s.strikes || 0) > 0 ? ansi.red(`${s.strikes} strikes`) : ansi.green('0 strikes');
      const rows = [
        `Status:   ${stColor(s.status)}${s.frozen ? ` ${ansi.red('frozen')}` : ''}`,
        `Trust:    ${s.trusted ? ansi.green('Trusted') : ansi.yellow('Not trusted')}  ${strikes}  ${trust.cleanSales(user.id)} clean  ${s.sold_count} sold`,
        `Stock:    ${live} live  hold ${usd(suppliers.pendingCents(user.id))}  balance ${bal}  (${trust.holdHours(user.id)}h)`,
        `Reports:  ${reports === 'none' ? 'none' : ansi.yellow(reports)}`,
      ];
      const cardColor = s.status === 'banned' || s.frozen || s.balance_cents < 0 ? ansi.NEON.red : s.status === 'approved' && s.trusted ? ansi.NEON.green : ansi.NEON.yellow;
      return interaction.reply(new Card().color(cardColor).text(`**<@${user.id}>**\n${ansi.block(rows)}`).payload({ ephemeral: true }));
    }
    return interaction.reply(note([
      `**<@${user.id}>**, ${s.status}${s.frozen ? ', frozen' : ''}`,
      `${s.trusted ? 'Trusted' : 'Not trusted'}, ${s.strikes || 0} strikes, ${trust.cleanSales(user.id)} clean sales, ${s.sold_count} sold`,
      `Live codes: ${live}, money on hold ${usd(suppliers.pendingCents(user.id))}, balance ${usd(s.balance_cents)}, hold ${trust.holdHours(user.id)}h`,
      `Reports: ${reports}`,
    ].join('\n')));
  }
  if (sub === 'trust' || sub === 'untrust') {
    trust.setTrusted(user.id, sub === 'trust');
    trust.lockUntrusted(user.id, sub === 'untrust');
    await guild.log(interaction.client, new Card().text(`<@${user.id}> ${sub === 'trust' ? 'marked trusted' : 'no longer trusted'} by <@${interaction.user.id}>.`).payload(), 'suppliers');
    await notifySupplier(interaction.client, user.id, t(sub === 'trust' ? 'supply.trusted_note' : 'supply.untrusted_note', { holdnote: require('./notify').holdNote(trust.holdHours(user.id)) }));
    return interaction.reply(note(sub === 'trust' ? `<@${user.id}> is trusted. Their listings skip review${config.shop.supplierHoldHours ? ` and their money is held ${config.shop.supplierHoldHours}h` : ''}.` : `<@${user.id}> is back to new supplier rules.`));
  }
  if (sub === 'strike') {
    const r = await giveStrike(interaction, user.id, interaction.options.getString('reason'));
    return interaction.reply(note(r.banned ? `Strike ${r.strikes}. <@${user.id}> is now banned.` : `Strike ${r.strikes}/${TR.strikesToBan || 2} for <@${user.id}>.`));
  }
  if (sub === 'ban') {
    const pulled = trust.ban(user.id);
    const role = guild.get('supplierRole');
    if (role) await interaction.guild?.members.fetch(user.id).then((m) => m.roles.remove(role)).catch(() => {});
    await guild.log(interaction.client, new Card().text(`<@${user.id}> banned as a supplier by <@${interaction.user.id}>. ${pulled} codes pulled, money frozen.`).payload(), 'suppliers');
    await notifySupplier(interaction.client, user.id, t('supply.banned_dm'));
    require('./shop').refreshShop(interaction.client);
    return interaction.reply(note(`Banned. ${pulled} codes pulled from sale and their money is frozen. To pay out what they're owed, run \`/funds unfreeze\`, then \`/vet payout\`.`));
  }
}

// ---------- buttons and modals ----------
async function handle(interaction) {
  const [scope, action, raw] = interaction.customId.split(':');
  if (scope === 'rep' && action === 'modal') return submitReport(interaction, Number(raw));
  if (!guild.isStaff(interaction.member)) return interaction.reply(note('Staff only.'));
  if (scope === 'rep' && (action === 'refund' || action === 'replace') && !guild.canPay(interaction.user)) return interaction.reply(note(t('common.payers_only')));
  if (scope === 'rep') return decideReport(interaction, action, Number(raw));
  if (scope === 'vet' && (action === 'ok' || action === 'no')) {
    const r = trust.decideReview(Number(raw), action === 'ok');
    if (!r) return interaction.reply(note('Already handled.'));
    await interaction.deferUpdate();
    const p = products.get(r.product_id);
    const finish = (txt) => interaction.editReply(asEdit(new Card().text(txt).payload()));
    if (action === 'ok' && !r.moved) return finish(`Listing #${r.id} had nothing left to approve: its codes were pulled (the supplier was banned or removed, or pulled them). Checked by <@${interaction.user.id}>`);
    if (action === 'ok') require('./prices').note(r.product_id, { uid: r.supplier_id, kind: 'listed', to: r.price_cents, count: r.moved });
    await notifySupplier(interaction.client, r.supplier_id, t(action === 'ok' ? 'supply.review_ok_dm' : 'supply.review_no_dm', { count: r.count, product: p?.label, prices: require('./suppliers').supplierPricePair(r.price_cents) }));
    require('./shop').refreshShop(interaction.client);
    const sup = require('./suppliers');
    if (r.supplier_id !== 'house') sup.refreshPanel(interaction.client, r.supplier_id);
    if (action === 'ok') sup.pingUndercut(interaction.client, r.product_id, r.price_cents, r.supplier_id).catch(() => {});
    return finish((`${action === 'ok' ? 'Approved' : 'Rejected'} listing #${r.id}: ${r.count}x ${p?.label} at ${usd(r.price_cents)} from ${r.supplier_id === 'house' ? 'house stock' : `<@${r.supplier_id}>`} by <@${interaction.user.id}>`));
  }
}

module.exports = { recoverReports, postMissingReports, refundOwed, webReport, recheckHeld, gate, afterAdd, holdUnchecked, openReport, submitReport, decideReport, command, handle, reviewCard, reportCard };
