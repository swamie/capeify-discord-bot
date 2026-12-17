// Stops suppliers passing off a cheap cape code as a pricier one.
//
// Nothing public tells you which cape a code unlocks without redeeming it, so the bot can't spot a fake
// listing on its own. It makes cheating not pay instead:
//   1. New suppliers' listings wait for staff review, and they can only have a few codes live at once.
//   2. New suppliers' money is held longer (config.trust.newSupplierHoldHours), so there's time for a buyer to redeem and report.
//   3. Buyers report a wrong cape from their order ticket. The supplier's money for that order freezes straight away.
//   4. Staff confirm: the buyer gets a replacement or a refund, the supplier's share is taken back and they get a strike.
//   5. At config.trust.strikesToBan strikes the supplier is banned, their codes are pulled and their money frozen.
// Suppliers become trusted after config.trust.trustedAfterSales sales that got through the hold with no strikes.
const {
  ModalBuilder, LabelBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, MessageFlags,
} = require('discord.js');
const config = require('../../config.json');
const { Card, button, note, usd, ButtonStyle, t, asEdit } = require('../ui');
const { db, trust, suppliers, orders, products, funds, codes } = require('../db');
const guild = require('../guild');
const { notifySupplier } = require('./notify');

const TR = config.trust || {};

// ---------- listing review ----------
/** Staff log card for a listing waiting on review. */
function reviewCard(r, added, extra = '') {
  const s = suppliers.get(r.supplier_id);
  const p = products.get(r.product_id);
  const lowest = db.prepare(`SELECT MIN(price_cents) m FROM codes WHERE product_id = ? AND status = 'available'`).get(r.product_id).m;
  return new Card().text(`### 📝 Listing review #${r.id}`)
    .text([
      `${r.supplier_id === 'house' ? 'Staff' : `<@${r.supplier_id}>`} wants to list **${added}x ${p?.label}** at **${usd(r.price_cents)}** each.`,
      r.supplier_id === 'house' ? 'House stock' : `Supplier: ${s?.strikes || 0} strikes · ${trust.cleanSales(r.supplier_id)} clean sales · ${trust.isTrusted(r.supplier_id) ? 'trusted' : 'not trusted yet'}`,
      `Cheapest ${p?.label} on the shelf now: ${lowest ? usd(lowest) : 'none'}`,
      extra || ('-# A price far below the rest is a red flag. Approving puts the codes on sale. Their money is held for ' + `${trust.holdHours(r.supplier_id)} hours after each sale.`),
    ].join('\n'))
    .row(button(`vet:ok:${r.id}`, 'Approve listing', ButtonStyle.Success), button(`vet:no:${r.id}`, 'Reject listing', ButtonStyle.Danger))
    .payload();
}

/**
 * Called by /supply add. Returns { status, reviewId?, error? } telling the add flow where the codes go.
 * Trusted suppliers and house stock go straight on sale.
 */
/** dry: only say what would happen (for the listing check), without opening a staff review. */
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

// ---------- re-checking listings the checker couldn't check ----------
// Waits between tries (minutes), then every hour. After a day the bot stops and leaves it to staff.
const RECHECK_MIN = [2, 5, 10, 20, 30, 60];
const RECHECK_GIVE_UP_MS = 24 * 3600000;
let rechecking = false;

/** Runs every minute: re-checks held listings that are due. */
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
  // Staff handled it meanwhile, the cape is gone, or the supplier isn't a supplier any more: nothing to re-check.
  if (!rows.length || !product || suppliers.get(r.supplier_id)?.status !== 'approved') {
    trust.setRecheck(r.id, { unchecked: 0 });
    if (rows.length) await editCard(client, r.card, reviewCard(trust.review(r.id), rows.length, '**Not re-checked:** the supplier or cape is gone, so the bot stopped. Approve or reject by hand.'));
    return;
  }
  const list = rows.map((row) => codes.reveal(row));
  const chk = await codecheck.checkListing(r.product_id, list);
  if (trust.review(r.id)?.status !== 'open') return; // staff approved or rejected while it was checking
  const rowOf = new Map(list.map((c, i) => [c, rows[i]]));
  const good = chk.good.map((c) => rowOf.get(c));
  const bad = chk.bad.map((b) => ({ row: rowOf.get(b.code), why: b.why, wrongItem: b.wrongItem }));
  const unknown = chk.unknown.length;
  // Passed codes go on sale if this supplier's listings skip review, otherwise they wait for staff, now checked.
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
    if (gaveUp) await guild.log(client, new Card().text(`⚠️ Listing review #${r.id}: ${unknown} code(s) still couldn't be checked after a day, so the bot stopped trying. Check the checker (\`/tokens status\`), then approve or reject the listing.`).payload(), 'actions');
  } else {
    // Nothing left to re-check: closed if every code went on sale or failed, else a normal staff review now.
    if (!left) db.prepare(`UPDATE reviews SET status = ? WHERE id = ? AND status = 'open'`).run(onSale ? 'approved' : 'rejected', r.id);
    trust.setRecheck(r.id, { unchecked: 0 });
  }
  if (!good.length && !bad.length) return; // still nothing checked: try again later, no news
  const p = product;
  const summary = `Re-checked: **${onSale}** on sale${good.length - onSale ? `, **${good.length - onSale}** passed and wait for approval` : ''}${bad.length ? `, **${bad.length}** failed (${bad.slice(0, 5).map((b) => b.why).join('; ')}${bad.length > 5 ? '; …' : ''})` : ''}${unknown ? `, **${unknown}** still couldn't be checked (${gaveUp ? 'the bot stopped trying, approve or reject by hand' : 'trying again later'})` : ''}.`;
  const review = trust.review(r.id);
  const card = left ? reviewCard(review, left, summary) : new Card().text(`### 📝 Listing review #${r.id}`).text(`<@${r.supplier_id}> · **${p.label}** at **${usd(r.price_cents)}**\n${summary}\n-# Done by the bot, nothing to approve.`).payload();
  if (!(await editCard(client, r.card, card))) {
    const msg = await guild.log(client, card, 'actions');
    if (msg) trust.setRecheck(r.id, { card: `${msg.channelId}:${msg.id}` }); // update this one next time, not post again
  }
  if (bad.some((b) => b.wrongItem)) await guild.log(client, new Card().text(`🎭 <@${r.supplier_id}> listed ${bad.filter((b) => b.wrongItem).length} code(s) as **${p.label}** that unlock a different cape (found on re-check). Consider \`/vet strike\`.`).payload(), 'suppliers');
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
    await guild.log(interaction.client, new Card().text(`⛔ <@${supplierId}> hit ${r.strikes} strikes and is banned as a supplier. ${r.pulled} codes pulled from sale, their money is frozen. Reason: ${why}`).payload(), 'suppliers');
  } else {
    const reviews = trust.requeue(supplierId);
    await notifySupplier(interaction.client, supplierId, t('supply.strike_dm', { strikes: r.strikes, max: TR.strikesToBan || 2, why }));
    require('./suppliers').refreshPanel(interaction.client, supplierId);
    await guild.log(interaction.client, new Card().text(`⚠️ Strike ${r.strikes}/${TR.strikesToBan || 2} for <@${supplierId}>: ${why}. Trust removed. Their ${reviews.length ? 'listings are off sale until you review them below' : 'new listings need review'}.`).payload(), 'suppliers');
    for (const rid of reviews) await guild.log(interaction.client, reviewCard(trust.review(rid), trust.review(rid).count), 'actions');
  }
  require('./shop').refreshShop(interaction.client); // their codes just came off the shelf
  return r;
}

// ---------- buyer reports ----------
const mask = (code) => (code.length > 6 ? `…${code.slice(-5)}` : code);

function reportModal(o, codeRows, reveal) {
  const reason = new StringSelectMenuBuilder().setCustomId('reason').setRequired(true).addOptions(
    { label: t('report.reason_wrong'), value: 'wrong_cape', emoji: '🎭' },
    { label: t('report.reason_used'), value: 'already_used', emoji: '🚫' },
    { label: t('report.reason_invalid'), value: 'invalid', emoji: '❌' },
    { label: t('report.reason_other'), value: 'other', emoji: '💬' },
  );
  const which = new StringSelectMenuBuilder().setCustomId('code').setRequired(true).addOptions(
    codeRows.slice(0, 25).map((c, i) => ({ label: `Code ${i + 1} · ${mask(reveal(c))}`.slice(0, 100), value: String(c.id), default: codeRows.length === 1 })),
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

const REASONS = { wrong_cape: 'Wrong cape', already_used: 'Already redeemed', invalid: "Code doesn't work", other: 'Other' };

function reportCard(r) {
  const o = orders.get(r.order_id);
  const s = suppliers.get(r.supplier_id);
  const code = db.prepare('SELECT * FROM codes WHERE id = ?').get(r.code_id);
  const p = products.get(o.product_id);
  const money = db.prepare('SELECT state, amount_cents, release_at FROM ledger WHERE code_id = ?').get(r.code_id);
  const moneyTxt = !money ? 'house stock, no supplier money'
    : money.state === 'released' ? `${usd(money.amount_cents)} already paid into their balance (will be taken back out)`
      : `${usd(money.amount_cents)} ${money.state === 'frozen' ? 'frozen' : 'on hold'}`;
  const hours = Math.round((Date.now() - (o.paid_at || o.created_at)) / 3600000);
  return new Card().text(`### 🚩 Report #${r.id} · order #${o.id}`)
    .text([
      `<@${r.user_id}> says code ${r.code_n} (**${p?.label}**, ${usd(code?.price_cents || 0)}) is: **${REASONS[r.reason] || r.reason}**`,
      `> ${r.note.replace(/\n/g, ' ')}`,
      `Supplier: ${r.supplier_id === 'house' ? 'house stock' : `<@${r.supplier_id}> · ${s?.strikes || 0} strikes · ${s?.trusted ? 'trusted' : 'not trusted'}`}`,
      `Money: ${moneyTxt}`,
      `Reported ${hours}h after delivery · ticket <#${o.channel_id}>`,
      '-# Ask for a screenshot of the redeem page or their capes. Replace and Refund both take the supplier\'s share back and give them a strike.',
    ].join('\n'))
    .row(
      button(`rep:replace:${r.id}`, 'Replace code + strike', ButtonStyle.Success),
      button(`rep:refund:${r.id}`, 'Refund buyer + strike', ButtonStyle.Primary),
      button(`rep:dismiss:${r.id}`, 'Not valid', ButtonStyle.Secondary),
    )
    .payload();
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
  // Already replaced or refunded (an old form left open), or a report on it is still being handled.
  if (code.status !== 'sold') return interaction.reply(note(t('report.code_done')));
  const open = db.prepare(`SELECT id FROM reports WHERE code_id = ? AND status IN ('open', 'handling')`).get(codeId);
  if (open) return interaction.reply(note(t('report.already')));

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const id = trust.addReport({ orderId: o.id, codeN: list.indexOf(code) + 1, codeId, supplierId: code.supplier_id, userId: o.user_id, reason, note: noteTxt });
  funds.holdOrder(o.id); // freeze this order's supplier money while staff look
  await guild.log(interaction.client, reportCard(trust.report(id)), 'actions');
  await notifySupplier(interaction.client, code.supplier_id, t('supply.report_opened', { product: products.get(o.product_id)?.label || 'cape', order: o.id, reason: REASONS[reason] || reason }));
  const role = guild.get('staffRole');
  await interaction.channel?.send({ content: t('report.posted', { staff: role ? `<@&${role}>` : '', id }), allowedMentions: { roles: role ? [role] : [] } }).catch(() => {});
  return interaction.editReply(asEdit(note(t('report.thanks'))));
}

async function sendToBuyer(client, o, card) {
  const ch = o.channel_id && (await client.channels.fetch(o.channel_id).catch(() => null));
  if (ch) await ch.send({ ...card.payload(), allowedMentions: { users: [o.user_id] } }).catch(() => {});
  const u = await client.users.fetch(o.user_id).catch(() => null);
  if (u) await u.send(card.payload()).catch(() => {});
}

async function decideReport(interaction, action, id) {
  const r = trust.report(id);
  // Taken in one step before anything slow, so a second click (or a second staff member) can't run it twice.
  if (!r || !trust.claimReport(id)) return interaction.reply(note('Already handled.'));
  const o = orders.get(r.order_id);
  const by = interaction.user.id;
  const shop = require('./shop');
  await interaction.deferUpdate();
  const done = (txt) => interaction.editReply(asEdit(new Card().text(`${txt} · report #${r.id}, order #${o.id} · by <@${by}>`).payload()));

  // The code was already replaced or refunded through another report: nothing left to do, no second refund or strike.
  const now = db.prepare('SELECT status FROM codes WHERE id = ?').get(r.code_id);
  if (r.code_id && now && now.status !== 'sold') {
    trust.finishReport(id, 'dismissed');
    funds.releaseAfterReport(o.id);
    return done(`❎ Closed: that code was already ${now.status === 'bad' ? 'replaced or refunded' : now.status}, so nothing more is owed`);
  }

  if (action === 'dismiss') {
    trust.finishReport(id, 'dismissed');
    funds.releaseAfterReport(o.id);
    await sendToBuyer(interaction.client, o, new Card().text(t('report.dismissed_buyer', { id: o.id })));
    await notifySupplier(interaction.client, r.supplier_id, t('supply.report_dismissed', { order: o.id }));
    return done('❎ Not valid, money unfrozen');
  }

  let line;
  let earlier = null;
  let badBack = null;
  if (action === 'replace') {
    const res = shop.replaceById(o.id, r.code_id);
    if (res.error && !res.bad) {
      db.prepare(`UPDATE reports SET status = 'open' WHERE id = ? AND status = 'handling'`).run(id);
      return interaction.followUp(note(res.error));
    }
    if (res.error) {
      // No stock to swap in: the code is flagged and the money is back, so refund instead.
      action = 'refund';
      earlier = res.back;
    } else {
      await shop.sendCodesToBuyer(interaction.client, o, { title: t('report.replaced_buyer'), dmLines: [t('order.delivered_code', { n: r.code_n, code: res.code })] });
      line = `🔁 Replaced (${usd(res.back.cents)} taken back from the supplier's ${res.back.from})`;
      if (res.soldTo) await shop.tellSupplierSold(interaction.client, res.soldTo, products.get(o.product_id), o.id);
      badBack = res.back;
    }
  }
  if (action === 'refund') {
    const code = db.prepare('SELECT * FROM codes WHERE id = ?').get(r.code_id);
    let back = earlier || { cents: 0, from: 'none' };
    if (code.status !== 'bad') {
      db.prepare(`UPDATE codes SET status = 'bad' WHERE id = ?`).run(code.id);
      back = trust.clawBack(code.id);
    }
    await sendToBuyer(interaction.client, o, new Card().text(t('report.refund_buyer', { amount: usd(code.price_cents) })));
    await guild.log(interaction.client, new Card().text(`💸 Send <@${o.user_id}> a refund of **${usd(code.price_cents)}** for order #${o.id} from the wallet, in the coin they paid with (${o.coin.toUpperCase()}).`).payload(), 'actions');
    line = `💸 Refund owed: ${usd(code.price_cents)}${back.cents ? ` (${usd(back.cents)} taken back from the supplier's ${back.from})` : ''}`;
    badBack = back;
  }
  trust.finishReport(id, action === 'replace' ? 'replaced' : 'refunded');
  funds.releaseAfterReport(o.id); // the bad code's share is reversed, the rest of the order goes back on its normal hold
  let strikeTxt = '';
  if (r.supplier_id && r.supplier_id !== 'house') {
    await notifySupplier(interaction.client, r.supplier_id, t('supply.report_bad', {
      product: products.get(o.product_id)?.label || 'cape', order: o.id, fix: t(action === 'replace' ? 'supply.report_fix_replaced' : 'supply.report_fix_refunded'),
      back: badBack?.cents ? t('supply.report_taken_back', { amount: usd(badBack.cents), from: badBack.from === 'balance' ? 'balance' : 'money on hold' }) : '',
    }));
    const s = await giveStrike(interaction, r.supplier_id, `${REASONS[r.reason] || r.reason} on order #${o.id}`);
    strikeTxt = s.banned ? ` · supplier banned (${s.strikes} strikes)` : ` · strike ${s.strikes}/${TR.strikesToBan || 2}`;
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
    return interaction.reply(note(`🚫 <@${user.id}> is no longer a supplier (was ${r.was}). ${r.pulled} codes pulled from sale.${r.balance ? ` Their balance of ${usd(r.balance)} is left as is, pay it out by hand if they're owed it.` : ''}${r.channel ? ` They no longer see <#${r.channel}>.` : ''}`));
  }
  if (sub === 'info') {
    const live = trust.liveCount(user.id);
    const reports = db.prepare(`SELECT status, COUNT(*) n FROM reports WHERE supplier_id = ? GROUP BY status`).all(user.id).map((x) => `${x.status} ${x.n}`).join(', ') || 'none';
    return interaction.reply(note([
      `**<@${user.id}>** · ${s.status}${s.frozen ? ' · 🧊 frozen' : ''}`,
      `${s.trusted ? '✅ Trusted' : 'Not trusted'} · ${s.strikes || 0} strikes · ${trust.cleanSales(user.id)} clean sales · ${s.sold_count} sold`,
      `Live codes: ${live} · money on hold ${usd(suppliers.pendingCents(user.id))} · balance ${usd(s.balance_cents)} · hold ${trust.holdHours(user.id)}h`,
      `Reports: ${reports}`,
    ].join('\n')));
  }
  if (sub === 'trust' || sub === 'untrust') {
    trust.setTrusted(user.id, sub === 'trust');
    trust.lockUntrusted(user.id, sub === 'untrust'); // untrusted by staff: automatic promotion stays off until /vet trust
    await guild.log(interaction.client, new Card().text(`${sub === 'trust' ? '✅' : '↩️'} <@${user.id}> ${sub === 'trust' ? 'marked trusted' : 'no longer trusted'} by <@${interaction.user.id}>.`).payload(), 'suppliers');
    await notifySupplier(interaction.client, user.id, t(sub === 'trust' ? 'supply.trusted_note' : 'supply.untrusted_note', { hold: trust.holdHours(user.id) }));
    return interaction.reply(note(sub === 'trust' ? `✅ <@${user.id}> is trusted. Their listings skip review and their money is held ${config.shop.supplierHoldHours}h.` : `↩️ <@${user.id}> is back to new supplier rules.`));
  }
  if (sub === 'strike') {
    const r = await giveStrike(interaction, user.id, interaction.options.getString('reason'));
    return interaction.reply(note(r.banned ? `⛔ Strike ${r.strikes}. <@${user.id}> is now banned.` : `⚠️ Strike ${r.strikes}/${TR.strikesToBan || 2} for <@${user.id}>.`));
  }
  if (sub === 'ban') {
    const pulled = trust.ban(user.id);
    const role = guild.get('supplierRole');
    if (role) await interaction.guild?.members.fetch(user.id).then((m) => m.roles.remove(role)).catch(() => {});
    await guild.log(interaction.client, new Card().text(`⛔ <@${user.id}> banned as a supplier by <@${interaction.user.id}>. ${pulled} codes pulled, money frozen.`).payload(), 'suppliers');
    await notifySupplier(interaction.client, user.id, t('supply.banned_dm'));
    require('./shop').refreshShop(interaction.client);
    return interaction.reply(note(`⛔ Banned. ${pulled} codes pulled from sale and their money is frozen. Use \`/funds unfreeze\` if you need to pay out what they're owed.`));
  }
}

// ---------- buttons and modals ----------
async function handle(interaction) {
  const [scope, action, raw] = interaction.customId.split(':');
  if (scope === 'rep' && action === 'modal') return submitReport(interaction, Number(raw));
  if (!guild.isStaff(interaction.member)) return interaction.reply(note('Staff only.'));
  if (scope === 'rep') return decideReport(interaction, action, Number(raw));
  if (scope === 'vet' && (action === 'ok' || action === 'no')) {
    const r = trust.decideReview(Number(raw), action === 'ok');
    if (!r) return interaction.reply(note('Already handled.'));
    await interaction.deferUpdate(); // pings and logs below can take a few seconds
    const p = products.get(r.product_id);
    const finish = (txt) => interaction.editReply(asEdit(new Card().text(txt).payload()));
    // Approved, but the codes were pulled meanwhile (supplier banned or removed): nothing went on sale.
    if (action === 'ok' && !r.moved) return finish(`⚠️ Listing #${r.id} had nothing left to approve: its codes were pulled (the supplier was banned or removed, or pulled them) · by <@${interaction.user.id}>`);
    if (action === 'ok') require('./prices').note(r.product_id, { uid: r.supplier_id, kind: 'listed', to: r.price_cents, count: r.moved });
    await notifySupplier(interaction.client, r.supplier_id, t(action === 'ok' ? 'supply.review_ok_dm' : 'supply.review_no_dm', { count: r.count, product: p?.label, price: usd(r.price_cents) }));
    require('./shop').refreshShop(interaction.client);
    if (r.supplier_id !== 'house') {
      const sup = require('./suppliers');
      sup.refreshPanel(interaction.client, r.supplier_id);
      // The listing only goes on sale now, so this is when anyone it undercuts hears about it.
      if (action === 'ok') sup.pingUndercut(interaction.client, r.product_id, r.price_cents, r.supplier_id).catch(() => {});
    }
    return finish((`${action === 'ok' ? '✅ Approved' : '❌ Rejected'} listing #${r.id}: ${r.count}x ${p?.label} at ${usd(r.price_cents)} from ${r.supplier_id === 'house' ? 'house stock' : `<@${r.supplier_id}>`} · by <@${interaction.user.id}>`));
  }
}

module.exports = { recheckHeld, gate, afterAdd, holdUnchecked, openReport, submitReport, decideReport, command, handle, reviewCard, reportCard };
