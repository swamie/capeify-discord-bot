// Cape code shop: panel, ordering, payment watching, delivery, vouches.
const { StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, LabelBuilder, MessageFlags } = require('discord.js');
const config = require('../../config.json');
const capes = require('../capes');
const { Card, button, linkButton, note, usd, usdExact, ButtonStyle, buyerTag, coinById, t, V2, asEdit } = require('../ui');
const { withFee, buyerFee, feePercent } = require('../fees');
const { products, orders, codes, customers, vouches, setting, db, tx, trust, sales, shopSwitch, tickets, serviceVouches } = require('../db');
const guild = require('../guild');
const { notifySupplier } = require('./notify');
const payments = require('../payments');
const { cards } = payments;
const cardWatch = () => require('./cardwatch');
const { applyTier, giveCustomerRole } = require('./tiers');
const codecheck = require('../codecheck');
const funds = require('./funds');
const prices = require('./prices');
const { oneLine, forDiscord } = require('../buyertext');

const SHOP = config.shop;
const picks = new Map(); // userId -> { pid, coin, qty }

// ---------- panel ----------
function shopPanel() {
  const stock = products.stock();
  const card = new Card().banner('shop').text(t('shop.body')).divider().text(t('shop.howitworks')).divider();
  const inStock = stock.filter((p) => p.stock > 0).sort(products.shelfOrder);
  const paused = shopSwitch.paused();
  if (paused) card.text(t('shop.paused')).divider();
  if (inStock.length) {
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
  if (paused) menu.setDisabled(true);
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

function noStockText(pid, userId) {
  const any = products.cheapest(pid, 1)[0];
  return t(any ? 'shop.own_only' : 'shop.out_of_stock', { name: products.get(pid)?.label || 'this cape' });
}

const whereIs = (o) => (o.channel_id ? ` <#${o.channel_id}>` : o.source === 'web' ? ' (website order)' : ' (no ticket)');
/** The buyer and where to find them, at the end of a staff log line. */
const buyerAt = (o) => (o.source === 'web' ? 'Website order, so the buyer has no ticket.' : `${buyerTag(o.user_id)}${whereIs(o)}`);

// ---------- choose coin + quantity (ephemeral) ----------
const maxCustom = () => Math.max(SHOP.maxCustomQuantity || 25, SHOP.maxQuantity);

/** A card order has a smallest and a largest total. Coins have neither. */
const cardFits = (coinId, totalCents) => !cards.isCard(coinId) || cards.allowed(totalCents);
const cardLimits = () => t('shop.card_limits', { min: usd(cards.minCents()), max: usd(cards.maxCents()) });

const creditConfig = require('../credit/config');
const creditLedger = require('../credit/ledger');
const pendingCreditConfirm = new Map(); // userId -> { pid, qty, totalCents, coin?, creditCents?, cryptoCents?, adjusted?, nonce, at }
let creditConfirmSeq = 0;

/**
 * Computes credit + crypto split in integer cents.
 * If the crypto remainder would fall below minCryptoRemainderCents, reduces credit used so the crypto part meets the minimum.
 */
function computeSplit(totalCents, availCents) {
  const minCrypto = creditConfig.minCryptoRemainderCents();
  if (availCents <= 0 || totalCents <= minCrypto) return null;
  const maxCredit = totalCents - minCrypto;
  const creditCents = Math.min(availCents, maxCredit);
  if (creditCents <= 0) return null;
  const cryptoCents = totalCents - creditCents;
  const adjusted = availCents > maxCredit;
  return { creditCents, cryptoCents, adjusted, minCryptoCents: minCrypto };
}

function chooser(userId, pid) {
  const p = products.get(pid);
  const st = picks.get(userId) || {};
  const avail = products.cheapest(pid, maxCustom(), userId);
  if (!p || !avail.length) return note(noStockText(pid, userId));
  if (st.qty > avail.length) st.qty = undefined; // stock dropped below the custom amount
  const feemin = usdExact(Math.round(SHOP.buyerFeeMinUsd * 100));
  const card = new Card().text(t('shop.choose_title', { name: p.label })).text(t('shop.choose_body', { price: usdExact(withFee(avail[0].price_cents)), fee: feePercent(), feemin }));
  const creditBuyOn = creditConfig.canUse(userId, 'buying');
  const creditSplitOn = creditConfig.canUse(userId, 'split');
  const wallet = (creditBuyOn || creditSplitOn) ? creditLedger.getWallet(userId) : null;
  if (st.coin === 'credit' && !creditBuyOn) st.coin = undefined;
  const isCredit = st.coin === 'credit';
  const coinOpts = payments.methods(userId).map((c) => ({ label: `${c.label} (${c.name})`, value: c.id, default: st.coin === c.id }));
  if (creditBuyOn) {
    coinOpts.push({
      label: 'Capeify Credit (Store Balance)',
      value: 'credit',
      description: wallet.frozen ? 'Wallet frozen' : `Balance: ${usdExact(wallet.available_cents)} available`,
      default: isCredit,
    });
  }
  const coinMenu = new StringSelectMenuBuilder().setCustomId(`shop:coin:${pid}`).setPlaceholder(t('shop.coin_placeholder'))
    .addOptions(coinOpts);
  const subFor = (n) => avail.slice(0, n).reduce((sum, c) => sum + c.price_cents, 0);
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
    qtyOpts.push({ label: t('shop.qty_custom').slice(0, 100), description: t('shop.qty_custom_desc', { max: avail.length }).slice(0, 100), value: 'custom' });
  }
  const qtyMenu = new StringSelectMenuBuilder().setCustomId(`shop:qty:${pid}`).setPlaceholder(t('shop.qty_placeholder')).addOptions(qtyOpts);
  const total = st.qty ? withFee(subFor(st.qty)) : null;
  const cardRefused = Boolean(st.coin && st.qty) && !isCredit && !cardFits(st.coin, total);
  const creditRefused = Boolean(isCredit && st.qty) && (!wallet || wallet.frozen || wallet.available_cents < total);
  const go = button(`shop:go:${pid}`, t('shop.confirm_button'), ButtonStyle.Success).setDisabled(!(st.coin && st.qty) || cardRefused || creditRefused);
  card.row(coinMenu).row(qtyMenu);
  if (st.coin && st.qty) {
    const sub = subFor(st.qty);
    if (isCredit) {
      const lines = [
        `**Order:** ${st.qty}x ${p.label} — **${usdExact(total)}** (Capeify Credit)`,
        `**Your balance:** ${usdExact(wallet.available_cents)} available${wallet.reserved_cents ? ` (${usdExact(wallet.reserved_cents)} reserved)` : ''}`,
      ];
      if (wallet.frozen) {
        lines.push('Your Capeify Credit wallet is currently frozen.');
      } else if (wallet.available_cents >= total) {
        lines.push(`**Left after:** ${usdExact(wallet.available_cents - total)}`);
      } else {
        const short = total - wallet.available_cents;
        lines.push(`You need **${usdExact(short)}** more Capeify Credit. Top up, or pick a crypto coin to split with credit.`);
      }
      card.text(lines.join('\n'));
    } else {
      card.text(t(cards.isCard(st.coin) ? 'shop.summary_card' : 'shop.summary', { qty: st.qty, name: p.label, sub: usdExact(sub), fee: usdExact(buyerFee(sub)), pct: feePercent(), feemin, total: usdExact(total), coin: coinById(st.coin)?.label || st.coin }));
    }
  }
  if (cardRefused) card.text(cardLimits());
  const actionBtns = [go];
  if (creditBuyOn || creditSplitOn) {
    if (!isCredit && (wallet.available_cents > 0 || creditConfig.canUse(userId, 'giftCards'))) {
      card.text(`**Capeify Credit:** ${usdExact(wallet.available_cents)} available${wallet.reserved_cents ? ` (${usdExact(wallet.reserved_cents)} reserved)` : ''}`);
    }
    if (!wallet.frozen && total != null) {
      if (creditBuyOn && wallet.available_cents >= total && !isCredit) {
        actionBtns.push(button(`shop:credit:${pid}`, 'Pay with Capeify Credit', ButtonStyle.Primary));
      } else if (wallet.available_cents < total) {
        const isCryptoCoin = Boolean(st.coin) && !cards.isCard(st.coin) && !isCredit;
        if (creditSplitOn && wallet.available_cents > 0 && isCryptoCoin && computeSplit(total, wallet.available_cents)) {
          actionBtns.push(button(`shop:split:${pid}`, 'Use credit + pay rest in crypto', ButtonStyle.Primary));
        }
        if (creditConfig.canUse(userId, 'giftCards')) {
          actionBtns.push(button(`gc:open:${userId}`, 'Top up', ButtonStyle.Secondary));
        }
      }
    }
  }
  card.row(...actionBtns);
  return card.payload({ ephemeral: true });
}

function creditConfirmCard(userId, pid, qty, totalCents, wallet, nonce) {
  const p = products.get(pid);
  const left = wallet.available_cents - totalCents;
  return new Card()
    .text('### Pay with Capeify Credit')
    .text([
      `**Item:** ${qty}x ${p?.label || 'cape'}`,
      `**Price:** ${usdExact(totalCents)}`,
      `**Your balance:** ${usdExact(wallet.available_cents)}`,
      `**Left after:** ${usdExact(left)}`,
    ].join('\n'))
    .row(
      button(`shop:creditgo:${pid}:${nonce}`, 'Confirm & Pay', ButtonStyle.Success),
      button(`shop:creditback:${pid}`, 'Back', ButtonStyle.Secondary),
    )
    .payload({ ephemeral: true });
}

function splitConfirmCard(userId, pid, qty, totalCents, coin, split, wallet, nonce) {
  const p = products.get(pid);
  const left = wallet.available_cents - split.creditCents;
  const lines = [
    `**Item:** ${qty}x ${p?.label || 'cape'}`,
    `**Total price:** ${usdExact(totalCents)}`,
    `**Capeify Credit to reserve:** ${usdExact(split.creditCents)} (left after: ${usdExact(left)})`,
    `**Remaining to pay in ${coin.label}:** ${usdExact(split.cryptoCents)}`,
  ];
  if (split.adjusted) {
    lines.push(`-# Credit was reduced to **${usdExact(split.creditCents)}** so the crypto payment meets the **${usdExact(split.minCryptoCents)}** minimum.`);
  }
  lines.push('-# Your codes deliver once the crypto payment confirms. If the order expires or is cancelled, your reserved credit is released automatically.');
  return new Card()
    .text('### Pay with Capeify Credit + Crypto')
    .text(lines.join('\n'))
    .row(
      button(`shop:splitgo:${pid}:${nonce}`, 'Confirm & Open Order', ButtonStyle.Success),
      button(`shop:creditback:${pid}`, 'Back', ButtonStyle.Secondary),
    )
    .payload({ ephemeral: true });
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
const CARD_TEXTS = new Set(['order.status_partial', 'order.payment_partial_msg']);
/** The words for a card order where the coin ones talk about addresses and networks. */
const cardText = (o, key) => (cards.isCard(o.coin) && CARD_TEXTS.has(key) ? `${key}_card` : key);

function orderCard(o, statusKey) {
  const coin = coinById(o.coin);
  const card = new Card().banner('strip-order').text(t('order.title', { id: o.id }))
    .text(t(o.fee_cents ? 'order.summary_fee' : 'order.summary', { qty: o.quantity, product: orders.capeName(o), price: usdExact(o.total_cents - (o.fee_cents || 0)), fee: usdExact(o.fee_cents || 0), pct: +(feePercent() * (100 - (o.fee_discount || 0)) / 100).toFixed(2), total: usdExact(o.total_cents), coin: coin?.label }));
  if ((o.credit_cents || 0) > 0 && (o.crypto_cents || 0) > 0) {
    card.text(`**Split payment:** ${usdExact(o.credit_cents)} Capeify Credit (${o.credit_state || 'reserved'}) + ${usdExact(o.crypto_cents)} in ${coin?.label || o.coin}`);
  }
  if (o.status === 'pending') {
    if (cards.isCard(o.coin)) { if (!o.pay_seen_at) card.divider().text(t('order.pay_body_card', { amount: usdExact(o.total_cents) })); }
    else card.divider().text(t('order.pay_header')).text(t('order.pay_body', { amount: o.pay_amount, coin: coin?.label, address: o.pay_address, network: t(`order.network_${coin?.kind || 'utxo'}`, { name: coin?.name }) }));
    if (o.provider === 'wallet' && o.last_status !== 'check_hold') card.image(payments.providers.wallet.qrFile(o.id), 'pay-qr.png').text(t('order.qr_note'));
    if (o.pay_url && !cards.isCard(o.coin)) card.text(t('order.pay_link', { link: o.pay_url }));
    if (o.pay_seen_at) card.text(t('order.timer_stopped'));
    else card.text(t(cards.isCard(o.coin) ? 'order.pay_note_card' : o.provider === 'manual' ? 'order.manual_note' : 'order.pay_note', { expires: `<t:${Math.floor(o.expires_at / 1000)}:R>` }));
  }
  card.divider().text(`**${t(cardText(o, statusKey), { n: payments.providers.wallet.confirmationsNeeded(coin) })}**`);
  const btns = [];
  if (o.status === 'pending') {
    if (cards.isCard(o.coin) && o.pay_url && !o.pay_seen_at) card.row(linkButton(o.pay_url, t('order.pay_card_button')));
    if (o.pay_address) card.row(
      button(`order:copyaddr:${o.id}`, t('order.copy_address_button'), ButtonStyle.Primary),
      button(`order:copyamt:${o.id}`, t('order.copy_amount_button'), ButtonStyle.Primary),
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
    return { ...orders.get(open.id), held: true };
  }
  const ch = await client.channels.fetch(open.channel_id).catch((e) => (e?.code === 10003 ? 'gone' : null));
  if (ch === 'gone' && open.pay_seen_at) {
    // Money is on the way: keep the codes held and let staff decide. Logged once.
    const k = `ticketgone.${open.id}`;
    if (!setting.get(k)) {
      setting.set(k, '1');
      await guild.log(client, new Card().text(`Order #${open.id}'s ticket was deleted but a payment was already seen, so its codes are still held. Use \`/order deliver\` or \`/order cancel\`. Buyer ${buyerTag(open.user_id)}`).payload(), 'actions');
    }
    return { ...open, held: true };
  }
  if (ch === 'gone') {
    if (!orders.release(open.id, 'expired', { unpaid: true })) return { ...orders.get(open.id), held: true };
    await guild.log(client, new Card().text(`Order #${open.id}'s ticket was deleted while it was still open, so it was closed and its codes went back on sale.`).payload(), 'orders');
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

const opening = new Set();
let lastOpenAlert = 0;
const OPEN_ALERT_EVERY_MS = 10 * 60000;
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
  if (st && st.pid !== pid) {
    picks.set(interaction.user.id, { pid });
    return interaction.update(asEdit(chooser(interaction.user.id, pid)));
  }
  if (!st?.coin || !st?.qty || st.qty > maxCustom()) return interaction.reply(note(t('common.error')));
  if (!guild.ready()) return interaction.reply(note(t('common.not_setup')));
  if (shopSwitch.paused()) return interaction.reply(note(t('shop.paused')));
  const open = await liveOpenOrder(interaction.client, interaction.user.id);
  if (open?.setup) return interaction.reply(note(t('shop.order_setting_up')));
  if (open?.held) return interaction.reply(note(t('shop.order_held', { id: open.id })));
  if (open) {
    return interaction.reply({
      ...new Card().text(t('shop.pending_order', { channel: `<#${open.channel_id}>` }))
        .row(button(`order:cancel:${open.id}`, t('order.cancel_button'), ButtonStyle.Secondary)).payload({ ephemeral: true }),
    });
  }

  // The menu can be older than the switch: cards may have been turned off since it was opened.
  if (!payments.methods(interaction.user.id).some((c) => c.id === st.coin)) {
    st.coin = undefined;
    return interaction.update(asEdit(chooser(interaction.user.id, pid)));
  }

  // Answer straight away: checking codes and making the payment can take a few seconds.
  await interaction.update(asEdit(note(t('shop.generating'))));
  const coin = coinById(st.coin);
  const provider = payments.providerFor(coin.id);
  let o = orders.reserve(interaction.user.id, pid, st.qty, coin.id, SHOP.reserveMinutes);
  if (!o && orders.openFor(interaction.user.id)) return interaction.editReply(asEdit(note(t('shop.order_setting_up'))));
  if (!o) return interaction.editReply(asEdit(note(shopSwitch.paused() ? t('shop.paused') : noStockText(pid, interaction.user.id))));

  // Check 1 of 2: make sure the codes are good before the buyer pays.
  const quoted = o.total_cents;
  let first;
  try {
    first = await screenOrder(interaction.client, o, true, { maxTotalCents: quoted });
  } catch (e) {
    console.error('openOrder check', e);
    first = { ok: false };
  }
  if (!first.ok) {
    orders.release(o.id, 'cancelled');
    picks.delete(interaction.user.id);
    refreshShop(interaction.client);
    const msg = first.priceChanged
      ? `The cheapest code failed our check and the next one brings the total to **${usdExact(first.total_cents)}**. Open the picker again if you'd like to order at the new price.`
      : t('shop.out_of_stock');
    return interaction.editReply(asEdit(note(msg)));
  }
  o = orders.get(o.id);
  if (!cardFits(coin.id, o.total_cents)) {
    orders.release(o.id, 'cancelled');
    refreshShop(interaction.client);
    return interaction.editReply(asEdit(note(cardLimits())));
  }

  let channel;
  try {
    channel = await guild.openTicket(interaction.guild, `order-${o.id}-${interaction.user.username}`, [interaction.user.id]);
    const pay = await provider.create(o, coin, { item: `${products.get(pid)?.name || 'Minecraft cape'} code`, returnUrl: `https://discord.com/channels/${interaction.guild.id}/${channel.id}` });
    if (orders.get(o.id).status !== 'pending') {
      if (cards.isCard(o.coin)) orders.update(o.id, { provider: provider.name, payment_id: pay.paymentId }); // so its link gets closed
      throw new Error(`order #${o.id} was cancelled while its payment was being set up`);
    }
    orders.update(o.id, { provider: provider.name, payment_id: pay.paymentId, pay_address: pay.address, pay_amount: pay.amount, pay_url: pay.url, channel_id: channel.id, expires_at: shopSwitch.holdUntil() });
    const fresh = orders.get(o.id);
    const msg = await channel.send(orderCard(fresh, 'order.status_waiting').payload());
    orders.update(o.id, { message_id: msg.id, last_status: 'waiting' });
    await channel.send({ content: `<@${interaction.user.id}>`, allowedMentions: { users: [interaction.user.id] } });
  } catch (e) {
    console.error('openOrder', e);
    orders.release(o.id, 'cancelled');
    if (channel) {
      const deleted = await channel.delete().then(() => true).catch(() => false);
      if (deleted) orders.update(o.id, { ticket_closed: 1 });
    }
    if (Date.now() - lastOpenAlert > OPEN_ALERT_EVERY_MS) {
      lastOpenAlert = Date.now();
      await guild.log(interaction.client, new Card().text(`<@${interaction.user.id}> couldn't open order #${o.id} because ${channel ? `the ${coin.label} payment couldn't be set up` : "their ticket couldn't be made"}. Nothing was charged. If it keeps happening, buyers can't order: check the bot's log and that it can still make channels.`).payload(), 'actions');
    }
    picks.delete(interaction.user.id);
    return interaction.editReply(asEdit(note(t('common.error'))));
  }
  picks.delete(interaction.user.id);
  refreshShop(interaction.client);
  return interaction.editReply(asEdit(note(t('shop.order_opened', { channel: `<#${channel.id}>` }))));
}

async function openCreditOrder(interaction, pid, nonce) {
  const uid = interaction.user.id;
  if (opening.has(uid)) return interaction.reply(note(t('shop.order_setting_up')));
  const pending = pendingCreditConfirm.get(uid);
  if (!pending || pending.pid !== pid || pending.nonce !== nonce || Date.now() - pending.at > 10 * 60000) {
    return interaction.update(asEdit(note('That confirmation expired. Open the shop picker again.')));
  }
  pendingCreditConfirm.delete(uid);
  if (!creditConfig.canUse(uid, 'buying')) return interaction.update(asEdit(note('Capeify Credit buying is currently switched off.')));
  if (!guild.ready()) return interaction.update(asEdit(note(t('common.not_setup'))));
  if (shopSwitch.paused()) return interaction.update(asEdit(note(t('shop.paused'))));
  const open = await liveOpenOrder(interaction.client, uid);
  if (open?.setup) return interaction.update(asEdit(note(t('shop.order_setting_up'))));
  if (open?.held) return interaction.update(asEdit(note(t('shop.order_held', { id: open.id }))));
  if (open) {
    return interaction.update(asEdit(new Card().text(t('shop.pending_order', { channel: `<#${open.channel_id}>` }))
      .row(button(`order:cancel:${open.id}`, t('order.cancel_button'), ButtonStyle.Secondary)).payload()));
  }

  opening.add(uid);
  try {
    await interaction.update(asEdit(note('Checking codes and completing your Capeify Credit order…')));
    let reserved;
    try {
      reserved = orders.reserveCreditOrder(uid, pid, pending.qty, SHOP.reserveMinutes, { maxTotalCents: pending.totalCents });
    } catch (e) {
      if (e.creditError?.error === 'insufficient_balance') return interaction.editReply(asEdit(note('Your Capeify Credit balance is no longer enough for this order.')));
      if (e.creditError?.error === 'wallet_frozen' || e.creditError?.error === 'global_frozen') return interaction.editReply(asEdit(note('Capeify Credit is currently frozen for your account.')));
      throw e;
    }
    if (reserved.priceChanged) {
      return interaction.editReply(asEdit(note(`The price changed to **${usdExact(reserved.total_cents)}**. Open the picker again to confirm the new total.`)));
    }
    if (reserved.error || !reserved.order) {
      const msg = reserved.error === 'paused' ? t('shop.paused')
        : reserved.error === 'open_order' ? t('shop.order_setting_up')
          : reserved.error === 'self_buy' ? 'You cannot buy your own listings with Capeify Credit.'
            : noStockText(pid, uid);
      return interaction.editReply(asEdit(note(msg)));
    }
    const o = reserved.order;
    // Check 1 of 2: verify codes before opening ticket/capturing credit.
    let first;
    try {
      first = await screenOrder(interaction.client, o, true, { maxTotalCents: o.total_cents });
    } catch (e) {
      console.error('openCreditOrder check', e);
      first = { ok: false };
    }
    if (!first.ok) {
      orders.release(o.id, 'cancelled');
      picks.delete(uid);
      refreshShop(interaction.client);
      const msg = first.priceChanged
        ? `The cheapest code failed our check and the next one brings the total to **${usdExact(first.total_cents)}**. Your Capeify Credit was returned automatically.`
        : `A code failed our check and there is no stock left. Your **${usdExact(o.credit_cents)}** Capeify Credit was returned automatically.`;
      return interaction.editReply(asEdit(note(msg)));
    }
    let channel;
    try {
      channel = await guild.openTicket(interaction.guild, `order-${o.id}-${interaction.user.username}`, [uid]);
      orders.update(o.id, { provider: 'credit', channel_id: channel.id, pay_seen_at: Date.now() });
      const msg = await channel.send(orderCard(orders.get(o.id), 'order.status_confirming').payload());
      orders.update(o.id, { message_id: msg.id, last_status: 'confirming' });
    } catch (e) {
      console.error('openCreditOrder ticket', e);
      orders.release(o.id, 'cancelled');
      if (channel) await channel.delete().catch(() => {});
      picks.delete(uid);
      refreshShop(interaction.client);
      return interaction.editReply(asEdit(note('Could not open your order ticket. Your Capeify Credit was returned automatically.')));
    }
    const went = await deliver(interaction.client, o.id);
    if (went !== 'delivered') {
      // On a full-credit order, if code check 2 fails / no stock, return exact credit automatically.
      const cur = orders.get(o.id);
      if (cur && cur.status === 'pending' && cur.crypto_cents === 0) {
        orders.release(o.id, 'cancelled');
        await editOrderCard(interaction.client, orders.get(o.id), 'order.status_cancelled');
        await channel.send({ ...new Card().text(`Could not complete delivery (${went}). Your **${usdExact(cur.credit_cents)}** Capeify Credit has been returned automatically.`).payload(), allowedMentions: { users: [uid] } }).catch(() => {});
      }
    }
    picks.delete(uid);
    refreshShop(interaction.client);
    return interaction.editReply(asEdit(note(t('shop.order_opened', { channel: `<#${channel.id}>` }))));
  } finally {
    opening.delete(uid);
  }
}

async function openSplitOrder(interaction, pid, nonce) {
  const uid = interaction.user.id;
  if (opening.has(uid)) return interaction.reply(note(t('shop.order_setting_up')));
  const pending = pendingCreditConfirm.get(uid);
  if (!pending || pending.pid !== pid || pending.nonce !== nonce || !pending.coin || Date.now() - pending.at > 10 * 60000) {
    return interaction.update(asEdit(note('That confirmation expired. Open the shop picker again.')));
  }
  pendingCreditConfirm.delete(uid);
  if (!creditConfig.canUse(uid, 'split')) return interaction.update(asEdit(note('Credit + crypto checkout is currently switched off.')));
  if (!guild.ready()) return interaction.update(asEdit(note(t('common.not_setup'))));
  if (shopSwitch.paused()) return interaction.update(asEdit(note(t('shop.paused'))));
  const open = await liveOpenOrder(interaction.client, uid);
  if (open?.setup) return interaction.update(asEdit(note(t('shop.order_setting_up'))));
  if (open?.held) return interaction.update(asEdit(note(t('shop.order_held', { id: open.id }))));
  if (open) {
    return interaction.update(asEdit(new Card().text(t('shop.pending_order', { channel: `<#${open.channel_id}>` }))
      .row(button(`order:cancel:${open.id}`, t('order.cancel_button'), ButtonStyle.Secondary)).payload()));
  }
  const coin = coinById(pending.coin);
  if (!coin || cards.isCard(coin.id)) return interaction.update(asEdit(note('Pick a crypto coin for credit + crypto checkout.')));

  opening.add(uid);
  try {
    await interaction.update(asEdit(note('Reserving credit, checking codes, and creating crypto invoice…')));
    let reserved;
    try {
      reserved = orders.reserveSplitOrder(uid, pid, pending.qty, coin.id, pending.creditCents, SHOP.reserveMinutes, { maxTotalCents: pending.totalCents });
    } catch (e) {
      if (e.creditError?.error === 'insufficient_balance') return interaction.editReply(asEdit(note('Your Capeify Credit balance is no longer enough for this split.')));
      if (e.creditError?.error === 'wallet_frozen' || e.creditError?.error === 'global_frozen') return interaction.editReply(asEdit(note('Capeify Credit is currently frozen for your account.')));
      throw e;
    }
    if (reserved.priceChanged) {
      return interaction.editReply(asEdit(note(`The price changed to **${usdExact(reserved.total_cents)}**. Open the picker again to confirm.`)));
    }
    if (reserved.error || !reserved.order) {
      const msg = reserved.error === 'paused' ? t('shop.paused')
        : reserved.error === 'self_buy' ? 'You cannot buy your own listings with Capeify Credit.'
          : noStockText(pid, uid);
      return interaction.editReply(asEdit(note(msg)));
    }
    let o = reserved.order;
    let first;
    try {
      first = await screenOrder(interaction.client, o, true, { maxTotalCents: o.total_cents });
    } catch (e) {
      console.error('openSplitOrder check', e);
      first = { ok: false };
    }
    if (!first.ok) {
      orders.release(o.id, 'cancelled');
      picks.delete(uid);
      refreshShop(interaction.client);
      return interaction.editReply(asEdit(note(first.priceChanged
        ? `The price changed to **${usdExact(first.total_cents)}**. Your reserved credit was released.`
        : 'A code failed our check and there is no stock left. Your reserved credit was released.')));
    }
    o = orders.get(o.id);
    const provider = payments.providerFor(coin.id);
    let channel;
    try {
      channel = await guild.openTicket(interaction.guild, `order-${o.id}-${interaction.user.username}`, [uid]);
      const pay = await provider.create(o, coin);
      if (orders.get(o.id).status !== 'pending') throw new Error(`split order #${o.id} cancelled during setup`);
      orders.update(o.id, { provider: provider.name, payment_id: pay.paymentId, pay_address: pay.address, pay_amount: pay.amount, pay_url: pay.url, channel_id: channel.id, expires_at: shopSwitch.holdUntil() });
      const fresh = orders.get(o.id);
      const msg = await channel.send(orderCard(fresh, 'order.status_waiting').payload());
      orders.update(o.id, { message_id: msg.id, last_status: 'waiting' });
      await channel.send({ content: `<@${uid}>`, allowedMentions: { users: [uid] } });
    } catch (e) {
      console.error('openSplitOrder', e);
      orders.release(o.id, 'cancelled');
      if (channel) await channel.delete().catch(() => {});
      picks.delete(uid);
      refreshShop(interaction.client);
      return interaction.editReply(asEdit(note('Could not set up the crypto payment. Your reserved credit was released automatically.')));
    }
    picks.delete(uid);
    refreshShop(interaction.client);
    return interaction.editReply(asEdit(note(t('shop.order_opened', { channel: `<#${channel.id}>` }))));
  } finally {
    opening.delete(uid);
  }
}

// ---------- delivery ----------
// Codes are only ever shown to the buyer: in their DMs and behind the buyer-only Reveal button.
// The ticket (and so staff and transcripts) never has them. The database keeps which codes went out
// (codes.order_id, status 'sold'); look them up on the server with scripts/order-codes.js.
const revealButton = (o) => button(`order:reveal:${o.id}`, t('order.reveal_button'), ButtonStyle.Primary);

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
      button(`order:problem:${o.id}`, t('order.report_button'), ButtonStyle.Danger),
      button(`order:close:${o.id}`, t('order.close_button'), ButtonStyle.Secondary),
    );
}

const vouchAskCard = (o) => new Card().text(t('order.vouch_ask')).row(button(`order:vouch:${o.id}`, t('order.vouch_button'), ButtonStyle.Success));
const serviceVouchAskCard = (saleId) => new Card().text(t('order.vouch_ask')).row(button(`vouch:svc:${saleId}`, t('order.vouch_button'), ButtonStyle.Success));

function deliveryHow() {
  const mode = deliveryMode();
  if (mode === 'ticket') return { reveal: true, noteKey: 'order.delivered_ticket_only' };
  if (mode === 'dm') return { reveal: false, noteKey: 'order.delivered_dm_only' };
  return { reveal: true, noteKey: 'order.delivered_dm_ok' };
}

/** Delivered card for a typed service sale. No codes. */
function serviceDeliveredCard(buyerId, service, ticket) {
  const card = new Card().banner('strip-delivered').text(t('order.delivered_title'))
    .text(t('order.service_delivered_body', { user: `<@${buyerId}>`, service }))
    .text(t('order.service_delivered_note'))
    .divider().text(t('order.service_delivered_footer'));
  if (ticket) card.row(...require('./panels').ticketButtons(ticket.id));
  return card;
}

async function askForVouch(client, o, ticket) {
  let claimed = false;
  try {
    const to = ticket || (await client.users.fetch(o.user_id));
    claimed = orders.claimVouchAsk(o.id);
    if (claimed) await to.send(vouchAskCard(o).payload());
  } catch (e) {
    console.error(`order #${o.id} vouch message`, e.message);
    if (claimed) orders.releaseVouchAsk(o.id);
  }
}

/** The buyer's codes for an order, numbered the way they first saw them. Replaced ones are marked. */
function codeLines(orderId) {
  return orderCodes(orderId).map((c, i) => (c.status === 'sold'
    ? t('order.delivered_code', { n: i + 1, code: codes.reveal(c) })
    : t('order.replaced_code', { n: i + 1 })));
}

/** DMs codes to the buyer and posts a code-free note with the Reveal button in the ticket. A website buyer's order page already has them, so they only get the email. */
async function sendCodesToBuyer(client, o, { title, dmLines }) {
  if (o.source === 'web') return { reached: true, mailed: await require('../store/email').sendCodes(o.id, { force: true }).catch(() => false) };
  const how = await sendPrivately(client, o, new Card().text(title).text(dmLines.join('\n')).text(t('order.delivered_footer')));
  const ch = o.channel_id && (await client.channels.fetch(o.channel_id).catch(() => null));
  let noted = false;
  if (ch) {
    const card = new Card().text(title).text(t(how.noteKey));
    if (how.reveal) card.row(revealButton(o));
    noted = await ch.send({ ...card.payload(), allowedMentions: { users: [o.user_id] } }).then(() => true).catch((e) => { console.error('codes note', e.message); return false; });
  }
  const reached = how.dmOk || (noted && how.reveal);
  if (reached) orders.markTold(o.id);
  return { reached, ticket: noted ? ch : null };
}

/** Gives a delivered order's codes to the buyer: DM and the ticket's delivery card. If neither arrives, staff are told. */
async function handOver(client, o) {
  let how = { dmOk: false, reveal: false };
  let carded = false;
  let ch;
  try {
    how = await sendPrivately(client, o, new Card().text(t('order.dm_intro', { id: o.id })).text(codeLines(o.id).join('\n')).text(t('order.delivered_footer')));
    ch = o.channel_id && (await client.channels.fetch(o.channel_id).catch(() => null));
    if (ch) carded = await ch.send({ ...deliveredCard(o, how).payload(), allowedMentions: { users: [o.user_id] } }).then(() => true).catch((e) => { console.error('deliver', e.message); return false; });
  } catch (e) {
    console.error(`order #${o.id} hand over`, e);
  }
  const reached = how.dmOk || (carded && how.reveal);
  if (reached) {
    orders.markTold(o.id);
    await askForVouch(client, o, carded ? ch : null);
  } else if (!setting.get(`untold.${o.id}`)) {
    const posted = await guild.log(client, new Card().text(`Order #${o.id} is paid, but ${buyerTag(o.user_id)} hasn't got their codes: the bot couldn't DM them or post in their ticket. Ask them to turn on DMs, then run \`/order deliver id:${o.id}\` to send the codes again.${whereIs(o)}`).payload(), 'actions');
    if (posted) setting.set(`untold.${o.id}`, '1');
  }
  return { ...how, reached };
}

/** Run at start: orders the bot was handing over when it stopped. Same codes, same buyer. */
async function finishDeliveries(client, list = orders.untold()) {
  if (shopSwitch.paused()) return; // /shop resume runs this again
  for (const o of list) {
    if (orders.get(o.id)?.told_at) continue;
    const how = await handOver(client, o);
    if (how.reached) await guild.log(client, new Card().text(`The bot stopped while delivering order #${o.id}. It has now sent ${buyerTag(o.user_id)} their codes.${whereIs(o)}`).payload(), 'orders');
  }
}

// ---------- code checks ----------
/**
 * Checks an order's codes and swaps out any that fail for the next cheapest one.
 * reprice: true before payment. Returns { ok, unknown, short, priceChanged, total_cents }.
 */
async function screenOrder(client, o, reprice, { maxTotalCents = null } = {}) {
  for (let round = 0; round < 5; round++) {
    const res = await codecheck.checkOrder(o.id);
    if (!res.bad.length) return { ok: true, unknown: res.unknown };
    let fail = null;
    for (const b of res.bad) {
      const replacement = fail
        ? (db.prepare(`UPDATE codes SET status = ? WHERE id = ? AND order_id = ? AND status = 'reserved'`).run(b.why === 'live' ? 'bad' : 'removed', b.row.id, o.id), null)
        : orders.swapBad(o.id, b.row.id, reprice, b.why === 'live' ? 'bad' : 'removed', maxTotalCents);
      if (replacement?.stale) return { ok: false, stale: true, unknown: [] };
      const why = b.why === 'live' ? (b.detail || 'used or invalid') : 'record no longer valid';
      const noteSwap = replacement?.priceChanged ? `Next code exceeds the confirmed total (${usdExact(replacement.total_cents)}).` : replacement ? 'Swapped for the next cheapest code.' : 'No stock left to swap in.';
      await guild.log(client, new Card().text(`Code #${b.row.id} on order #${o.id} failed the ${reprice ? 'first' : 'second'} check (${why}). ${b.row.supplier_id === 'house' ? 'House stock' : `Supplier <@${b.row.supplier_id}>`}. ${noteSwap}`).payload(), 'orders');
      if (b.why === 'live') {
        await notifySupplier(client, b.row.supplier_id, t('supply.code_failed_check', { product: products.get(b.row.product_id)?.label || 'cape', why }));
        require('./suppliers').refreshPanel(client, b.row.supplier_id);
      }
      if (!fail && replacement?.priceChanged) fail = { ok: false, priceChanged: true, total_cents: replacement.total_cents, unknown: [] };
      else if (!fail && !replacement) fail = { ok: false, short: true, unknown: [] };
    }
    if (fail) {
      if (fail.priceChanged) {
        const cur = orders.get(o.id);
        const picks = cur && orders.cheapestFor(cur);
        if (picks) {
          const sub = picks.reduce((s, c) => s + c.price_cents, 0);
          const { buyerFee } = require('../fees');
          fail.total_cents = sub + buyerFee(sub, cur.fee_discount || 0);
        }
      }
      return fail;
    }
  }
  return { ok: false, short: false, unknown: [] };
}

/** Puts a paid order on hold for staff when the second check can't pass. Pings staff once. */
async function holdForStaff(client, o, reason) {
  if (!o || o.status !== 'pending' || o.last_status === 'check_hold') return;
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
  const card = new Card().text(`Order #${o.id} is paid but on hold: ${reason}.${whereIs(o)}`);
  if (!ch) card.row(button(`order:force:${o.id}`, t('order.force_button'), ButtonStyle.Danger));
  await guild.log(client, card.payload(), 'actions');
}

const NO_STOCK = 'a code failed the check and there is no stock to swap in at the price they paid';
const takenBackText = (id) => `The card payment for order #${id} was refunded or charged back, so nothing was sent. If you're sure the money is yours, run \`/funds release order:${id}\` first and try again.`;

const PAUSED_TEXT = 'The shop is paused, so no codes go out. Run `/shop resume` first.';
/**
 * The whole payment arrived while the shop is paused: the order keeps its codes and delivers after /shop resume.
 * It stops asking for money, on its page and its card, and a Discord buyer is told once.
 */
async function paidWhilePaused(client, o) {
  if (o.status !== 'pending' || o.last_status === 'check_hold') return;
  if (o.last_status !== 'confirming') orders.update(o.id, { last_status: 'confirming' });
  const key = `pausenote.${o.id}`;
  if (setting.get(key)) return;
  setting.set(key, '1');
  await editOrderCard(client, orders.get(o.id), 'order.status_paused');
  const ch = o.channel_id && (await client.channels.fetch(o.channel_id).catch(() => null));
  if (ch) await ch.send({ ...new Card().text(t('order.shop_paused', { user: `<@${o.user_id}>` })).payload(), allowedMentions: { users: [o.user_id] } }).catch((e) => console.error('pause note', e.message));
}

/** still: asked right before the codes go out, because checking them takes a while and a card payment can be taken back meanwhile. */
async function deliver(client, orderId, { force = false, still = null } = {}) {
  const pre = orders.get(orderId);
  if (!pre || pre.status === 'delivered') return 'done';
  if (shopSwitch.paused()) return 'paused';
  if (cardWatch().moneyGone(orderId)) return 'taken_back';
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
  if (still && !(await still())) return 'changed';
  if (shopSwitch.paused()) return 'paused'; // paused while the codes were being checked
  if (cardWatch().moneyGone(orderId)) return 'taken_back';
  const res = orders.fulfill(orderId);
  if (!res) return 'done';
  const o = res.order;
  if (res.selfBuy || res.creditReleased || res.creditFailed) {
    await holdForStaff(client, o, res.selfBuy ? 'supplier attempted to buy own listing with credit' : 'credit reservation could not be captured');
    return 'held';
  }
  if (res.short) {
    await holdForStaff(client, o, NO_STOCK);
    return 'short';
  }
  const ch = o.channel_id && (await client.channels.fetch(o.channel_id).catch(() => null));
  const what = `${o.quantity}x ${orders.capeName(o)}`;
  if (o.source === 'web') {
    // Website order: the codes show only on the buyer's private order page. Nothing is sent anywhere.
    await dmSupplierShares(client, res.shares, o.id);
    const mailed = await require('../store/email').sendCodes(o.id).catch((e) => {
      console.error(`order #${o.id} email:`, e.message);
      return false;
    });
    await guild.log(client, new Card().text(`Delivered website order #${o.id}, ${what}, ${usdExact(o.total_cents)}, codes on the buyer's private order page${mailed ? ' and emailed' : ''}`).payload(), 'orders');
    refreshShop(client);
    return 'delivered';
  }
  // Codes go to the buyer's DMs only. The ticket gets a code-free card with a buyer-only Reveal button.
  const how = await handOver(client, o);
  await editOrderCard(client, o, 'order.status_paid').catch((e) => console.error('order card', e.message));

  await dmSupplierShares(client, res.shares, o.id);

  await giveCustomerRole(client, o.user_id).catch((e) => console.error(`order #${o.id} customer role`, e.message));
  if (ch?.guild) await applyTier(ch.guild, o.user_id).catch((e) => console.error('tier', e.message));
  await guild.log(client, new Card().text(`Delivered order #${o.id} to ${buyerTag(o.user_id)}, ${what}, ${usdExact(o.total_cents)}, codes sent privately (${how.dmOk ? 'DM' : 'no DM'}${how.reveal ? ' + reveal button' : ''})`).payload(), 'orders');
  refreshShop(client);
  return 'delivered';
}

/** One message per supplier and cape. */
async function dmSupplierShares(client, shares, orderId) {
  const by = new Map();
  for (const s of shares) {
    const key = `${s.supplierId}:${s.productId}`;
    const g = by.get(key) || { ...s, price: 0, share: 0, count: 0 };
    g.price += s.price;
    g.share += s.share;
    g.count++;
    by.set(key, g);
  }
  for (const g of by.values()) await tellSupplierSold(client, g, orderId);
}

async function tellSupplierSold(client, s, orderId) {
  const p = products.get(s.productId);
  const vars = { product: p?.label || 'cape', price: usd(s.price), share: usd(s.share), hold: s.hold, order: orderId, count: s.count || 1 };
  const many = (s.count || 1) > 1;
  let body;
  if (s.hold > 0 && s.card) body = t(many ? 'supply.sold_many_card' : 'supply.sold_dm_card', { ...vars, days: Math.round(s.hold / 24) });
  else if (s.hold > 0) body = t(many ? 'supply.sold_many' : 'supply.sold_dm', vars);
  else if (s.immediate === false) body = `${many ? `**${vars.count}** of your **${vars.product}** codes` : `One of your **${vars.product}** codes`} just sold for **${vars.price}** (order #${orderId}). Your **${vars.share}** is on hold while payouts are paused or your account is frozen.`;
  else body = t(many ? 'supply.sold_many_now' : 'supply.sold_now', vars);
  await notifySupplier(client, s.supplierId, body);
  await require('./suppliers').refreshPanel(client, s.supplierId);
}

// ---------- background jobs ----------
/** Tells the buyer in their ticket the first time their payment shows up (once per order, plus once if it's short). */
async function paymentSeenNote(client, o, status) {
  const key = `paynote.${o.id}.${status === 'partial' ? 'partial' : 'seen'}`;
  if (setting.get(key)) return;
  if (!cards.isCard(o.coin)) setting.set(key, '1');
  if (status === 'partial') {
    const posted = await guild.log(client, new Card().text(`Order #${o.id} ${cards.isCard(o.coin) ? "got a card payment that doesn't match its price" : 'is only part paid'}. The timer is stopped and its codes are held until it's sorted: ${cards.isCard(o.coin) ? "refund it in the card company's dashboard" : 'the buyer can send the rest'}, or use \`/order deliver\` or \`/order cancel\`.${whereIs(o)}`).payload(), 'actions');
    if (cards.isCard(o.coin)) { if (!posted) return; setting.set(key, '1'); }
  }
  const coin = coinById(o.coin);
  if (status !== 'partial') {
    // Staff see it arrive with a link, so nobody has to open a wallet app to know.
    const info = await payInfo(o);
    await guild.log(client, new Card().text(t('order.payment_seen_staff', { id: o.id, coin: coin?.label || o.coin, n: payments.providers.wallet.confirmationsNeeded(coin), link: txLinkText(coin, info), buyer: buyerAt(o) })).payload(), 'orders');
  }
  const ch = o.channel_id && (await client.channels.fetch(o.channel_id).catch(() => null));
  if (!ch) return;
  const text = t(cardText(o, status === 'partial' ? 'order.payment_partial_msg' : 'order.payment_seen_msg'), { user: `<@${o.user_id}>`, id: o.id, coin: coin?.label || o.coin });
  await ch.send({ ...new Card().text(text).payload(), allowedMentions: { users: [o.user_id] } }).catch((e) => console.error('payment note', e.message));
}

/** The order's payment as the chain shows it, saved on the order the first time it is read. Null when it can't be read. */
async function payInfo(o) {
  if (o.provider !== 'wallet') return null;
  const info = await payments.providers.wallet.paymentInfo(o).catch(() => null);
  if (info?.tx && (o.pay_tx !== info.tx || (info.confirmedAt && !o.pay_confirmed_at))) orders.update(o.id, { pay_tx: info.tx, pay_confirmed_at: info.confirmedAt || o.pay_confirmed_at || null });
  return info;
}
const txLinkText = (coin, info) => (info?.tx && coin ? ` [View the transaction](${require('../payments/payouts').txLink(coin, info.tx)})` : '');

/** A payment seen but still unconfirmed after wallet.slowConfirmMinutes: one note in the ticket, and staff are told why if it can be seen. The order is never cancelled. */
const SLOW_MS = (Number(config.wallet?.slowConfirmMinutes) || 20) * 60000;
async function slowPaymentNote(client, o, at = Date.now()) {
  if (cards.isCard(o.coin) || !o.pay_seen_at || at - o.pay_seen_at < SLOW_MS) return false;
  const key = `payslow.${o.id}`;
  if (setting.get(key)) return false;
  setting.set(key, '1');
  const coin = coinById(o.coin);
  const info = await payInfo(o);
  const why = !info || info.feeRate == null || info.usualFeeRate == null ? t('order.payment_slow_unknown')
    : info.feeRate < info.usualFeeRate ? t('order.payment_slow_fee', { rate: info.feeRate.toFixed(1), usual: info.usualFeeRate })
      : t('order.payment_slow_network');
  await guild.log(client, new Card().text(t('order.payment_slow_staff', { id: o.id, coin: coin?.label || o.coin, minutes: Math.round((at - o.pay_seen_at) / 60000), why, link: txLinkText(coin, info), buyer: buyerAt(o) })).payload(), 'orders');
  const ch = o.channel_id && (await client.channels.fetch(o.channel_id).catch(() => null));
  if (ch) await ch.send({ ...new Card().text(t('order.payment_slow_msg', { user: `<@${o.user_id}>`, id: o.id, coin: coin?.label || o.coin })).payload(), allowedMentions: { users: [o.user_id] } }).catch((e) => console.error('slow payment note', e.message));
  return true;
}

/** One log line per delivered crypto order with every time on it, so a slow one is easy to explain later. */
async function logTimeline(orderId) {
  const o = orders.get(orderId);
  if (!o || o.status !== 'delivered' || o.provider !== 'wallet') return null;
  const info = await payInfo(o);
  const after = (ms) => (ms ? `+${Math.round((ms - o.created_at) / 1000)}s` : 'unknown');
  const line = `Order #${o.id} timeline (${o.coin}): opened ${new Date(o.created_at).toISOString()}, payment seen ${after(o.pay_seen_at)}, confirmed on chain ${after(info?.confirmedAt || o.pay_confirmed_at)}, delivered ${after(o.paid_at)}, buyer told ${after(o.told_at)}${info?.tx ? `, tx ${info.tx}` : ''}`;
  console.log(line);
  return line;
}


const STATUS_KEY = { waiting: 'order.status_waiting', confirming: 'order.status_confirming', partial: 'order.status_partial' };
let polling = false;
const lastLook = new Map();
const ENDED_EVERY_MS = 2 * 60000;
const ENDED_PER_PASS = 10;
// BTC and LTC orders each have their own address to look up. The other coins share one lookup, so looking at more costs nothing.
const ownLookup = (o) => ['utxo', 'card'].includes(coinById(o.coin)?.kind || 'utxo');
/** Every open order first, then the ended ones, with a few of those that need their own lookup, longest ago first, so they never keep a paying buyer waiting. */
function toCheck() {
  const list = orders.watchable().filter((o) => payments.providers[o.provider] && o.provider !== 'manual');
  const looked = (o) => lastLook.get(o.id) || 0;
  const ended = list.filter((o) => o.status !== 'pending' && Date.now() - looked(o) >= ENDED_EVERY_MS)
    .sort((a, b) => (looked(a) || a.ended_at || a.created_at) - (looked(b) || b.ended_at || b.created_at));
  return [...list.filter((o) => o.status === 'pending'), ...ended.filter((o) => !ownLookup(o)), ...ended.filter(ownLookup).slice(0, ENDED_PER_PASS)];
}
const holdRetry = new Map();
const HOLD_RETRY_MS = 10 * 60000;
const applying = new Set();
/**
 * Acts on what a payment check said about an order: stops its timer, takes it back if it had ended, delivers it.
 * Returns what deliver returned, 'no_stock', 'no_stock_yet' or 'no_stock_partial' (paid late, still unconfirmed or too little), 'held', 'changed', 'busy', or the status itself.
 */
async function applyCheck(client, id, status) {
  if (applying.has(id)) return 'busy';
  applying.add(id);
  try {
    return await actOnCheck(client, id, status);
  } finally {
    applying.delete(id);
  }
}
async function actOnCheck(client, id, status) {
  let o = orders.get(id);
  if (!o || !['pending', 'expired', 'cancelled'].includes(o.status)) return 'changed';
  const ended = o.status !== 'pending';
  const seen = status === 'confirming' || status === 'partial' || status === 'paid';
  if (seen) {
    // Payment spotted: stop the 30 minute timer for good. The order only ends by delivery or staff.
    if (o.status === 'cancelled' && !o.pay_seen_at) {
      await guild.log(client, new Card().text(`Order #${o.id} was cancelled, but a payment for it just showed up. The bot will deliver it if there's stock at the price they paid. ${buyerAt(o)}`).payload(), 'actions');
    }
    const reopen = ended && status !== 'paid' && !(o.pay_seen_at && cards.isCard(o.coin));
    if (reopen && !orders.rereserve(o.id)) {
      const k = `latepay.${o.id}`;
      if (!setting.get(k)) {
        setting.set(k, '1');
        await guild.log(client, new Card().text(`Order #${o.id} got a ${status === 'partial' ? 'part payment' : 'payment'} after it ${o.status === 'cancelled' ? 'was cancelled' : 'expired'} and there's no stock to hold for it at the price they paid. Refund or deliver by hand${status === 'partial' ? '' : ' when it confirms'}. ${buyerAt(o)}`).payload(), 'actions');
      }
      return status === 'partial' ? 'no_stock_partial' : 'no_stock_yet';
    }
    if (reopen || !o.pay_seen_at) {
      orders.update(o.id, { pay_seen_at: o.pay_seen_at || Date.now(), ...(reopen ? { last_status: null } : {}) }); // null: its card still says it ended
      o = orders.get(o.id);
    }
  }
  if (status === 'paid') {
    if (o.status !== 'pending' && !orders.rereserve(o.id)) {
      db.prepare(`UPDATE orders SET status = 'paid_no_stock' WHERE id = ? AND status IN ('expired', 'cancelled')`).run(o.id);
      await guild.log(client, new Card().text(`Order #${o.id} was paid after it ${o.status === 'cancelled' ? 'was cancelled' : 'expired'} and there's no stock left at the price they paid. Refund or deliver by hand. ${buyerAt(o)}`).payload(), 'actions');
      return 'no_stock';
    }
    if (o.last_status === 'check_hold') {
      if (Date.now() - (holdRetry.get(o.id) || 0) < HOLD_RETRY_MS) return 'held';
      holdRetry.set(o.id, Date.now());
    }
    const went = await deliver(client, o.id, cards.isCard(o.coin) ? { still: () => payments.providers[o.provider].covered(orders.get(o.id)) } : {});
    if (went === 'paused') await paidWhilePaused(client, orders.get(o.id));
    await logTimeline(o.id).catch(() => {});
    return went;
  } else if (o.status === 'pending' && (status === 'expired' || status === 'failed')) {
    if (cards.isCard(o.coin)) await cardWatch().takenBackBefore(client, o, editOrderCard);
    else await expire(client, o);
  } else if (cards.isCard(o.coin) && status === 'waiting' && o.pay_seen_at) {
    return status; // a payment was there and can't be read right now: never back to "waiting for payment"
  } else if (o.status === 'pending' && status !== o.last_status && STATUS_KEY[status] && o.last_status !== 'check_hold') {
    orders.update(o.id, { last_status: status });
    await editOrderCard(client, orders.get(o.id), STATUS_KEY[status]);
    if (status === 'confirming' || status === 'partial') await paymentSeenNote(client, o, status);
  } else if (o.status === 'pending' && status === 'partial' && cards.isCard(o.coin)) {
    await paymentSeenNote(client, o, status); // again until staff got it: only they can sort out a wrong amount
  } else if (o.status === 'pending' && status === 'confirming') {
    await slowPaymentNote(client, o);
  }
  return status;
}

const DAY_MS = 24 * 3600000;
/** Staff were already told about this order's payment and may have refunded it, so only someone who can mark orders paid may deliver it now. */
const maybeRefunded = (o) => o.status === 'paid_no_stock' || (o.status === 'cancelled' && Boolean(o.pay_seen_at)) || Boolean(setting.get(`latepay.${o.id}`))
  || Boolean(db.prepare('SELECT 1 FROM settings WHERE key LIKE ?').get(`stray.utxo.${o.id}.%`));
/**
 * /order recheck: looks for an order's crypto payment again, in every place the bot can read, and finishes the order if it's there.
 * Nothing is delivered without a confirmed payment for this order. Returns applyCheck's answer, or why it didn't get that far.
 */
async function recheck(client, id, { canMarkPaid = false } = {}) {
  const o = orders.get(id);
  if (o.status === 'delivered') return 'delivered_before';
  if (o.provider !== 'wallet' || !o.payment_id) return 'not_crypto';
  const ended = o.status !== 'pending';
  if (ended && o.credit_cents > 0) return 'credit_returned'; // the credit part went back to the buyer
  // ETH, tokens and SOL share one address, and after a day another order may be waiting for the same amount.
  if (ended && coinById(o.coin)?.kind !== 'utxo' && o.created_at < Date.now() - DAY_MS) return 'too_old';
  let status;
  try {
    status = await payments.providers.wallet.check(o, { everySource: true });
  } catch (e) {
    console.error(`recheck #${id}`, e.message);
    return 'unreachable';
  }
  if (status === 'waiting') return 'waiting';
  if (!canMarkPaid && maybeRefunded(orders.get(id))) return 'maybe_refunded';
  if (orders.get(id).status === 'paid_no_stock' && !orders.rereserve(id)) return 'no_stock';
  return applyCheck(client, id, status);
}

async function pollPayments(client) {
  if (polling) return;
  polling = true;
  try {
    let cardsDown = false;
    for (const snap of toCheck()) {
      if (cardsDown && cards.isCard(snap.coin)) continue; // one slow answer is enough: coin buyers behind it shouldn't wait
      if (snap.status !== 'pending') lastLook.set(snap.id, Date.now());
      let status;
      const startedAt = Date.now();
      try {
        status = await payments.providers[snap.provider].check(snap);
        checkedAt.set(snap.id, startedAt);
        coinDown.delete(snap.coin);
      } catch (e) {
        console.error(`check #${snap.id}`, e.message);
        if (cards.isCard(snap.coin)) cardsDown = true;
        checkedAt.delete(snap.id);
        await noteCoinDown(client, snap.coin);
        continue;
      }
      try {
        await applyCheck(client, snap.id, status);
      } catch (e) {
        console.error(`poll #${snap.id}`, e);
      }
    }
    await reportStrays(client);
  } finally {
    polling = false;
  }
}

// Whether payments can be checked at all. In memory: after a restart nothing expires until it has been checked again.
const checkedAt = new Map(); // order id -> when its last payment check that got an answer began
const coinDown = new Map(); // coin id -> { since, last, told }
const DOWN_ALERT_MS = 5 * 60000;
/** Failing now, not once long ago with nothing to check since. */
const isDown = (coinId) => Date.now() - (coinDown.get(coinId)?.last || 0) < DOWN_ALERT_MS;
async function noteCoinDown(client, coinId) {
  const d = isDown(coinId) ? coinDown.get(coinId) : { since: Date.now(), told: false };
  d.last = Date.now();
  coinDown.set(coinId, d);
  if (d.told || Date.now() - d.since < DOWN_ALERT_MS) return;
  const posted = await guild.log(client, new Card().text(`The bot hasn't been able to check ${coinById(coinId)?.label || coinId} payments for ${Math.round((Date.now() - d.since) / 60000)} minutes. Open orders in that coin won't expire until it can, and paid ones deliver by themselves once it's back. The reason is in the bot's log.`).payload(), 'actions');
  if (posted) d.told = true;
}
const BUSY_GRACE_MS = 30 * 60000;
/** True if this order's payment was looked for after its time ran out, so ending it can't throw away a payment nobody saw. */
function checkedSinceDue(o) {
  const prov = payments.providers[o.provider];
  if (!o.payment_id || !prov || o.provider === 'manual') return true;
  if (prov.busy?.(o.id) && Date.now() < o.expires_at + BUSY_GRACE_MS) return false; // the bank is deciding right now
  return (checkedAt.get(o.id) || 0) >= o.expires_at;
}

let lastStrayLook = 0;
async function reportStrays(client) {
  const prov = payments.providers.wallet;
  if (!prov?.strays || Date.now() - lastStrayLook < ENDED_EVERY_MS) return;
  lastStrayLook = Date.now();
  let found = [];
  try { found = await prov.strays(); } catch (e) { return console.warn('stray payments:', e.message); }
  for (const x of found) {
    let text;
    if (x.order) {
      text = `${x.amount} ${x.coin.label} came in for order #${x.order.id} (${buyerTag(x.order.user_id)}, ${x.order.status}) ${['delivered', 'paid_no_stock'].includes(x.order.status) ? 'on top of its price' : 'after it ended'}. Nothing was delivered for it. Refund it, or deliver by hand.${whereIs(x.order)}`;
    } else if (x.amount === null) {
      text = `A ${x.coin.label} transaction touched the shop wallet that the bot can't read, so it doesn't know who paid what. Check it by hand: \`${x.tx}\`.`;
    } else {
      const near = x.closest ? ` The closest order is #${x.closest.id} (${buyerTag(x.closest.user_id)}, ${x.closest.status}), which expected ${x.closestAmount} ${x.coin.label}. If it's theirs, \`/order deliver id:${x.closest.id}\`.` : '';
      text = `${x.amount} ${x.coin.label} came into the shop wallet but doesn't match any order's amount, so nothing was delivered. Transaction: \`${x.tx}\`.${near}`;
      if (x.closest) setting.set(`keepticket.${x.closest.id}`, '1');
    }
    if (await guild.log(client, new Card().text(text).payload(), 'actions')) prov.markStray(x.key);
  }
}

async function expire(client, o) {
  if (!orders.release(o.id, 'expired', { unpaid: true })) return;
  await editOrderCard(client, orders.get(o.id), 'order.status_expired');
  refreshShop(client);
}

async function expireOrders(client) {
  for (const o of orders.expired()) if (checkedSinceDue(o)) await expire(client, o);
}

const TICKET_KEEP_MS = 60 * 60000;
const TICKETS_WARN_AT = 40;
let cleaningTickets = false;
/** Deletes the tickets of orders that ended unpaid over an hour ago, unless someone wrote in them. Warns staff as the category fills up. */
async function clearDeadTickets(client) {
  if (cleaningTickets) return;
  cleaningTickets = true;
  try {
    for (const o of orders.deadTickets(Date.now() - TICKET_KEEP_MS)) {
      if (setting.get(`keepticket.${o.id}`) || setting.get(`latepay.${o.id}`) || isDown(o.coin)) continue;
      const ch = await client.channels.fetch(o.channel_id).catch((e) => (e?.code === 10003 ? 'gone' : null));
      if (!ch) continue;
      if (ch !== 'gone') {
        const msgs = await ch.messages.fetch({ limit: 100 }).catch(() => null);
        if (!msgs) continue;
        if ([...msgs.values()].some((m) => !m.author?.bot)) { setting.set(`keepticket.${o.id}`, '1'); continue; } // a conversation: staff close it
        const cur = orders.get(o.id);
        if (!cur || !['expired', 'cancelled'].includes(cur.status) || cur.pay_seen_at || setting.get(`keepticket.${o.id}`) || setting.get(`latepay.${o.id}`)) continue;
        if (!(await ch.delete().then(() => true).catch((e) => { console.error(`ticket #${o.id}`, e.message); return false; }))) continue;
      }
      orders.update(o.id, { ticket_closed: 1 });
    }
    const cat = guild.get('tickets');
    const g = cat && (await client.channels.fetch(cat).catch(() => null))?.guild;
    const n = g ? guild.categoryCount(g, cat) : 0;
    if (n < TICKETS_WARN_AT) { if (n) setting.set('ticketsfull', null); return; }
    if (setting.get('ticketsfull')) return;
    const posted = await guild.log(client, new Card().text(`The tickets category has ${n} channels and Discord allows ${guild.CATEGORY_LIMIT}. Close finished tickets to make room. Once it's full, new tickets open outside the category.`).payload(), 'actions');
    if (posted) setting.set('ticketsfull', '1');
  } finally {
    cleaningTickets = false;
  }
}

// ---------- vouch ----------
function vouchCard(v) {
  const top = [
    t('vouch.card_header', { brand: t('brand.name'), number: v.number }),
    v.item || t('vouch.card_item', { qty: v.qty, product: v.product }),
    v.userId ? t('vouch.card_user', { mention: `<@${v.userId}>`, username: v.username }) : t('vouch.website_buyer'),
  ].join('\n');
  const card = new Card().banner('strip-vouch');
  return (v.avatar ? card.section(top, v.avatar) : card.text(top))
    .divider()
    .text(t('vouch.card_comment', { comment: v.comment.replace(/\n/g, ' ') }))
    .text(t('vouch.card_footer', { date: `<t:${Math.floor(v.when / 1000)}:D>` }));
}

/**
 * Vouch cards posted before the amount paid was taken off them are edited to the new card, a few seconds apart.
 * Only messages the bot posted and saved against a vouch are touched. Returns how many it edited.
 */
async function redoVouchCards(client, gapMs = 2500) {
  const old = vouches.oldCards();
  const chId = old.length && guild.get('vouches');
  const ch = chId && (await client.channels.fetch(chId).catch(() => null));
  if (!ch) return 0;
  let edited = 0;
  for (const v of old) {
    try {
      const msg = await ch.messages.fetch(v.message_id).catch((e) => (e?.code === 10008 ? 'gone' : null));
      if (msg === 'gone') { vouches.markCard(v.number); continue; }
      if (!msg || msg.author?.id !== client.user.id) continue;
      const o = orders.get(v.order_id);
      const u = await client.users.fetch(v.user_id).catch(() => null);
      const card = vouchCard({ number: v.number, qty: o?.quantity || 1, product: o ? orders.capeName(o) : 'cape', item: v.item, userId: v.user_id, username: u?.username || 'buyer',
        avatar: u?.displayAvatarURL({ extension: 'png', size: 256 }), comment: v.comment || '', when: v.created_at });
      await msg.edit({ ...asEdit(card.payload()), attachments: [] });
      vouches.markCard(v.number);
      edited++;
      await new Promise((res) => setTimeout(res, gapMs));
    } catch (e) {
      console.warn(`Vouch #${v.number} card: ${e.message}`);
    }
  }
  if (edited) console.log(`Vouches: took the amount off ${edited} posted vouch(es)`);
  return edited;
}

function vouchModal(customId) {
  const id = String(customId).includes(':') ? customId : `vouch:modal:${customId}`;
  return new ModalBuilder().setCustomId(id).setTitle(t('vouch.modal_title').slice(0, 45)).addLabelComponents(
    new LabelBuilder().setLabel(t('vouch.modal_label').slice(0, 45)).setTextInputComponent(
      new TextInputBuilder().setCustomId('comment').setStyle(TextInputStyle.Short).setMaxLength(120).setPlaceholder(t('vouch.modal_placeholder').slice(0, 100)).setRequired(true),
    ),
  );
}

// Discord sends an uploaded banner back as a cdn link.
const asUploadedFile = (media) => ({ url: `attachment://${decodeURIComponent(new URL(media.url).pathname.split('/').pop())}` });

async function closeVouchButton(client, message, customId) {
  if (!message?.components) return;
  const id = String(customId).includes(':') ? customId : `order:vouch:${customId}`;
  try {
    const components = JSON.parse(JSON.stringify(message.components), (key, v) => {
      if (v?.custom_id === id) return { ...v, label: t('order.vouched_button'), disabled: true };
      return v?.attachment_id && v.url ? asUploadedFile(v) : v;
    });
    const ch = await client.channels.fetch(message.channelId);
    await ch.messages.edit(message.id, { components, flags: V2 });
  } catch (e) {
    console.error(`vouch button ${id}`, e.message);
  }
}

/**
 * Posts an order's one vouch. Discord and the website both come through here, so an order can never vouch twice.
 * by: { name } for the website, plus { userId, username, avatar } for a Discord buyer. shown: the comment as Discord should read it.
 * item: optional staff-typed service label shown instead of `**{qty}x** {product}` and stored for the website.
 * Returns { number, channelId }, or { error: 'not_setup' | 'already' | 'failed' }. After 'failed' the order can try again.
 */
async function addVouch(client, o, by, comment, shown = comment, item = null) {
  const chId = guild.get('vouches');
  const ch = chId && (await client.channels.fetch(chId).catch(() => null));
  if (!ch) return { error: 'not_setup' };
  item = item || o.vouch_item || null;
  const number = vouches.claim(o, comment, by.name, item);
  if (!number) return { error: 'already' };
  try {
    const card = vouchCard({ number, qty: o.quantity, product: orders.capeName(o), item, userId: by.userId, username: by.username, avatar: by.avatar, comment: shown, when: Date.now() });
    // The nonce stops Discord posting it twice when a send that looked failed had in fact gone through.
    const msg = await ch.send({ ...card.payload(), nonce: `vouch-${o.id}`, enforceNonce: true });
    vouches.setMessage(number, msg.id);
    const { auto_vouch: auto } = orders.get(o.id);
    if (auto) await ch.messages.delete(auto).catch(() => {}); // the buyer's own words replace the automatic post
  } catch (e) {
    console.error(`order #${o.id} vouch`, e.message);
    vouches.giveBack(number);
    return { error: 'failed' };
  }
  return { number, channelId: ch.id };
}

function autoVouchCard(o) {
  const good = orderCodes(o.id).filter((c) => c.status === 'sold'); // not the ones that were refunded
  const items = [...new Set(good.map((c) => c.product_id))].map((productId) => ({ productId, quantity: good.filter((c) => c.product_id === productId).length }));
  return new Card().banner('strip-vouch')
    .text([t('vouch.auto_header', { brand: t('brand.name') }), t('vouch.card_item', { qty: o.good, product: orders.capeName(o, 'label', items) })].join('\n'))
    .divider()
    .text(t('vouch.auto_body', { hours: AUTO_VOUCH_HOURS }))
    .text(t('vouch.card_footer', { date: `<t:${Math.floor(o.paid_at / 1000)}:D>` }));
}

const AUTO_VOUCH_HOURS = Number(SHOP.autoVouchHours) || 0;
/**
 * Posts the sale in the vouches channel when the buyer hasn't vouched in time. It says it is automatic and doesn't name the buyer.
 * Orders already past their time when this first runs are left alone, so old sales don't flood the channel.
 */
async function autoVouches(client, at = Date.now()) {
  const chId = guild.get('vouches');
  if (!AUTO_VOUCH_HOURS || !chId) return 0;
  const due = at - AUTO_VOUCH_HOURS * 3600000;
  if (!setting.get('autovouch.from')) setting.set('autovouch.from', due);
  const list = orders.unvouched(Number(setting.get('autovouch.from')), due);
  const ch = list.length && (await client.channels.fetch(chId).catch(() => null));
  if (!ch) return 0;
  let posted = 0;
  for (const o of list) {
    if (!orders.claimAutoVouch(o.id)) continue;
    try {
      const msg = await ch.send({ ...autoVouchCard(o).payload(), nonce: `autovouch-${o.id}`, enforceNonce: true });
      orders.setAutoVouch(o.id, msg.id);
      posted++;
    } catch (e) {
      console.error(`order #${o.id} automatic vouch`, e.message);
      orders.setAutoVouch(o.id, null);
    }
  }
  return posted;
}

const logVouch = (client, o, number, who) =>
  guild.log(client, new Card().text(`Vouch #${number} from ${who} for order #${o.id} (${o.quantity}x ${orders.capeName(o)}, paid ${usdExact(o.total_cents)}).`).payload(), 'orders');

async function postVouch(interaction, orderId, comment) {
  const o = orders.get(orderId);
  const u = interaction.user;
  if (!o || o.user_id !== u.id) return interaction.reply(note(t('order.not_yours')));
  if (o.vouched) return interaction.reply(note(t('vouch.already')));
  const r = await addVouch(interaction.client, o, { name: nameOf(u), userId: u.id, username: u.username, avatar: u.displayAvatarURL({ extension: 'png', size: 256 }) }, comment, comment, o.vouch_item || null);
  if (r.error) return interaction.reply(note(t({ not_setup: 'common.not_setup', already: 'vouch.already', failed: 'vouch.failed' }[r.error])));
  await interaction.reply(note(t('vouch.thanks', { channel: `<#${r.channelId}>` })));
  await closeVouchButton(interaction.client, interaction.message, `order:vouch:${o.id}`);
  await logVouch(interaction.client, o, r.number, `<@${u.id}>`);
}

/** The order page's vouch box. comment is what the buyer typed, already cleaned to one line. */
async function webVouch(client, o, comment) {
  const r = await addVouch(client, o, { name: t('vouch.website_buyer') }, comment, forDiscord(comment));
  if (r.number) await logVouch(client, o, r.number, 'a website buyer');
  return r;
}

/** Staff `/order vouch`: posts the delivered card and the Vouch button. The buyer writes the vouch. */
async function staffVouch(interaction) {
  if (!guild.isStaff(interaction.member)) return interaction.reply(note(t('common.no_permission')));
  const service = oneLine(interaction.options.getString('service') || '');
  if (!service) return interaction.reply(note('Give a service or item name.'));
  if (service.length > 80) return interaction.reply(note('Service must be 80 characters or fewer.'));

  const channelId = interaction.channelId || interaction.channel?.id;
  const ch = interaction.channel;
  if (!ch?.send) return interaction.reply(note('Run this in the buyer\'s ticket.'));

  const id = interaction.options.getInteger('id');
  const buyerOpt = interaction.options.getUser('buyer');
  if (id != null && !orders.get(id)) return interaction.reply(note('No order with that number.'));
  const o = (id != null ? orders.get(id) : null) || (channelId ? orders.byChannel(channelId) : null);

  if (o) {
    if (o.status !== 'delivered') return interaction.reply(note(`Order #${o.id} is **${o.status}**. Only delivered orders can be vouched.`));
    if (o.vouched) return interaction.reply(note(`Order #${o.id} already has a vouch.`));
    orders.update(o.id, { vouch_item: service });
    const ping = String(o.user_id).startsWith('web:') ? [] : [o.user_id];
    try {
      await ch.send({ ...deliveredCard(o, deliveryHow()).payload(), allowedMentions: { users: ping } });
      await ch.send(vouchAskCard(o).payload());
    } catch (e) {
      console.error(`order #${o.id} vouch panels`, e.message);
      return interaction.reply(note('Couldn\'t post in this channel.'));
    }
    await guild.log(interaction.client, new Card().text(`<@${interaction.user.id}> asked ${buyerTag(o.user_id)} to vouch for order #${o.id} (${service}).`).payload(), 'orders');
    return interaction.reply(note(`Asked ${buyerTag(o.user_id)} to vouch for **${service}**.`));
  }

  const tk = channelId ? tickets.byChannel(channelId) : null;
  const buyerId = buyerOpt?.id || tk?.user_id;
  if (!buyerId) return interaction.reply(note('Run this in the buyer\'s ticket, or give a buyer.'));

  let sale = channelId ? serviceVouches.open(channelId, buyerId) : null;
  if (sale) serviceVouches.setService(sale.id, service);
  else {
    const saleId = serviceVouches.add(buyerId, service, channelId, tk?.id || null);
    sale = serviceVouches.get(saleId);
  }

  try {
    await ch.send({ ...serviceDeliveredCard(buyerId, service, tk).payload(), allowedMentions: { users: [buyerId] } });
    await ch.send(serviceVouchAskCard(sale.id).payload());
  } catch (e) {
    console.error(`service vouch ${sale.id} panels`, e.message);
    return interaction.reply(note('Couldn\'t post in this channel.'));
  }
  await guild.log(interaction.client, new Card().text(`<@${interaction.user.id}> asked <@${buyerId}> to vouch for ${service}.`).payload(), 'orders');
  return interaction.reply(note(`Asked <@${buyerId}> to vouch for **${service}**.`));
}

async function postServiceVouch(interaction, saleId, comment) {
  const sale = serviceVouches.get(saleId);
  const u = interaction.user;
  if (!sale || sale.user_id !== u.id) return interaction.reply(note(t('order.not_yours')));
  if (sale.vouched) return interaction.reply(note(t('vouch.already')));
  const chId = guild.get('vouches');
  const ch = chId && (await interaction.client.channels.fetch(chId).catch(() => null));
  if (!ch) return interaction.reply(note(t('common.not_setup')));
  if (!serviceVouches.claim(sale.id)) return interaction.reply(note(t('vouch.already')));
  const number = vouches.add(null, u.id, 0, comment, nameOf(u), sale.service);
  try {
    const card = vouchCard({
      number,
      item: sale.service,
      userId: u.id,
      username: u.username,
      avatar: u.displayAvatarURL({ extension: 'png', size: 256 }),
      comment,
      when: Date.now(),
    });
    const msg = await ch.send({ ...card.payload(), nonce: `vouch-svc-${sale.id}`, enforceNonce: true });
    vouches.setMessage(number, msg.id);
  } catch (e) {
    console.error(`service vouch #${number}`, e.message);
    vouches.giveBack(number);
    serviceVouches.giveBack(sale.id);
    return interaction.reply(note(t('vouch.failed')));
  }
  await interaction.reply(note(t('vouch.thanks', { channel: `<#${ch.id}>` })));
  await closeVouchButton(interaction.client, interaction.message, `vouch:svc:${sale.id}`);
  await guild.log(interaction.client, new Card().text(`Vouch #${number} from <@${u.id}> (${sale.service}).`).payload(), 'orders');
}

const nameOf = (u) => u.globalName || u.username;

/** Saves the buyer's name on vouches from before names were kept. Run at start; anyone Discord can't find is tried again next time. */
async function fillVouchNames(client) {
  for (const id of vouches.nameless()) {
    const u = await client.users.fetch(id).catch(() => null);
    if (u) vouches.setName(id, nameOf(u));
  }
}

// ---------- get staff from the website ----------
/**
 * The order page's version of the ticket's Get staff button. Once before delivery and once after, when it is a report on the order's codes.
 * message is what the buyer typed, already cleaned to one line.
 * Returns { ok } or { error: 'already' | 'failed' }. After 'failed' the buyer can try again.
 */
async function webProblem(client, o, message) {
  if (!orders.claimProblem(o.id)) return { error: 'already' };
  try {
    const report = o.status === 'delivered' && orderCodes(o.id).some((c) => c.status === 'sold');
    if (await (report ? require('./trust').webReport(client, o, message) : askStaff(client, o, message))) return { ok: true };
  } catch (e) {
    console.error(`order #${o.id} get staff`, e.message);
  }
  orders.releaseProblem(o);
  return { error: 'failed' };
}

function askStaff(client, o, message) {
  const role = guild.get('staffRole');
  const state = o.status !== 'pending' ? o.status.replace(/_/g, ' ') : o.pay_seen_at ? 'payment seen' : 'not paid yet';
  const card = new Card().text(t('order.problem_web_staff', { staff: role ? `<@&${role}>` : '', id: o.id, qty: o.quantity, product: orders.capeName(o), state, message: forDiscord(message) }));
  return guild.log(client, card.payload({ allowedMentions: { parse: [], roles: role ? [role] : [] } }), 'actions');
}

// ---------- staff: replace a bad code ----------
/** Codes on a delivered order, numbered the way the buyer saw them (1, 2, ...). */
const orderCodes = (orderId) => codes.forOrder(orderId).filter((c) => c.sold_at && (c.status === 'sold' || c.status === 'bad'));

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
    if (shopSwitch.paused()) return { error: PAUSED_TEXT };
    if (cardWatch().moneyGone(o.id)) return { error: 'The card payment for this order was refunded or charged back, so no other code is sent for it.' };
    db.prepare(`UPDATE codes SET status = 'bad' WHERE id = ?`).run(bad.id);
    const back = trust.clawBack(bad.id);
    const clawed = back.cents > 0;
    // Never replace a bad code with another one from the same supplier.
    const next = db.prepare(`SELECT id FROM codes WHERE product_id = ? AND status = 'available' AND supplier_id NOT IN (?, ?) AND price_cents <= ?
      ORDER BY price_cents ASC, id ASC LIMIT 1`).get(bad.product_id, bad.supplier_id, o.user_id, bad.price_cents);
    if (!next) codes.oweRefund(bad.id);
    if (!next) return { error: 'Marked bad, but there is no other code at the same price or less to replace it with.', clawed, back, supplier: bad.supplier_id, bad };
    db.prepare(`UPDATE codes SET status = 'sold', order_id = ?, sold_at = ? WHERE id = ?`).run(orderId, Date.now(), next.id);
    const row = db.prepare('SELECT * FROM codes WHERE id = ?').get(next.id);
    let soldTo = null;
    if (row.supplier_id !== 'house') {
      const share = Math.floor((row.price_cents * (100 - SHOP.houseCutPercent)) / 100);
      const hold = trust.saleHoldHours(row.supplier_id, o.coin);
      const immediate = hold <= 0 && !require('../db').funds.blocked(row.supplier_id);
      db.prepare(`INSERT INTO ledger (supplier_id, order_id, code_id, amount_cents, release_at, state) VALUES (?, ?, ?, ?, ?, ?)`).run(row.supplier_id, orderId, row.id, share, Date.now() + hold * 3600000, immediate ? 'released' : 'held');
      if (immediate) db.prepare('UPDATE suppliers SET balance_cents = balance_cents + ?, sold_count = sold_count + 1 WHERE user_id = ?').run(share, row.supplier_id);
      else db.prepare('UPDATE suppliers SET sold_count = sold_count + 1 WHERE user_id = ?').run(row.supplier_id);
      soldTo = { supplierId: row.supplier_id, productId: row.product_id, price: row.price_cents, share, hold, immediate, card: cards.isCard(o.coin) };
    }
    sales.record(row, o, soldTo?.share ?? 0, true);
    sales.splitFee(orderId);
    return { code: codes.reveal(row), n: orderCodes(orderId).findIndex((c) => c.id === row.id) + 1, clawed, back, supplier: bad.supplier_id, bad, order: o, soldTo };
  });
}

// ---------- interaction router ----------
async function handle(interaction) {
  const id = interaction.customId;
  const uid = interaction.user.id;

  if (id === 'shop:pick') {
    if (shopSwitch.paused()) return interaction.reply(note(t('shop.paused')));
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
  if (id.startsWith('shop:go:') || id.startsWith('shop:credit:')) {
    const pid = Number(id.split(':')[2]);
    const st = picks.get(uid);
    if (id.startsWith('shop:go:') && st?.coin !== 'credit') return openOrder(interaction, pid);
    if (!st || st.pid !== pid || !st.qty) return interaction.update(asEdit(chooser(uid, pid)));
    if (!creditConfig.canUse(uid, 'buying')) return interaction.reply(note('Capeify Credit buying is currently switched off.'));
    const avail = products.cheapest(pid, st.qty, uid);
    if (avail.length < st.qty) return interaction.update(asEdit(note(noStockText(pid, uid))));
    const total = withFee(avail.reduce((s, c) => s + c.price_cents, 0));
    const wallet = creditLedger.getWallet(uid);
    if (wallet.frozen) return interaction.reply(note('Your Capeify Credit wallet is currently frozen.'));
    if (wallet.available_cents < total) return interaction.reply(note(`Not enough Capeify Credit (${usdExact(wallet.available_cents)} available, need ${usdExact(total)}).`));
    const nonce = String(++creditConfirmSeq);
    pendingCreditConfirm.set(uid, { pid, qty: st.qty, totalCents: total, nonce, at: Date.now() });
    return interaction.update(asEdit(creditConfirmCard(uid, pid, st.qty, total, wallet, nonce)));
  }
  if (id.startsWith('shop:creditback:')) {
    pendingCreditConfirm.delete(uid);
    return interaction.update(asEdit(chooser(uid, Number(id.split(':')[2]))));
  }
  if (id.startsWith('shop:creditgo:')) {
    const [, , pid, nonce] = id.split(':');
    return openCreditOrder(interaction, Number(pid), nonce);
  }
  if (id.startsWith('shop:split:')) {
    const pid = Number(id.split(':')[2]);
    const st = picks.get(uid);
    if (!st || st.pid !== pid || !st.qty || !st.coin || cards.isCard(st.coin)) return interaction.update(asEdit(chooser(uid, pid)));
    if (!creditConfig.canUse(uid, 'split')) return interaction.reply(note('Credit + crypto checkout is currently switched off.'));
    const avail = products.cheapest(pid, st.qty, uid);
    if (avail.length < st.qty) return interaction.update(asEdit(note(noStockText(pid, uid))));
    const total = withFee(avail.reduce((s, c) => s + c.price_cents, 0));
    const wallet = creditLedger.getWallet(uid);
    if (wallet.frozen) return interaction.reply(note('Your Capeify Credit wallet is currently frozen.'));
    const split = computeSplit(total, wallet.available_cents);
    if (!split) return interaction.reply(note('This order cannot be split with your current Capeify Credit balance.'));
    const coin = coinById(st.coin);
    const nonce = String(++creditConfirmSeq);
    pendingCreditConfirm.set(uid, { pid, qty: st.qty, totalCents: total, coin: coin.id, creditCents: split.creditCents, cryptoCents: split.cryptoCents, adjusted: split.adjusted, nonce, at: Date.now() });
    return interaction.update(asEdit(splitConfirmCard(uid, pid, st.qty, total, coin, split, wallet, nonce)));
  }
  if (id.startsWith('shop:splitgo:')) {
    const [, , pid, nonce] = id.split(':');
    return openSplitOrder(interaction, Number(pid), nonce);
  }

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
      if (!guild.canMarkPaid(interaction.user)) return interaction.reply(note(t('common.mark_paid_only', { user: [...guild.MARK_PAID][0] })));
      await interaction.deferUpdate();
      if ((await deliver(interaction.client, o.id)) === 'paused') await interaction.followUp(note(PAUSED_TEXT));
      return;
    }
    if (action === 'force') {
      if (!staff) return interaction.reply(note(t('common.no_permission')));
      if (o.status === 'delivered') return interaction.reply(note(t('order.already_delivered')));
      if (!guild.canHandDeliver(interaction.user, o)) return interaction.reply(note(t('common.mark_paid_only', { user: [...guild.MARK_PAID][0] })));
      await interaction.deferUpdate();
      const r = await deliver(interaction.client, o.id, { force: true });
      if (r === 'short') return interaction.followUp(note(t('order.force_short', { id: o.id })));
      if (r === 'taken_back') return interaction.followUp(note(takenBackText(o.id)));
      if (r === 'paused') return interaction.followUp(note(PAUSED_TEXT));
      return;
    }
    if (action === 'problem') {
      // Buyer on a delivered order: report form (wrong cape, used, invalid). Freezes the supplier's money.
      if (o.status === 'delivered' && owner) return require('./trust').openReport(interaction, o);
      const role = guild.get('staffRole');
      await interaction.reply(note(t('order.problem_sent')));
      const ping = { content: t('order.problem_staff', { staff: role ? `<@&${role}>` : '', user: `<@${o.user_id}>`, id: o.id }), allowedMentions: { roles: role ? [role] : [], users: [o.user_id] } };
      if (o.status !== 'delivered') {
        setting.set(`keepticket.${o.id}`, '1'); // they're waiting for an answer here
        return interaction.channel.send(ping);
      }
      // Deal may have gone wrong: freeze the supplier's money on this order until staff look at it.
      const frozeLine = await funds.holdOrder(interaction.client, o.id, 'bot', '', { quiet: true });
      await interaction.channel.send(ping);
      return guild.log(interaction.client, new Card().text(`${buyerTag(o.user_id)} hit Get staff on delivered order #${o.id} <#${o.channel_id}>.\n${frozeLine}`).row(funds.releaseButton(o.id), funds.freezeButton(o.id)).payload(), 'actions');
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
  if (id.startsWith('vouch:svcmodal:')) {
    return postServiceVouch(interaction, Number(id.split(':')[2]), interaction.fields.getTextInputValue('comment').trim());
  }
  if (id.startsWith('vouch:svc:')) {
    const sale = serviceVouches.get(Number(id.split(':')[2]));
    if (!sale || sale.user_id !== uid) return interaction.reply(note(t('order.not_yours')));
    if (sale.vouched) return interaction.reply(note(t('vouch.already')));
    return interaction.showModal(vouchModal(`vouch:svcmodal:${sale.id}`));
  }
  if (id.startsWith('vouch:modal:')) {
    return postVouch(interaction, Number(id.split(':')[2]), interaction.fields.getTextInputValue('comment').trim());
  }
}

module.exports = { PAUSED_TEXT, takenBackText, autoVouches, redoVouchCards, fillVouchNames, webVouch, staffVouch, webProblem, tellSupplierSold, DELIVERY_MODES, deliveryMode, sendCodesToBuyer, askForVouch, codeLines, clearHalfOpened, liveOpenOrder, deliveredCard, vouchAskCard, serviceDeliveredCard, serviceVouchAskCard, vouchCard, chooser, computeSplit, shopPanel, refreshShop, handle, pollPayments, expireOrders, clearDeadTickets, finishDeliveries, deliver, recheck, replaceCode, replaceById, orderCodes, orderCard, screenOrder, _screenOrder: screenOrder, _test: { holdRetry, checkedAt, coinDown, slowPaymentNote, logTimeline } };
