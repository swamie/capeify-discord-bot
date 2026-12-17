// Cape code shop: panel, ordering, payment watching, delivery, vouches.
const { StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, LabelBuilder, MessageFlags } = require('discord.js');
const config = require('../../config.json');
const capes = require('../capes');
const { Card, button, note, usd, usdExact, ButtonStyle, coinById, t, V2, asEdit } = require('../ui');
const { withFee, buyerFee, feePercent } = require('../fees');
const { products, orders, codes, customers, vouches, setting, db, tx, trust, sales } = require('../db');
const guild = require('../guild');
const { notifySupplier } = require('./notify');
const payments = require('../payments');
const { applyTier } = require('./tiers');
const codecheck = require('../codecheck');
const funds = require('./funds');
const prices = require('./prices');

const SHOP = config.shop;
const picks = new Map(); // userId -> { pid, coin, qty }

// ---------- panel ----------
function shopPanel() {
  const stock = products.stock();
  const card = new Card().banner('shop').text(t('shop.title')).text(t('shop.body')).divider().text(t('shop.howitworks')).divider();
  const inStock = stock.filter((p) => p.stock > 0);
  if (inStock.length) {
    // What a buyer pays for one code, fee included. Suppliers see the listed price (before the fee) on their desk.
    card.text([t('shop.stock_header', { fee: feePercent() }), ...inStock.map((p) => t('shop.stock_line', { emoji: p.emoji, name: p.name, price: usdExact(withFee(p.min_price)), stock: p.stock }))].join('\n'));
  } else {
    card.text(t('shop.stock_empty'));
  }
  const menu = new StringSelectMenuBuilder().setCustomId('shop:pick').setPlaceholder(t('shop.select_placeholder'));
  if (inStock.length) {
    menu.addOptions(inStock.slice(0, 25).map((p) => ({ label: p.name.slice(0, 100), value: String(p.id), description: t('shop.select_option', { price: usdExact(withFee(p.min_price)), stock: p.stock }).slice(0, 100), emoji: capes.selectEmoji(p) })));
  } else {
    menu.addOptions({ label: 'Sold out', value: 'none' }).setDisabled(true);
  }
  card.row(menu).text(t('brand.footer'));
  return card;
}

let refreshTimer = null;
/** Re-renders the posted shop panel (debounced) so stock and prices stay live. */
function refreshShop(client) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    await prices.check(client).catch((e) => console.error('price check', e.message));
    await require('./suppliers').refreshChangedPanels(client).catch((e) => console.error('desk refresh', e.message));
    const loc = setting.get('panel.shop');
    if (!loc) return;
    const [chId, msgId] = loc.split(':');
    const ch = await client.channels.fetch(chId).catch(() => null);
    const msg = ch && (await ch.messages.fetch(msgId).catch(() => null));
    if (msg) await msg.edit({ ...asEdit(shopPanel().payload()), attachments: [] }).catch((e) => console.error('shop refresh', e.message));
  }, 3000);
}

/** "Sold out", or "you can't buy your own cape" when the only codes left are this buyer's own listings. */
function noStockText(pid, userId) {
  const any = products.cheapest(pid, 1)[0];
  return t(any ? 'shop.own_only' : 'shop.out_of_stock', { name: products.get(pid)?.label || 'this cape' });
}

/** " <#ticket>" or " (website order)" / " (no ticket)", for staff log lines. */
const whereIs = (o) => (o.channel_id ? ` <#${o.channel_id}>` : o.source === 'web' ? ' (website order)' : ' (no ticket)');

// ---------- choose coin + quantity (ephemeral) ----------
const maxCustom = () => Math.max(SHOP.maxCustomQuantity || 25, SHOP.maxQuantity);

function chooser(userId, pid) {
  const p = products.get(pid);
  const st = picks.get(userId) || {};
  const avail = products.cheapest(pid, maxCustom(), userId); // a supplier never gets their own codes
  if (!p || !avail.length) return note(noStockText(pid, userId));
  if (st.qty > avail.length) st.qty = undefined; // stock dropped below the custom amount
  const feemin = usdExact(Math.round(SHOP.buyerFeeMinUsd * 100));
  const card = new Card().text(t('shop.choose_title', { name: p.label })).text(t('shop.choose_body', { price: usdExact(withFee(avail[0].price_cents)), fee: feePercent(), feemin }));
  const coinMenu = new StringSelectMenuBuilder().setCustomId(`shop:coin:${pid}`).setPlaceholder(t('shop.coin_placeholder'))
    .addOptions(config.coins.map((c) => ({ label: `${c.label} · ${c.name}`, value: c.id, default: st.coin === c.id })));
  const subFor = (n) => avail.slice(0, n).reduce((sum, c) => sum + c.price_cents, 0); // listed prices, before the fee
  const preset = Math.min(SHOP.maxQuantity, avail.length);
  const qtyOpts = [];
  for (let i = 1; i <= preset; i++) {
    qtyOpts.push({ label: t('shop.qty_option', { qty: i, total: usdExact(withFee(subFor(i))) }).slice(0, 100), value: String(i), default: st.qty === i && !st.custom });
  }
  // A typed amount above the presets shows as its own picked option, so "Custom amount" can be picked again to change it.
  if (st.custom && st.qty > preset) {
    qtyOpts.push({ label: t('shop.qty_custom_chosen', { qty: st.qty, total: usdExact(withFee(subFor(st.qty))) }).slice(0, 100), value: String(st.qty), default: true });
  }
  if (avail.length > preset) {
    qtyOpts.push({ label: t('shop.qty_custom').slice(0, 100), description: t('shop.qty_custom_desc', { max: avail.length }).slice(0, 100), value: 'custom', emoji: '✏️' });
  }
  const qtyMenu = new StringSelectMenuBuilder().setCustomId(`shop:qty:${pid}`).setPlaceholder(t('shop.qty_placeholder')).addOptions(qtyOpts);
  const go = button(`shop:go:${pid}`, t('shop.confirm_button'), ButtonStyle.Success).setDisabled(!(st.coin && st.qty));
  card.row(coinMenu).row(qtyMenu);
  // Both picked: the full price, fee included, before they open the order.
  if (st.coin && st.qty) {
    const sub = subFor(st.qty);
    card.text(t('shop.summary', { qty: st.qty, name: p.label, sub: usdExact(sub), fee: usdExact(buyerFee(sub)), pct: feePercent(), feemin, total: usdExact(withFee(sub)), coin: coinById(st.coin)?.label || st.coin }));
  }
  card.row(go);
  return card.payload({ ephemeral: true });
}

function qtyModal(pid, max) {
  return new ModalBuilder().setCustomId(`shop:qtymodal:${pid}`).setTitle(t('shop.qty_modal_title').slice(0, 45)).addLabelComponents(
    new LabelBuilder().setLabel(t('shop.qty_modal_label').slice(0, 45)).setTextInputComponent(
      new TextInputBuilder().setCustomId('qty').setStyle(TextInputStyle.Short).setMinLength(1).setMaxLength(4)
        .setPlaceholder(t('shop.qty_modal_placeholder', { max }).slice(0, 100)).setRequired(true),
    ),
  );
}

// ---------- order card ----------
function orderCard(o, statusKey) {
  const p = products.get(o.product_id);
  const coin = coinById(o.coin);
  const card = new Card().banner('strip-order').text(t('order.title', { id: o.id }))
    .text(t(o.fee_cents ? 'order.summary_fee' : 'order.summary', { qty: o.quantity, product: p?.label, price: usdExact(o.total_cents - (o.fee_cents || 0)), fee: usdExact(o.fee_cents || 0), pct: feePercent(), total: usdExact(o.total_cents), coin: coin?.label }));
  if (o.status === 'pending') {
    card.divider().text(t('order.pay_header')).text(t('order.pay_body', { amount: o.pay_amount, coin: coin?.label, address: o.pay_address, network: t(`order.network_${coin?.kind || 'utxo'}`, { name: coin?.name }) }));
    if (o.provider === 'wallet' && o.last_status !== 'check_hold') card.image(payments.providers.wallet.qrFile(o.id), 'pay-qr.png').text(t('order.qr_note'));
    if (o.pay_url) card.text(t('order.pay_link', { link: o.pay_url }));
    if (o.pay_seen_at) card.text(t('order.timer_stopped'));
    else card.text(t(o.provider === 'manual' ? 'order.manual_note' : 'order.pay_note', { expires: `<t:${Math.floor(o.expires_at / 1000)}:R>` }));
  }
  card.divider().text(`**${t(statusKey)}**`);
  const btns = [];
  if (o.status === 'pending') {
    if (o.pay_address) card.row(
      button(`order:copyaddr:${o.id}`, t('order.copy_address_button'), ButtonStyle.Primary, '📋'),
      button(`order:copyamt:${o.id}`, t('order.copy_amount_button'), ButtonStyle.Primary, '📋'),
    );
    if (!o.pay_seen_at) btns.push(button(`order:cancel:${o.id}`, t('order.cancel_button'), ButtonStyle.Secondary));
    btns.push(button(`order:problem:${o.id}`, t('order.problem_button'), ButtonStyle.Danger));
    if (o.provider === 'manual') btns.push(button(`order:paid:${o.id}`, t('order.markpaid_button'), ButtonStyle.Success));
  } else if (o.status === 'expired' || o.status === 'cancelled') {
    btns.push(button(`order:close:${o.id}`, t('order.close_button'), ButtonStyle.Secondary));
  }
  if (btns.length) card.row(...btns);
  return card;
}

async function editOrderCard(client, o, statusKey) {
  if (!o.channel_id || !o.message_id) return;
  const ch = await client.channels.fetch(o.channel_id).catch(() => null);
  const msg = ch && (await ch.messages.fetch(o.message_id).catch(() => null));
  if (msg) await msg.edit({ ...asEdit(orderCard(o, statusKey).payload()), attachments: [] }).catch((e) => console.error('order edit', e.message));
}

// ---------- open an order ----------
const SETUP_GRACE_MS = 3 * 60000; // checking codes can take a while (one Microsoft check every few seconds)

/**
 * The buyer's open order, if it's really still open.
 * - No ticket yet and less than 3 minutes old: still being set up, returns { setup: true }.
 * - No ticket and older (bot restarted or crashed mid setup): cancelled, codes back on the shelf.
 * - Ticket channel deleted: marked expired so the codes go back, but a late payment is still caught.
 */
async function liveOpenOrder(client, userId) {
  const open = orders.openFor(userId);
  if (!open) return null;
  if (!open.channel_id) {
    if (Date.now() - open.created_at < SETUP_GRACE_MS) return { ...open, setup: true };
    if (orders.release(open.id, 'cancelled', { unpaid: true })) { refreshShop(client); return null; }
    return { ...orders.get(open.id), held: true }; // a payment came in meanwhile: it waits for staff
  }
  const ch = await client.channels.fetch(open.channel_id).catch((e) => (e?.code === 10003 ? 'gone' : null));
  if (ch === 'gone' && open.pay_seen_at) {
    // Money is on the way: keep the codes held and let staff decide. Logged once.
    const k = `ticketgone.${open.id}`;
    if (!setting.get(k)) {
      setting.set(k, '1');
      await guild.log(client, new Card().text(`⚠️ Order #${open.id}'s ticket was deleted but a payment was already seen, so its codes are still held. Use \`/order deliver\` or \`/order cancel\`. Buyer <@${open.user_id}>`).payload(), 'actions');
    }
    return { ...open, held: true };
  }
  if (ch === 'gone') {
    if (!orders.release(open.id, 'expired', { unpaid: true })) return { ...orders.get(open.id), held: true }; // paid meanwhile: staff sort it
    await guild.log(client, new Card().text(`🧹 Order #${open.id}'s ticket was deleted while it was still open, so it was closed and its codes went back on sale.`).payload(), 'orders');
    refreshShop(client);
    return null;
  }
  return open;
}

/** Cancels pending orders that never got a ticket (eg the bot restarted while setting one up). Run at start. */
function clearHalfOpened(client) {
  const stuck = orders.halfOpened(Date.now() - SETUP_GRACE_MS);
  for (const o of stuck) orders.release(o.id, 'cancelled', { unpaid: true });
  if (stuck.length) {
    console.log(`Cleared ${stuck.length} order(s) that never got a ticket: ${stuck.map((o) => `#${o.id}`).join(', ')}`);
    refreshShop(client);
  }
  return stuck.length;
}

const opening = new Set(); // buyers whose Open order is being worked on (a double click waits for the first)
async function openOrder(interaction, pid) {
  const uid = interaction.user.id;
  if (opening.has(uid)) return interaction.reply(note(t('shop.order_setting_up')));
  opening.add(uid);
  try {
    return await openOrderNow(interaction, pid);
  } finally {
    opening.delete(uid);
  }
}

async function openOrderNow(interaction, pid) {
  const st = picks.get(interaction.user.id);
  // The coin and amount were picked for another cape (a second picker is open): show this cape's picker again.
  if (st && st.pid !== pid) {
    picks.set(interaction.user.id, { pid });
    return interaction.update(asEdit(chooser(interaction.user.id, pid)));
  }
  if (!st?.coin || !st?.qty || st.qty > maxCustom()) return interaction.reply(note(t('common.error')));
  if (!guild.ready()) return interaction.reply(note(t('common.not_setup')));
  const open = await liveOpenOrder(interaction.client, interaction.user.id);
  if (open?.setup) return interaction.reply(note(t('shop.order_setting_up')));
  if (open?.held) return interaction.reply(note(t('shop.order_held', { id: open.id })));
  if (open) {
    return interaction.reply({
      ...new Card().text(t('shop.pending_order', { channel: `<#${open.channel_id}>` }))
        .row(button(`order:cancel:${open.id}`, t('order.cancel_button'), ButtonStyle.Secondary)).payload({ ephemeral: true }),
    });
  }

  // Answer straight away: checking codes and making the payment can take a few seconds.
  await interaction.update(asEdit(note(t('shop.generating'))));
  const coin = coinById(st.coin);
  const provider = payments.active();
  let o = orders.reserve(interaction.user.id, pid, st.qty, coin.id, SHOP.reserveMinutes);
  if (!o && orders.openFor(interaction.user.id)) return interaction.editReply(asEdit(note(t('shop.order_setting_up'))));
  if (!o) return interaction.editReply(asEdit(note(noStockText(pid, interaction.user.id))));

  // Check 1 of 2: make sure the codes are good before the buyer pays.
  let first;
  try {
    first = await screenOrder(interaction.client, o, true);
  } catch (e) {
    console.error('openOrder check', e);
    first = { ok: false };
  }
  if (!first.ok) {
    orders.release(o.id, 'cancelled');
    picks.delete(interaction.user.id);
    refreshShop(interaction.client);
    return interaction.editReply(asEdit(note(t('shop.out_of_stock'))));
  }
  o = orders.get(o.id);

  let channel;
  try {
    channel = await guild.openTicket(interaction.guild, `order-${o.id}-${interaction.user.username}`, [interaction.user.id]);
    const pay = await provider.create(o, coin);
    orders.update(o.id, { provider: provider.name, payment_id: pay.paymentId, pay_address: pay.address, pay_amount: pay.amount, pay_url: pay.url, channel_id: channel.id });
    const fresh = orders.get(o.id);
    const msg = await channel.send(orderCard(fresh, 'order.status_waiting').payload());
    orders.update(o.id, { message_id: msg.id, last_status: 'waiting' });
    await channel.send({ content: `<@${interaction.user.id}>`, allowedMentions: { users: [interaction.user.id] } });
  } catch (e) {
    console.error('openOrder', e);
    orders.release(o.id, 'cancelled');
    if (channel) await channel.delete().catch(() => {});
    picks.delete(interaction.user.id);
    return interaction.editReply(asEdit(note(t('common.error'))));
  }
  picks.delete(interaction.user.id);
  refreshShop(interaction.client);
  return interaction.editReply(asEdit(note(t('shop.order_opened', { channel: `<#${channel.id}>` }))));
}

// ---------- delivery ----------
// Codes are only ever shown to the buyer: in their DMs and behind the buyer-only Reveal button.
// The ticket (and so staff and transcripts) never has them. The database keeps which codes went out
// (codes.order_id, status 'sold'); look them up on the server with scripts/order-codes.js.
const revealButton = (o) => button(`order:reveal:${o.id}`, t('order.reveal_button'), ButtonStyle.Primary, '🔒');

// How codes reach the buyer, set live with /setup delivery:
//   both   (default) DM + Reveal button in the ticket
//   ticket  Reveal button only, nothing DMed
//   dm      DM only. If their DMs are closed, the ticket gets a Reveal button instead.
const DELIVERY_MODES = ['both', 'ticket', 'dm'];
const deliveryMode = () => (DELIVERY_MODES.includes(setting.get('delivery.mode')) ? setting.get('delivery.mode') : 'both');

/** Sends codes the way the delivery mode says. Returns what the ticket should show. */
async function sendPrivately(client, o, dmCard) {
  const mode = deliveryMode();
  let dmOk = false;
  if (mode !== 'ticket') {
    const user = await client.users.fetch(o.user_id).catch(() => null);
    dmOk = Boolean(user && (await user.send(dmCard.payload()).then(() => true).catch(() => false)));
  }
  if (mode === 'ticket') return { mode, dmOk, reveal: true, noteKey: 'order.delivered_ticket_only' };
  if (!dmOk) return { mode, dmOk, reveal: true, noteKey: 'order.delivered_dm_closed' };
  if (mode === 'dm') return { mode, dmOk, reveal: false, noteKey: 'order.delivered_dm_only' };
  return { mode, dmOk, reveal: true, noteKey: 'order.delivered_dm_ok' };
}

/** The ticket's delivery card. No codes in it. */
function deliveredCard(o, how = { reveal: true, noteKey: 'order.delivered_dm_ok' }) {
  const card = new Card().banner('strip-delivered').text(t('order.delivered_title'))
    .text(t('order.delivered_body', { user: `<@${o.user_id}>`, id: o.id, qty_word: o.quantity === 1 ? 'code is' : `${o.quantity} codes are` }))
    .text(t(how.noteKey))
    .divider().text(t('order.delivered_footer'));
  if (how.reveal) card.row(revealButton(o));
  return card.row(
      button(`order:vouch:${o.id}`, t('order.vouch_button'), ButtonStyle.Success, '⭐'),
      button(`order:problem:${o.id}`, t('order.report_button'), ButtonStyle.Danger, '🚩'),
      button(`order:close:${o.id}`, t('order.close_button'), ButtonStyle.Secondary),
    );
}

/** The buyer's codes for an order, numbered the way they first saw them. Replaced ones are marked. */
function codeLines(orderId) {
  return orderCodes(orderId).map((c, i) => (c.status === 'sold'
    ? t('order.delivered_code', { n: i + 1, code: codes.reveal(c) })
    : t('order.replaced_code', { n: i + 1 })));
}

/** DMs codes to the buyer and posts a code-free note with the Reveal button in the ticket. */
async function sendCodesToBuyer(client, o, { title, dmLines }) {
  const how = await sendPrivately(client, o, new Card().text(title).text(dmLines.join('\n')).text(t('order.delivered_footer')));
  const ch = o.channel_id && (await client.channels.fetch(o.channel_id).catch(() => null));
  if (ch) {
    const card = new Card().text(title).text(t(how.noteKey));
    if (how.reveal) card.row(revealButton(o));
    await ch.send({ ...card.payload(), allowedMentions: { users: [o.user_id] } }).catch((e) => console.error('codes note', e.message));
  }
  return how.dmOk;
}

// ---------- code checks ----------
/**
 * Checks an order's codes and swaps out any that fail for the next cheapest one.
 * reprice: true before payment. Returns { ok, unknown, short }.
 */
async function screenOrder(client, o, reprice) {
  for (let round = 0; round < 5; round++) {
    const res = await codecheck.checkOrder(o.id);
    if (!res.bad.length) return { ok: true, unknown: res.unknown };
    for (const b of res.bad) {
      const replacement = orders.swapBad(o.id, b.row.id, reprice, b.why === 'live' ? 'bad' : 'removed');
      // Delivered (staff Force) or cancelled while the check ran: the result no longer applies.
      if (replacement?.stale) return { ok: false, stale: true, unknown: [] };
      const why = b.why === 'live' ? (b.detail || 'used or invalid') : 'record no longer valid';
      await guild.log(client, new Card().text(`🚫 Code #${b.row.id} on order #${o.id} failed the ${reprice ? 'first' : 'second'} check (${why}). Supplier <@${b.row.supplier_id}>. ${replacement ? 'Swapped for the next cheapest code.' : 'No stock left to swap in.'}`).payload(), 'orders');
      if (b.why === 'live') {
        await notifySupplier(client, b.row.supplier_id, t('supply.code_failed_check', { product: products.get(b.row.product_id)?.label || 'cape', why }));
        require('./suppliers').refreshPanel(client, b.row.supplier_id);
      }
      if (!replacement) return { ok: false, short: true, unknown: [] };
    }
  }
  return { ok: false, short: false, unknown: [] };
}

/** Puts a paid order on hold for staff when the second check can't pass. Pings staff once. */
async function holdForStaff(client, o, reason) {
  if (o.last_status === 'check_hold') return;
  orders.update(o.id, { last_status: 'check_hold', pay_seen_at: o.pay_seen_at || Date.now() });
  await editOrderCard(client, orders.get(o.id), 'order.status_check_hold');
  const ch = o.channel_id && (await client.channels.fetch(o.channel_id).catch(() => null));
  const role = guild.get('staffRole');
  if (ch) {
    await ch.send({
      ...new Card().text(t('order.check_hold_staff', { staff: role ? `<@&${role}>` : '', id: o.id, reason }))
        .row(button(`order:force:${o.id}`, t('order.force_button'), ButtonStyle.Danger)).payload(),
      allowedMentions: { roles: role ? [role] : [] },
    }).catch((e) => console.error('hold', e.message));
  }
  // No ticket to put the Force button in (website order, or the ticket was deleted): it goes on the staff card instead.
  const card = new Card().text(`⏸️ Order #${o.id} is paid but on hold: ${reason}.${whereIs(o)}`);
  if (!ch) card.row(button(`order:force:${o.id}`, t('order.force_button'), ButtonStyle.Danger));
  await guild.log(client, card.payload(), 'actions');
}

const NO_STOCK = 'a code failed the check and there is no stock to swap in at the price they paid';
/**
 * Sends a paid order's codes. Returns 'delivered', 'held' (waiting on staff), 'short' (missing codes, no stock to fill),
 * or 'done' (already delivered or gone).
 */
async function deliver(client, orderId, { force = false } = {}) {
  const pre = orders.get(orderId);
  if (!pre || pre.status === 'delivered') return 'done';
  // A code failed after payment earlier: fill the order back up first (as stock allows).
  if (!orders.topUp(orderId)) {
    await holdForStaff(client, orders.get(orderId), NO_STOCK);
    return 'short';
  }
  // Check 2 of 2: payment is in, check every code again right before it goes out.
  if (!force) {
    const second = await screenOrder(client, pre, false);
    if (second.stale) return 'done';
    if (!second.ok) { await holdForStaff(client, orders.get(orderId), second.short ? NO_STOCK : 'codes kept failing the check'); return 'held'; }
    if (second.unknown.length) { await holdForStaff(client, orders.get(orderId), "the code checker didn't answer"); return 'held'; }
  }
  const res = orders.fulfill(orderId);
  if (!res) return 'done';
  const o = res.order;
  if (res.short) {
    await holdForStaff(client, o, NO_STOCK);
    return 'short';
  }
  const ch = o.channel_id && (await client.channels.fetch(o.channel_id).catch(() => null));
  const p = products.get(o.product_id);
  if (o.source === 'web') {
    // Website order: the codes show only on the buyer's private order page. Nothing is sent anywhere.
    await dmSupplierShares(client, res.shares, p, o.id);
    const mailed = await require('../store/email').sendCodes(o.id).catch((e) => {
      console.error(`order #${o.id} email:`, e.message);
      return false;
    });
    await guild.log(client, new Card().text(`✅ Delivered website order #${o.id} · ${o.quantity}x ${p?.label} · ${usdExact(o.total_cents)} · codes on the buyer's private order page${mailed ? ' and emailed' : ''}`).payload(), 'orders');
    refreshShop(client);
    return 'delivered';
  }
  const lines = res.codes.map((c, i) => t('order.delivered_code', { n: i + 1, code: codes.reveal(c) }));
  await editOrderCard(client, o, 'order.status_paid');

  // Codes go to the buyer's DMs only. The ticket gets a code-free card with a buyer-only Reveal button.
  const how = await sendPrivately(client, o, new Card().text(t('order.dm_intro', { id: o.id })).text(lines.join('\n')).text(t('order.delivered_footer')));
  if (ch) await ch.send({ ...deliveredCard(o, how).payload(), allowedMentions: { users: [o.user_id] } }).catch((e) => console.error('deliver', e.message));

  await dmSupplierShares(client, res.shares, p, o.id);

  if (ch?.guild) await applyTier(ch.guild, o.user_id).catch((e) => console.error('tier', e.message));
  await guild.log(client, new Card().text(`✅ Delivered order #${o.id} to <@${o.user_id}> · ${o.quantity}x ${p?.label} · ${usdExact(o.total_cents)} · codes sent privately (${how.dmOk ? 'DM' : 'no DM'}${how.reveal ? ' + reveal button' : ''})`).payload(), 'orders');
  refreshShop(client);
  return 'delivered';
}

/** One ping per supplier per order, however many of their codes were in it. */
async function dmSupplierShares(client, shares, p, orderId) {
  const by = new Map();
  for (const s of shares) {
    const g = by.get(s.supplierId) || { ...s, price: 0, share: 0, count: 0 };
    g.price += s.price;
    g.share += s.share;
    g.count++;
    by.set(s.supplierId, g);
  }
  for (const g of by.values()) await tellSupplierSold(client, g, p, orderId);
}

/** Pings the supplier in their desk that their code(s) sold, and redraws their desk. */
async function tellSupplierSold(client, s, p, orderId) {
  const vars = { product: p?.label || 'cape', price: usd(s.price), share: usd(s.share), hold: s.hold, order: orderId, count: s.count || 1 };
  const many = (s.count || 1) > 1;
  await notifySupplier(client, s.supplierId, t(s.hold > 0 ? (many ? 'supply.sold_many' : 'supply.sold_dm') : (many ? 'supply.sold_many_now' : 'supply.sold_now'), vars));
  await require('./suppliers').refreshPanel(client, s.supplierId);
}

// ---------- background jobs ----------
/** Tells the buyer in their ticket the first time their payment shows up (once per order, plus once if it's short). */
async function paymentSeenNote(client, o, status) {
  const key = `paynote.${o.id}.${status === 'partial' ? 'partial' : 'seen'}`;
  if (setting.get(key)) return;
  setting.set(key, '1');
  // Staff hear about a part payment even when there's no ticket to tell the buyer in.
  if (status === 'partial') {
    await guild.log(client, new Card().text(`⚠️ Order #${o.id} is only part paid. The timer is stopped and its codes are held until it's sorted: the buyer can send the rest, or use \`/order deliver\` or \`/order cancel\`.${whereIs(o)}`).payload(), 'actions');
  }
  const ch = o.channel_id && (await client.channels.fetch(o.channel_id).catch(() => null));
  if (!ch) return;
  const coin = coinById(o.coin);
  const text = t(status === 'partial' ? 'order.payment_partial_msg' : 'order.payment_seen_msg', { user: `<@${o.user_id}>`, id: o.id, coin: coin?.label || o.coin });
  await ch.send({ ...new Card().text(text).payload(), allowedMentions: { users: [o.user_id] } }).catch((e) => console.error('payment note', e.message));
}


const STATUS_KEY = { waiting: 'order.status_waiting', confirming: 'order.status_confirming', partial: 'order.status_partial' };
let polling = false;
const lastLook = new Map(); // order id -> when an ended (expired/cancelled) order was last checked
const ENDED_EVERY_MS = 2 * 60000;
const holdRetry = new Map(); // order id -> last automatic retry of an order held for staff
const HOLD_RETRY_MS = 10 * 60000;
async function pollPayments(client) {
  if (polling) return;
  polling = true;
  try {
    for (const snap of orders.watchable()) {
      const prov = payments.providers[snap.provider];
      if (!prov || snap.provider === 'manual') continue;
      // Ended orders are still watched for a day in case the money comes late, but only every couple of minutes.
      if (snap.status === 'expired' || snap.status === 'cancelled') {
        if (Date.now() - (lastLook.get(snap.id) || 0) < ENDED_EVERY_MS) continue;
        lastLook.set(snap.id, Date.now());
      }
      let status;
      try {
        status = await prov.check(snap);
      } catch (e) {
        console.error(`check #${snap.id}`, e.message);
        continue;
      }
      // The lookups above take time and staff or the buyer may have acted meanwhile: work from the order as it is now.
      let o = orders.get(snap.id);
      if (!o || !['pending', 'expired', 'cancelled'].includes(o.status)) continue;
      const ended = o.status !== 'pending';
      const seen = status === 'confirming' || status === 'partial' || status === 'paid';
      if (seen && !o.pay_seen_at) {
        // Payment spotted: stop the 30 minute timer for good. The order only ends by delivery or staff.
        if (o.status === 'cancelled') {
          await guild.log(client, new Card().text(`⚠️ Order #${o.id} was cancelled, but a payment for it just showed up. The bot will deliver it if there's stock at the price they paid. <@${o.user_id}>${whereIs(o)}`).payload(), 'actions');
        }
        if (ended && status !== 'paid') {
          // Seen after the order ended: grab codes again if there's stock (paid orders handle this below).
          if (!orders.rereserve(o.id)) {
            const k = `latepay.${o.id}`;
            if (!setting.get(k)) {
              setting.set(k, '1');
              await guild.log(client, new Card().text(`⚠️ Order #${o.id} got a payment after it ${o.status === 'cancelled' ? 'was cancelled' : 'expired'} and there's no stock to hold for it at the price they paid. Refund or deliver by hand when it confirms. <@${o.user_id}>${whereIs(o)}`).payload(), 'actions');
            }
            continue;
          }
        }
        orders.update(o.id, { pay_seen_at: Date.now() });
        o = orders.get(o.id);
      }
      if (status === 'paid') {
        if (o.status !== 'pending' && !orders.rereserve(o.id)) {
          db.prepare(`UPDATE orders SET status = 'paid_no_stock' WHERE id = ? AND status IN ('expired', 'cancelled')`).run(o.id);
          await guild.log(client, new Card().text(`⚠️ Order #${o.id} was paid after it ${o.status === 'cancelled' ? 'was cancelled' : 'expired'} and there's no stock left at the price they paid. Refund or deliver by hand. <@${o.user_id}>${whereIs(o)}`).payload(), 'actions');
          continue;
        }
        // Held for staff: try again now and then (stock may come back, the checker may answer), not on every poll.
        if (o.last_status === 'check_hold') {
          if (Date.now() - (holdRetry.get(o.id) || 0) < HOLD_RETRY_MS) continue;
          holdRetry.set(o.id, Date.now());
        }
        await deliver(client, o.id);
      } else if (o.status === 'pending' && (status === 'expired' || status === 'failed')) {
        await expire(client, o);
      } else if (o.status === 'pending' && status !== o.last_status && STATUS_KEY[status] && o.last_status !== 'check_hold') {
        orders.update(o.id, { last_status: status });
        await editOrderCard(client, orders.get(o.id), STATUS_KEY[status]);
        if (status === 'confirming' || status === 'partial') await paymentSeenNote(client, o, status);
      }
    }
    await reportStrays(client);
  } finally {
    polling = false;
  }
}

/** Money that came into the shared ETH/token/SOL address and matches no order: tell staff once per transaction. */
let lastStrayLook = 0;
async function reportStrays(client) {
  const prov = payments.providers.wallet;
  if (!prov?.strays || Date.now() - lastStrayLook < ENDED_EVERY_MS) return;
  lastStrayLook = Date.now();
  let found = [];
  try { found = await prov.strays(); } catch (e) { return console.warn('stray payments:', e.message); }
  for (const x of found) {
    const near = x.closest ? ` The closest order is #${x.closest.id} (<@${x.closest.user_id}>, ${x.closest.status}), which expected ${x.closestAmount} ${x.coin.label}. If it's theirs, \`/order deliver id:${x.closest.id}\`.` : '';
    await guild.log(client, new Card().text(`❓ ${x.amount} ${x.coin.label} came into the shop wallet but doesn't match any order's amount, so nothing was delivered. Transaction: \`${x.tx}\`.${near}`).payload(), 'actions');
  }
}

async function expire(client, o) {
  // The list was read a while ago: only if it's still open with no payment seen (else the poller has it).
  if (!orders.release(o.id, 'expired', { unpaid: true })) return;
  await editOrderCard(client, orders.get(o.id), 'order.status_expired');
  refreshShop(client);
}

async function expireOrders(client) {
  for (const o of orders.expired()) await expire(client, o);
}

// ---------- vouch ----------
function vouchCard(v) {
  return new Card().banner('strip-vouch')
    .section([
      t('vouch.card_header', { brand: t('brand.name'), number: v.number }),
      t('vouch.card_amount', { amount: usdExact(v.amount), qty: v.qty, product: v.product }),
      t('vouch.card_user', { mention: `<@${v.userId}>`, username: v.username }),
    ].join('\n'), v.avatar)
    .divider()
    .text(t('vouch.card_comment', { comment: v.comment.replace(/\n/g, ' ') }))
    .text(t('vouch.card_footer', { date: `<t:${Math.floor(v.when / 1000)}:D>` }));
}

function vouchModal(orderId) {
  return new ModalBuilder().setCustomId(`vouch:modal:${orderId}`).setTitle(t('vouch.modal_title').slice(0, 45)).addLabelComponents(
    new LabelBuilder().setLabel(t('vouch.modal_label').slice(0, 45)).setTextInputComponent(
      new TextInputBuilder().setCustomId('comment').setStyle(TextInputStyle.Short).setMaxLength(120).setPlaceholder(t('vouch.modal_placeholder').slice(0, 100)).setRequired(true),
    ),
  );
}

async function postVouch(interaction, orderId, comment) {
  const o = orders.get(orderId);
  if (!o || o.user_id !== interaction.user.id) return interaction.reply(note(t('order.not_yours')));
  if (o.vouched) return interaction.reply(note(t('vouch.already')));
  const chId = guild.get('vouches');
  const ch = chId && (await interaction.client.channels.fetch(chId).catch(() => null));
  if (!ch) return interaction.reply(note(t('common.not_setup')));
  if (!db.prepare('UPDATE orders SET vouched = 1 WHERE id = ? AND COALESCE(vouched, 0) = 0').run(o.id).changes) return interaction.reply(note(t('vouch.already')));
  const number = vouches.add(o.id, o.user_id, o.total_cents, comment);
  const p = products.get(o.product_id);
  const u = interaction.user;
  const card = vouchCard({ number, amount: o.total_cents, qty: o.quantity, product: p?.label, userId: u.id, username: u.username, avatar: u.displayAvatarURL({ extension: 'png', size: 256 }), comment, when: Date.now() });
  const msg = await ch.send(card.payload());
  vouches.setMessage(number, msg.id);
  return interaction.reply(note(t('vouch.thanks', { channel: `<#${ch.id}>` })));
}

// ---------- staff: replace a bad code ----------
/** Codes on a delivered order, numbered the way the buyer saw them (1, 2, ...). */
const orderCodes = (orderId) => db.prepare(`SELECT * FROM codes WHERE order_id = ? AND status IN ('sold', 'bad') ORDER BY sold_at, id`).all(orderId);

function replaceCode(orderId, n) {
  const row = orderCodes(orderId)[n - 1];
  if (!row) return { error: 'No code with that number on this order.' };
  return replaceById(orderId, row.id);
}

/** Flags a sold code bad, takes the supplier's share back and sells the next cheapest code in its place. */
function replaceById(orderId, codeId) {
  return tx(() => {
    const o = orders.get(orderId);
    if (!o) return { error: 'No order with that number.' };
    const bad = db.prepare('SELECT * FROM codes WHERE id = ? AND order_id = ?').get(codeId, orderId);
    if (!bad) return { error: 'That code is not on this order.' };
    if (bad.status === 'bad') return { error: 'That code was already replaced.' };
    db.prepare(`UPDATE codes SET status = 'bad' WHERE id = ?`).run(bad.id);
    const back = trust.clawBack(bad.id);
    const clawed = back.cents > 0;
    // Never replace a bad code with another one from the same supplier.
    // Never from the same supplier, never the buyer's own listing, and never pricier than the bad code (the house would
    // pay the supplier more than the buyer paid). Nothing fits: it falls through to a refund.
    const next = db.prepare(`SELECT id FROM codes WHERE product_id = ? AND status = 'available' AND supplier_id NOT IN (?, ?) AND price_cents <= ?
      ORDER BY price_cents ASC, id ASC LIMIT 1`).get(o.product_id, bad.supplier_id, o.user_id, bad.price_cents);
    if (!next) return { error: 'Marked bad, but there is no other code at the same price or less to replace it with.', clawed, back, supplier: bad.supplier_id, bad };
    db.prepare(`UPDATE codes SET status = 'sold', order_id = ?, sold_at = ? WHERE id = ?`).run(orderId, Date.now(), next.id);
    const row = db.prepare('SELECT * FROM codes WHERE id = ?').get(next.id);
    let soldTo = null;
    if (row.supplier_id !== 'house') {
      const share = Math.floor((row.price_cents * (100 - SHOP.houseCutPercent)) / 100);
      db.prepare(`INSERT INTO ledger (supplier_id, order_id, code_id, amount_cents, release_at) VALUES (?, ?, ?, ?, ?)`).run(row.supplier_id, orderId, row.id, share, Date.now() + trust.holdHours(row.supplier_id) * 3600000);
      soldTo = { supplierId: row.supplier_id, price: row.price_cents, share, hold: trust.holdHours(row.supplier_id) };
    }
    sales.record(row, o, soldTo?.share ?? 0, true);
    return { code: codes.reveal(row), clawed, back, supplier: bad.supplier_id, bad, order: o, soldTo };
  });
}

// ---------- interaction router ----------
async function handle(interaction) {
  const id = interaction.customId;
  const uid = interaction.user.id;

  if (id === 'shop:pick') {
    const pid = Number(interaction.values[0]);
    picks.set(uid, { pid });
    return interaction.reply(chooser(uid, pid));
  }
  if (id.startsWith('shop:coin:') || id.startsWith('shop:qty:')) {
    const pid = Number(id.split(':')[2]);
    const st = picks.get(uid)?.pid === pid ? picks.get(uid) : { pid };
    picks.set(uid, st);
    if (id.startsWith('shop:coin:')) st.coin = interaction.values[0];
    else if (interaction.values[0] === 'custom') {
      const max = products.cheapest(pid, maxCustom(), uid).length;
      if (!max) return interaction.update(asEdit(note(noStockText(pid, uid))));
      return interaction.showModal(qtyModal(pid, max));
    } else {
      st.qty = Number(interaction.values[0]);
      st.custom = st.qty > SHOP.maxQuantity;
    }
    return interaction.update(asEdit(chooser(uid, pid)));
  }
  if (id.startsWith('shop:qtymodal:')) {
    const pid = Number(id.split(':')[2]);
    const max = products.cheapest(pid, maxCustom(), uid).length;
    const raw = interaction.fields.getTextInputValue('qty').trim();
    const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!max) return interaction.reply(note(noStockText(pid, uid)));
    if (!(n >= 1 && n <= max)) return interaction.reply(note(t('shop.qty_bad', { max })));
    const st = picks.get(uid)?.pid === pid ? picks.get(uid) : { pid };
    st.qty = n;
    st.custom = n > SHOP.maxQuantity;
    picks.set(uid, st);
    if (interaction.isFromMessage?.()) return interaction.update(asEdit(chooser(uid, pid)));
    return interaction.reply(chooser(uid, pid));
  }
  if (id.startsWith('shop:go:')) return openOrder(interaction, Number(id.split(':')[2]));

  const [scope, action, raw] = id.split(':');
  if (scope === 'order') {
    const o = orders.get(Number(raw));
    if (!o) return interaction.reply(note(t('common.error')));
    const staff = guild.isStaff(interaction.member);
    const owner = o.user_id === uid;
    // Codes are for the buyer's eyes only, staff included.
    if (action === 'reveal') {
      if (!owner) return interaction.reply(note(t('order.reveal_not_yours')));
      const lines = codeLines(o.id);
      if (!lines.length) return interaction.reply(note(t('common.error')));
      return interaction.reply(new Card().text(t('order.reveal_title', { id: o.id })).text(lines.join('\n')).text(t('order.delivered_footer')).payload({ ephemeral: true }));
    }
    if (!owner && !staff) return interaction.reply(note(t('order.not_yours')));

    // Copy buttons: plain text reply so it can be long-pressed / selected and copied on any device.
    if (action === 'copyaddr' || action === 'copyamt') {
      const value = action === 'copyaddr' ? o.pay_address : o.pay_amount;
      return interaction.reply({ content: value || '-', flags: MessageFlags.Ephemeral });
    }
    if (action === 'cancel' && o.status === 'pending' && o.pay_seen_at) return interaction.reply(note(t('order.cancel_after_payment')));
    if (action === 'cancel' && o.status === 'pending') {
      // A payment may have been spotted since this button was drawn: then it can't be cancelled any more.
      if (!orders.release(o.id, 'cancelled', { unpaid: true })) return interaction.reply(note(t('order.cancel_after_payment')));
      // Pressed on the "you already have an open order" note, not the ticket: answer there.
      if (interaction.message?.id !== o.message_id) {
        await interaction.update(asEdit(note(t('shop.order_cancelled_note', { id: o.id }))));
        await editOrderCard(interaction.client, orders.get(o.id), 'order.status_cancelled');
        refreshShop(interaction.client);
        return;
      }
      await interaction.deferUpdate();
      await editOrderCard(interaction.client, orders.get(o.id), 'order.status_cancelled');
      refreshShop(interaction.client);
      return;
    }
    if (action === 'paid') {
      if (!staff) return interaction.reply(note(t('common.no_permission')));
      await interaction.deferUpdate();
      return deliver(interaction.client, o.id);
    }
    if (action === 'force') {
      if (!staff) return interaction.reply(note(t('common.no_permission')));
      if (o.status === 'delivered') return interaction.reply(note(t('order.already_delivered')));
      await interaction.deferUpdate();
      const r = await deliver(interaction.client, o.id, { force: true });
      if (r === 'short') return interaction.followUp(note(t('order.force_short', { id: o.id })));
      return;
    }
    if (action === 'problem') {
      // Buyer on a delivered order: report form (wrong cape, used, invalid). Freezes the supplier's money.
      if (o.status === 'delivered' && owner) return require('./trust').openReport(interaction, o);
      const role = guild.get('staffRole');
      await interaction.reply(note(t('order.problem_sent')));
      const ping = { content: t('order.problem_staff', { staff: role ? `<@&${role}>` : '', user: `<@${o.user_id}>`, id: o.id }), allowedMentions: { roles: role ? [role] : [], users: [o.user_id] } };
      if (o.status !== 'delivered') return interaction.channel.send(ping);
      // Deal may have gone wrong: freeze the supplier's money on this order until staff look at it.
      const frozeLine = await funds.holdOrder(interaction.client, o.id, 'bot', '', { quiet: true });
      await interaction.channel.send(ping);
      return guild.log(interaction.client, new Card().text(`🆘 <@${o.user_id}> hit Get staff on delivered order #${o.id} <#${o.channel_id}>.\n${frozeLine}`).row(funds.releaseButton(o.id), funds.freezeButton(o.id)).payload(), 'actions');
    }
    if (action === 'vouch') {
      if (!owner) return interaction.reply(note(t('order.not_yours')));
      if (o.vouched) return interaction.reply(note(t('vouch.already')));
      return interaction.showModal(vouchModal(o.id));
    }
    if (action === 'close') {
      await interaction.reply(note(t('order.closing')));
      await require('./transcripts').closeTicket(interaction, o.user_id);
      return;
    }
    return interaction.reply(note(t('common.error')));
  }
  if (id.startsWith('vouch:modal:')) {
    return postVouch(interaction, Number(id.split(':')[2]), interaction.fields.getTextInputValue('comment').trim());
  }
}

module.exports = { tellSupplierSold, DELIVERY_MODES, deliveryMode, sendCodesToBuyer, codeLines, clearHalfOpened, liveOpenOrder, deliveredCard, vouchCard, chooser, shopPanel, refreshShop, handle, pollPayments, expireOrders, deliver, replaceCode, replaceById, orderCodes, orderCard, screenOrder, _screenOrder: screenOrder, _test: { holdRetry } };
