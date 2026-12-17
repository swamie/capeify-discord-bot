// Supplier program: apply (opens a private application ticket), list codes, set prices, balances and payouts.
// Approved suppliers get a "supplier desk": a private channel with a panel that has every tool on buttons.
const { ModalBuilder, TextInputBuilder, TextInputStyle, LabelBuilder, StringSelectMenuBuilder, MessageFlags } = require('discord.js');
const config = require('../../config.json');
const { Card, button, note, usd, usdExact, ButtonStyle, t, asEdit, coinById } = require('../ui');
const { buyerFee, withFee, feePercent } = require('../fees');
const { db, products, codes, suppliers, setting, funds, tickets, trust } = require('../db');
const guild = require('../guild');
const { refreshShop } = require('./shop');
const vet = require('./trust');
const codecheck = require('../codecheck');
const payouts = require('../payments/payouts');
const { notifySupplier } = require('./notify');
const prices = require('./prices');

const SHOP = config.shop;
const TR = config.trust || {};
const vars = () => ({ min: usd(SHOP.minPayoutUsd * 100), cut: SHOP.houseCutPercent, hold: SHOP.supplierHoldHours, newhold: TR.newSupplierHoldHours, trusted: TR.trustedAfterSales, maxlive: TR.newSupplierMaxListed, strikes: TR.strikesToBan, minpayout: usd(SHOP.minPayoutUsd * 100) });
const stamp = (ms = Date.now()) => `<t:${Math.floor(ms / 1000)}:f>`;

function supplierPanel() {
  return new Card().banner('supplier').text(t('supplier.title')).text(t('supplier.body')).divider()
    .text(t('supplier.howitworks', vars())).divider().text(t('supplier.fees', vars()))
    .row(button('sup:apply', t('supplier.apply_button'), ButtonStyle.Success, '📦')).text(t('brand.footer'));
}

const input = (id, label, style = TextInputStyle.Short, required = true, max = 400) =>
  new LabelBuilder().setLabel(label.slice(0, 45)).setTextInputComponent(new TextInputBuilder().setCustomId(id).setStyle(style).setRequired(required).setMaxLength(max));

/** Supplier terms the applicant has to accept before the application form opens. */
function applyModal() {
  return new ModalBuilder().setCustomId('sup:applymodal').setTitle(t('supplier.apply_modal_title').slice(0, 45)).addLabelComponents(
    input('q1', t('supplier.apply_q1')),
    input('q2', t('supplier.apply_q2')),
    input('q3', t('supplier.apply_q3'), TextInputStyle.Paragraph, false, 1000),
  );
}

function addModal(house, prefill = null) {
  const prods = products.all();
  const select = new StringSelectMenuBuilder().setCustomId('product').setRequired(true)
    .addOptions(prods.slice(0, 25).map((p) => ({ label: p.name.slice(0, 100), value: String(p.id), emoji: require('../capes').selectEmoji(p), default: prefill?.pid === p.id })));
  const price = new TextInputBuilder().setCustomId('price').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(10);
  const list = new TextInputBuilder().setCustomId('codes').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(4000);
  if (prefill) {
    price.setValue((prefill.cents / 100).toFixed(2));
    list.setValue(prefill.pasted.join('\n').slice(0, 4000));
  }
  return new ModalBuilder().setCustomId(`sup:addmodal:${house ? 'house' : 'me'}`).setTitle(t('supply.add_modal_title').slice(0, 45)).addLabelComponents(
    new LabelBuilder().setLabel(t('supply.add_product_label').slice(0, 45)).setStringSelectMenuComponent(select),
    new LabelBuilder().setLabel(t('supply.add_price_label').slice(0, 45)).setDescription(t('supply.add_price_help', { pct: feePercent() }).slice(0, 100)).setTextInputComponent(price),
    new LabelBuilder().setLabel(t('supply.add_codes_label').slice(0, 45)).setTextInputComponent(list),
  );
}

// ---------- listing check: the itemised price before anything goes on sale ----------
const pendingListings = new Map(); // supplier id -> { pid, cents, pasted, at } waiting for "List them"
const PENDING_MS = 15 * 60000;
const listingBusy = new Set(); // suppliers whose codes are being checked right now
let listingSeq = 0;

/** "45 seconds", "3 minutes". */
const humanTime = (sec) => (sec < 60 ? `${Math.max(5, Math.ceil(sec / 5) * 5)} seconds` : `${Math.ceil(sec / 60)} minute${Math.ceil(sec / 60) === 1 ? '' : 's'}`);

/**
 * Itemised price of one code at `cents`: the supplier's price, Capeify's fee (the buyer pays it on top), the final
 * price on the market, what the supplier gets per sale, and where that puts them against everyone else.
 */
function priceBreakdown(uid, pid, cents) {
  const fee = buyerFee(cents);
  const others = codes.lowestOthers(uid, pid);
  const rank = others == null ? t('supply.check_rank_alone')
    : cents < others ? t('supply.check_rank_first', { next: usdExact(withFee(others)) })
      : cents === others ? t('supply.check_rank_tie', { market: usdExact(withFee(others)) })
        : t('supply.check_rank_behind', { market: usdExact(withFee(others)), listed: usdExact(others) });
  return t('supply.check_lines', {
    price: usdExact(cents), fee: usdExact(fee), pct: feePercent(), feemin: usdExact(Math.round(SHOP.buyerFeeMinUsd * 100)), market: usdExact(cents + fee),
    yours: usdExact(Math.floor((cents * (100 - SHOP.houseCutPercent)) / 100)), cut: SHOP.houseCutPercent, rank,
  });
}

function listingCheck(uid, l, { count, review, extra = '' }) {
  const p = products.get(l.pid);
  const k = `${uid}:${l.nonce}`; // this card's own id: an older card's buttons can't act on a newer listing
  return new Card().text(t('supply.check_title', { count, cape: p?.label || 'cape' })).text(priceBreakdown(uid, l.pid, l.cents))
    .text(review ? t('supply.check_review') : '').text(extra).text(t('supply.check_footer'))
    .row(
      button(`sup:list:go:${k}`, t('supply.check_go'), ButtonStyle.Success),
      button(`sup:list:edit:${k}`, t('supply.check_edit'), ButtonStyle.Secondary),
      button(`sup:list:cancel:${k}`, t('supply.check_cancel'), ButtonStyle.Secondary),
    );
}

const isApproved = (id) => suppliers.get(id)?.status === 'approved';
// Suppliers must press "I agree to the rules" (min payout and all) before they can list, use their desk or cash out.
const agreedKey = (id) => `suprules.${id}`;
const agreedAt = (id) => Number(setting.get(agreedKey(id))) || null;
const canSell = (id) => isApproved(id) && Boolean(agreedAt(id));

function parsePrice(raw) {
  const n = Number(String(raw).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n < SHOP.minPriceUsd || n > SHOP.maxPriceUsd) return null;
  return Math.round(n * 100);
}

// ---------- slash command: /supply ----------
async function command(interaction) {
  const sub = interaction.options.getSubcommand();
  const uid = interaction.user.id;

  if (!isApproved(uid)) return interaction.reply(note(t('supplier.not_supplier')));
  if (sub === 'panel') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const ch = await deskChannel(interaction.guild, interaction.user);
    if (!ch) return interaction.editReply(asEdit(note(t('common.not_setup'))));
    // Not agreed yet: the rules come first, the desk opens once they press the button.
    if (!agreedAt(uid)) {
      await ch.send({ ...rulesCard(uid).payload(), allowedMentions: { users: [uid] } });
      return interaction.editReply(asEdit(note(t('apply.agree_first_here', { channel: `<#${ch.id}>` }))));
    }
    await postPanel(ch, uid);
    return interaction.editReply(asEdit(note(t('desk.opened', { channel: `<#${ch.id}>` }))));
  }
  if (!agreedAt(uid)) return interaction.reply(note(t('apply.agree_first')));
  if (sub === 'add') return interaction.showModal(addModal(false));

  if (sub === 'list') {
    const rows = codes.listingsFor(uid);
    const body = rows.length ? rows.map((r) => t('supply.list_line', { product: products.get(r.product_id)?.label || r.product, price: usd(r.price_cents), count: r.count })).join('\n') : t('supply.list_empty');
    return interaction.reply(new Card().text(t('supply.list_title')).text(body).payload({ ephemeral: true }));
  }
  if (sub === 'balance') {
    const s = suppliers.get(uid);
    return interaction.reply(note(t('supply.balance', { min: usd(SHOP.minPayoutUsd * 100), available: usd(s.balance_cents), pending: usd(suppliers.pendingCents(uid)), sold: s.sold_count })));
  }
  if (sub === 'price' || sub === 'remove') {
    const pid = Number(interaction.options.getString('cape'));
    const p = products.get(pid);
    if (!p) return interaction.reply(note(t('common.error')));
    if (sub === 'remove') {
      const n = codes.pull(uid, pid);
      refreshShop(interaction.client);
      refreshPanel(interaction.client, uid);
      if (n) await logPull(interaction.client, uid, p, n, []);
      return interaction.reply(note(t('supply.removed', { count: n, product: p.label })));
    }
    return setPrice(interaction, uid, p, parsePrice(interaction.options.getNumber('price')));
  }
  if (sub === 'payout') {
    const coin = coinById(interaction.options.getString('coin'));
    return interaction.reply(note(await payout(interaction.client, uid, coin, interaction.options.getString('address').trim())));
  }
}

/** /house is gone: house stock is listed from a supplier desk like anyone else's. Kept for an old cached command. */
async function houseCommand(interaction) {
  return interaction.reply(note(t('supply.house_gone')));
}

/** Set price from /supply price or the desk form: every one of their codes for that cape moves to the new price. */
async function setPrice(interaction, uid, p, cents) {
  if (!cents) return interaction.reply(note(t('supply.bad_price', { min: usd(SHOP.minPriceUsd * 100), max: usd(SHOP.maxPriceUsd * 100) })));
  const from = codes.lowestOf(uid, p.id);
  const n = codes.reprice(uid, p.id, cents);
  if (n && from !== cents) prices.note(p.id, { uid, kind: 'price', from, to: cents, count: n });
  refreshShop(interaction.client);
  const busy = codes.reservedFor(uid, p.id);
  await interaction.reply(note([t('supply.price_updated', { count: n, product: p.label, price: usd(cents) }), n ? priceBreakdown(uid, p.id, cents) : '', busy ? t('supply.price_reserved', { count: busy }) : ''].filter(Boolean).join('\n')));
  await refreshPanel(interaction.client, uid);
  if (n) await pingUndercut(interaction.client, p.id, cents, uid).catch((e) => console.warn('undercut', e.message));
}

/** Cashes out the whole ready balance. Returns the text to show the supplier. */
async function payout(client, uid, coin, address) {
  if (!coin || !address) return t('common.error');
  if (funds.blocked(uid)) return t('supply.payout_paused');
  const s = suppliers.get(uid);
  const min = SHOP.minPayoutUsd * 100;
  if (s.balance_cents < min) return t('supply.payout_low', { min: usd(min), available: usd(s.balance_cents) });
  const amount = s.balance_cents;
  const pid = suppliers.requestPayout(uid, amount, coin.id, address);
  if (!pid) return t('common.error');
  const msg = await guild.log(client, payoutCard(suppliers.payout(pid)).payload(), 'actions');
  if (!msg) {
    // Staff would never see it (no log channel, or Discord refused the post): undo it so the money isn't stuck.
    suppliers.resolvePayout(pid, false);
    db.prepare(`UPDATE payouts SET status = 'failed' WHERE id = ?`).run(pid);
    console.error(`payout #${pid}: couldn't post the staff card, request undone`);
    return t('supply.payout_not_posted');
  }
  suppliers.setPayoutMsg(pid, `${msg.channelId}:${msg.id}`);
  refreshPanel(client, uid);
  return t('supply.payout_sent', { amount: usd(amount), coin: coin.label });
}

// ---------- application ticket ----------
const appKey = (uid) => `supapp.${uid}`; // "channelId:messageId" of the application card
const deskKey = (uid) => `supch.${uid}`; // the supplier's private channel
const panelKey = (uid) => `suppanel.${uid}`; // "channelId:messageId" of their desk panel

/** The application card. status: null (waiting, shows Accept/Decline) or a line saying who decided. */
function applicationCard(uid, a, status) {
  const c = new Card().text(t('apply.ticket_title'))
    .text(t('apply.ticket_details', {
      mention: `<@${uid}>`, capes: a.q1 || '-', amount: a.q2 || '-', note: a.q3 || '-',
      strikes: trust.strikesSince(uid, 30 * 86400000), applied: stamp(a.at),
    }));
  if (status) return c.divider().text(status);
  return c.divider().text(t('apply.ticket_welcome', { mention: `<@${uid}>` }))
    .row(button(`sup:t:accept:${uid}`, t('apply.accept_button'), ButtonStyle.Success, '✅'), button(`sup:t:decline:${uid}`, t('apply.decline_button'), ButtonStyle.Danger));
}

function rulesCard(uid, readAt) {
  const c = new Card().text(t('apply.rules_title')).text(t('apply.rules', vars()));
  if (readAt) return c.divider().text(t('apply.rules_read', { mention: `<@${uid}>`, time: stamp(readAt) }));
  return c.row(button(`sup:t:read:${uid}`, t('apply.rules_button'), ButtonStyle.Success, '📜'));
}

/** Old staff-log application card, used when the bot can't open a ticket channel. */
async function applyToStaffLog(interaction, uid, a) {
  await guild.log(interaction.client, new Card().text(t('supplier.app_staff', { mention: `<@${uid}>`, username: interaction.user.username, q1: a.q1, q2: a.q2, q3: a.q3 }))
    .row(button(`sup:approve:${uid}`, t('supplier.approve_button'), ButtonStyle.Success), button(`sup:deny:${uid}`, t('supplier.deny_button'), ButtonStyle.Danger)).payload(), 'actions');
}

async function openApplication(interaction) {
  const uid = interaction.user.id;
  const f = (k) => interaction.fields.getTextInputValue(k) || '-';
  const a = { q1: f('q1'), q2: f('q2'), q3: f('q3'), at: Date.now() };
  suppliers.setStatus(uid, 'pending');
  if (!guild.ready() || !interaction.guild) {
    await applyToStaffLog(interaction, uid, a);
    return interaction.reply(note(t('supplier.apply_sent')));
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  let ch;
  try {
    ch = await guild.openTicket(interaction.guild, `supplier-${interaction.user.username}`, [uid], guild.get('supplierTickets'));
  } catch (e) {
    console.error('supplier ticket', e.message);
    await applyToStaffLog(interaction, uid, a);
    return interaction.editReply(asEdit(note(t('supplier.apply_sent'))));
  }
  const tid = tickets.add('supplier', uid, a);
  tickets.setChannel(tid, ch.id);
  setting.set(deskKey(uid), ch.id);
  const msg = await ch.send(applicationCard(uid, a).payload());
  setting.set(appKey(uid), `${ch.id}:${msg.id}`);
  const role = guild.get('staffRole');
  await ch.send({ content: `<@${uid}>${role ? ` <@&${role}>` : ''}`, allowedMentions: { users: [uid], roles: role ? [role] : [] } });
  await guild.log(interaction.client, new Card().text(t('apply.staff_log', { mention: `<@${uid}>`, channel: `<#${ch.id}>` })).payload(), 'actions');
  return interaction.editReply(asEdit(note(t('apply.opened', { channel: `<#${ch.id}>` }))));
}

/** Rewrites the application card with who decided, so the buttons go away. */
async function closeApplicationCard(client, uid, status) {
  const [chId, msgId] = (setting.get(appKey(uid)) || '').split(':');
  if (!chId) return;
  const ch = await client.channels.fetch(chId).catch(() => null);
  const msg = ch && (await ch.messages.fetch(msgId).catch(() => null));
  const tk = ch && tickets.byChannel(ch.id);
  const a = tk ? JSON.parse(tk.data || '{}') : {};
  if (msg) await msg.edit({ ...asEdit(applicationCard(uid, a, status).payload()), attachments: [] }).catch(() => {});
}

// ---------- supplier desk (private channel + panel) ----------
/** The supplier's private channel: the one saved for them, or a new one. */
async function deskChannel(g, user) {
  if (!g) return null;
  const saved = setting.get(deskKey(user.id));
  const old = saved && (await g.channels.fetch(saved).catch(() => null));
  if (old) return old;
  if (!guild.ready()) return null;
  const ch = await guild.openTicket(g, `supplier-${user.username}`, [user.id], guild.get('supplierTickets')).catch((e) => { console.error('supplier desk', e.message); return null; });
  if (!ch) return null;
  const tid = tickets.add('supplier', user.id, { desk: true, at: Date.now() });
  tickets.setChannel(tid, ch.id);
  setting.set(deskKey(user.id), ch.id);
  return ch;
}

const pingsOn = (uid) => setting.get(`undercut.${uid}`) !== '0';

function panelCard(uid) {
  const s = suppliers.get(uid) || { balance_cents: 0 };
  const sold = suppliers.soldTotals(uid);
  const live = suppliers.liveCounts(uid);
  const listings = codes.listingsFor(uid);
  const wallets = suppliers.addresses(uid);
  const min = SHOP.minPayoutUsd * 100;
  const c = new Card()
    .text(t('desk.title', { mention: `<@${uid}>` }))
    .text(t('desk.money', { ready: usd(s.balance_cents), held: usd(suppliers.pendingCents(uid)), sold: sold.n, gross: usd(sold.gross), earned: usd(sold.earned), cut: SHOP.houseCutPercent }))
    .text(t('desk.live', { listed: live.available, review: live.review }) + (live.reserved ? `\n${t('desk.live_reserved', { count: live.reserved })}` : ''))
    .divider()
    .text(t('desk.listings_title'))
    .text(listings.length ? listings.map((r) => t('supply.list_line', { product: products.get(r.product_id)?.label || r.product, price: usd(r.price_cents), count: r.count })).join('\n') : t('desk.listings_empty'))
    .divider()
    .text(t('desk.wallets_title'))
    .text(wallets.length ? wallets.map((w) => `${coinById(w.coin)?.label || w.coin} · \`${w.address}\``).join('\n') : t('desk.wallets_empty'));
  const b = (action, key, style = ButtonStyle.Secondary, disabled = false) => button(`sup:p:${action}:${uid}`, t(key), style).setDisabled(disabled);
  const on = pingsOn(uid);
  c.row(b('add', 'desk.btn_add', ButtonStyle.Success), b('price', 'desk.btn_price', ButtonStyle.Secondary, !listings.length), b('pull', 'desk.btn_pull', ButtonStyle.Secondary, !listings.length && !live.reserved))
    .row(b('wallets', 'desk.btn_wallets', ButtonStyle.Primary), b('cashout', 'desk.btn_cashout', ButtonStyle.Secondary, !wallets.length || s.balance_cents < min), b('sales', 'desk.btn_sales'))
    .row(b('market', 'desk.btn_market'), b('guide', 'desk.btn_guide'), b('pings', on ? 'desk.btn_pings_on' : 'desk.btn_pings_off', on ? ButtonStyle.Success : ButtonStyle.Secondary))
    .text(t('desk.footer', { ...vars(), updated: `<t:${Math.floor(Date.now() / 1000)}:R>` }));
  return c;
}

async function postPanel(ch, uid) {
  const msg = await ch.send(panelCard(uid).payload());
  setting.set(panelKey(uid), `${ch.id}:${msg.id}`);
  return msg;
}

/** Redraws a supplier's desk panel after anything changes. Never throws. */
async function refreshPanel(client, uid) {
  try {
    const [chId, msgId] = (setting.get(panelKey(uid)) || '').split(':');
    if (!chId) return;
    const ch = await client.channels.fetch(chId).catch(() => null);
    const msg = ch && (await ch.messages.fetch(msgId).catch(() => null));
    if (msg) await msg.edit({ ...asEdit(panelCard(uid).payload()), attachments: [] });
  } catch (e) {
    console.error('supplier panel', e.message);
  }
}

/**
 * Redraws every desk whose numbers changed since it was last drawn: codes taken by or back from a buyer's order,
 * sold, reviewed, balance released. Runs with every shop refresh (and at startup), so desks never show stale stock.
 */
const deskSeen = new Map(); // supplier id -> signature last drawn
async function refreshChangedPanels(client) {
  for (const { user_id: uid, sig } of suppliers.deskSignatures()) {
    if (deskSeen.get(uid) === sig) continue;
    deskSeen.set(uid, sig);
    await refreshPanel(client, uid); // the first run after a restart redraws every desk once
  }
}

// Last price each supplier was told about, so a flood of listings doesn't spam them.
const lastPing = new Map();
/** Tells suppliers (with pings on) that someone just listed a cape below their cheapest price. */
async function pingUndercut(client, pid, cents, byId) {
  const p = products.get(pid);
  for (const r of suppliers.undercut(pid, cents, byId)) {
    if (!pingsOn(r.supplier_id)) continue;
    // keyed on their own price too, so after they change it the next undercut pings again
    const k = `${r.supplier_id}:${pid}:${r.price}`;
    if (lastPing.has(k) && lastPing.get(k) <= cents) continue;
    lastPing.set(k, cents);
    await notifySupplier(client, r.supplier_id, t('desk.undercut', { mention: `<@${r.supplier_id}>`, product: p?.label, price: usd(cents), yours: usd(r.price), market: usdExact(withFee(cents)) }));
  }
}

function capeSelect(uid, id = 'cape') {
  const seen = new Map();
  for (const r of codes.listingsFor(uid)) if (!seen.has(r.product_id)) seen.set(r.product_id, products.get(r.product_id));
  const opts = [...seen.values()].filter(Boolean).slice(0, 25).map((p) => ({ label: p.name, value: String(p.id), emoji: require('../capes').selectEmoji(p) }));
  return new StringSelectMenuBuilder().setCustomId(id).setRequired(true).addOptions(opts);
}
const coinSelect = (list, id = 'coin') => new StringSelectMenuBuilder().setCustomId(id).setRequired(true)
  .addOptions(list.slice(0, 25).map((c) => ({ label: `${c.label} (${c.name})`, value: c.id })));
const selectLabel = (key, menu) => new LabelBuilder().setLabel(t(key).slice(0, 45)).setStringSelectMenuComponent(menu);

// ---------- pulling codes ----------
// Pull codes opens the supplier's codes for one cape, one per line. They delete the lines they want off sale.
// The bot never writes codes back from the box: it only takes off sale the codes whose line is gone, so an
// edited line can't change a code. A line that looks like one of their codes with a typo keeps that code.
const PULL_MAX = 120; // a modal text box holds 4000 characters
const pullShown = new Map(); // `${uid}:${pid}` -> code ids shown in the box
const norm = (c) => c.trim().toUpperCase();
const maskCode = (c) => `…${c.trim().slice(-5)}`;

function pullModal(uid, pid) {
  const p = products.get(pid);
  const all = codes.availableFor(uid, pid, PULL_MAX);
  const rows = [];
  const lines = [];
  let len = 0;
  for (const r of all) {
    const c = codes.reveal(r);
    if (len + c.length + 1 > 3990) break;
    rows.push(r); lines.push(c); len += c.length + 1;
  }
  pullShown.set(`${uid}:${pid}`, rows.map((r) => r.id));
  const text = lines.join('\n');
  const total = rows.length < all.length || all.length === PULL_MAX ? codes.availableFor(uid, pid, 100000).length : rows.length;
  const box = new TextInputBuilder().setCustomId('codes').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(4000);
  if (text) box.setValue(text);
  const label = new LabelBuilder().setLabel(t('desk.pull_codes_label', { product: p?.name || 'cape' }).slice(0, 45))
    .setDescription(t(rows.length < total ? 'desk.pull_codes_help_some' : 'desk.pull_codes_help', { shown: rows.length, total }).slice(0, 100)).setTextInputComponent(box);
  return new ModalBuilder().setCustomId(`sup:pm:pick:${pid}`).setTitle(t('desk.pull_modal_title').slice(0, 45)).addLabelComponents(label);
}

function distance(a, b) {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return d[b.length];
}

/** Works out which codes to pull from what's left in the box. */
function planPull(shown, text) {
  const lines = String(text || '').split(/\r?\n/).map(norm).filter(Boolean);
  const kept = new Set(lines);
  const known = new Set(shown.map((s) => norm(s.code)));
  let pull = shown.filter((s) => !kept.has(norm(s.code)));
  const typos = [];
  const stray = [];
  for (const line of lines.filter((l) => !known.has(l))) {
    let best = null;
    for (const s of pull) {
      const dist = distance(line, norm(s.code));
      if (dist <= 4 && (!best || dist < best.dist)) best = { s, dist };
    }
    if (best) { typos.push(best.s); pull = pull.filter((s) => s !== best.s); } else stray.push(line);
  }
  return { pull, typos, stray };
}

async function logPull(client, uid, p, n, list) {
  prices.note(p.id, { uid, kind: 'pulled', count: n });
  const left = codes.listingsFor(uid).filter((r) => r.product_id === p.id).reduce((a, r) => a + r.count, 0);
  const shown = list.slice(0, 15).map(maskCode).join(', ');
  await guild.log(client, new Card().text(t('supply.pulled_log', { mention: `<@${uid}>`, count: n, product: p.label, codes: shown ? ` (${shown}${list.length > 15 ? ', …' : ''})` : '', left })).payload(), 'suppliers');
}

async function pullPicked(interaction, uid, pid) {
  const p = products.get(pid);
  const ids = pullShown.get(`${uid}:${pid}`);
  if (!p || !ids) return interaction.reply(note(t('desk.pull_expired')));
  pullShown.delete(`${uid}:${pid}`);
  // only codes that are still on sale right now (some may have sold while the box was open)
  const shown = codes.availableFor(uid, pid, 100000).filter((r) => ids.includes(r.id)).map((r) => ({ id: r.id, code: codes.reveal(r) }));
  const plan = planPull(shown, interaction.fields.getTextInputValue('codes'));
  const n = plan.pull.length ? codes.pullIds(uid, plan.pull.map((s) => s.id)) : 0;
  const parts = [n ? t('supply.pulled_some', { count: n, product: p.label, codes: plan.pull.slice(0, 20).map((s) => `\`${maskCode(s.code)}\``).join(' ') }) : t('supply.pulled_none')];
  if (plan.typos.length) parts.push(t('supply.pull_typos', { count: plan.typos.length, codes: plan.typos.map((s) => `\`${maskCode(s.code)}\``).join(' ') }));
  if (plan.stray.length) parts.push(t('supply.pull_stray', { count: plan.stray.length }));
  const busy = codes.reservedFor(uid, pid);
  if (busy) parts.push(t('supply.pull_reserved', { count: busy }));
  await interaction.reply(note(parts.join('\n')));
  if (n) {
    refreshShop(interaction.client);
    await logPull(interaction.client, uid, p, n, plan.pull.map((s) => s.code));
  }
  return refreshPanel(interaction.client, uid);
}

/**
 * The payout request card in staff actions. Requested: Approve & pay / Mark paid / Reject.
 * Approved: the locked coin amount, pay link and QR, and the bot is watching the supplier's wallet.
 * Seen: a matching payment is on its way, only Mark paid is left (in case the chain API stalls).
 */
function payoutCard(p, { warn = '', seen = null } = {}) {
  const coin = coinById(p.coin);
  const c = new Card().text(t('supply.payout_staff', { id: p.id, mention: `<@${p.supplier_id}>`, amount: usd(p.amount_cents), coin: coin?.label || p.coin, address: p.address }));
  const approved = p.status === 'approved' && coin && p.coin_units;
  if (approved && seen) c.text(t('supply.payout_seen', { link: payouts.txLink(coin, seen) }));
  else if (approved) {
    c.text(t('supply.payout_approved', {
      amount: payouts.amountOf(p, coin), coin: coin.label, usd: usd(p.amount_cents), time: `<t:${Math.floor(p.approved_at / 1000)}:R>`,
      uri: payouts.uriOf(p, coin), staff: `<@${p.approved_by}>`, mention: `<@${p.supplier_id}>`,
    }));
    c.image(payouts.qrFile(p.id), 'payout-qr.png');
  }
  if (warn) c.text(warn);
  const row = [];
  if (!seen) row.push(button(`sup:payok:${p.id}`, t(approved ? 'supply.payout_requote_button' : 'supply.payout_approve_button'), approved ? ButtonStyle.Secondary : ButtonStyle.Success));
  row.push(button(`sup:paid:${p.id}`, t('supply.payout_paid_button'), seen ? ButtonStyle.Success : ButtonStyle.Secondary));
  if (!seen) row.push(button(`sup:reject:${p.id}`, t('supply.payout_reject_button'), ButtonStyle.Danger));
  return c.row(...row);
}

async function editPayoutCard(client, p, card) {
  const [ch, msg] = (p.msg || '').split(':');
  if (!ch || !msg) return;
  const c = await client.channels.fetch(ch).catch(() => null);
  const m = c && (await c.messages.fetch(msg).catch(() => null));
  if (m) await m.edit({ ...asEdit(card.payload()), attachments: [] }).catch((e) => console.warn(`payout #${p.id} card: ${e.message}`));
}

async function finishPayout(client, p, coin, txid) {
  const done = suppliers.resolvePayout(p.id, true, txid);
  if (!done) return;
  const vars = { id: p.id, amount: usd(p.amount_cents), coinAmount: `${payouts.amountOf(p, coin)} ${coin.label}`, mention: `<@${p.supplier_id}>`, link: payouts.txLink(coin, txid) };
  await editPayoutCard(client, p, new Card().text(t('supply.payout_done', vars)));
  await notifySupplier(client, p.supplier_id, t('supply.payout_paid_dm_tx', vars));
}

// Payouts whose "payment seen" card is already up, so it is only edited once.
const payoutSeen = new Set();
let watchingPayouts = false;
/** Runs every minute: looks for each approved payout's payment on its chain and marks it paid once it confirms. */
async function watchPayouts(client) {
  if (watchingPayouts) return;
  watchingPayouts = true;
  try {
    for (const p of suppliers.approvedPayouts()) {
      const coin = coinById(p.coin);
      if (!coin || !p.coin_units) continue;
      let r;
      try { r = await payouts.check(p, coin); } catch (e) { console.warn(`payout #${p.id} check: ${e.message}`); continue; }
      // Staff may have marked it paid, rejected or re-quoted it while the chain was being read.
      const cur = suppliers.payout(p.id);
      if (cur?.status !== 'approved' || cur.coin_units !== p.coin_units) continue;
      if (r.state === 'paid') await finishPayout(client, cur, coin, r.tx);
      else if (r.state === 'confirming' && !payoutSeen.has(p.id)) {
        payoutSeen.add(p.id);
        suppliers.setPayoutTx(p.id, r.tx);
        await editPayoutCard(client, cur, payoutCard(cur, { seen: r.tx }));
      }
    }
  } finally {
    watchingPayouts = false;
  }
}

/** The supplier's own view shows their last 10 sales. Staff see every sale (as many as fit) plus totals. */
function salesText(uid, staff = false) {
  const rows = suppliers.recentSales(uid, staff ? 500 : 10);
  if (!rows.length) return t(staff ? 'desk.sales_empty_staff' : 'desk.sales_empty', { mention: `<@${uid}>` });
  const STATE = { held: 'desk.sale_held', frozen: 'desk.sale_frozen', released: 'desk.sale_ready', reversed: 'desk.sale_reversed' };
  const lines = rows.map((r) => t('desk.sale_line', {
    product: products.get(r.product_id)?.label || '?', price: usd(r.price_cents), share: usd(r.amount_cents), order: r.order_id,
    when: `<t:${Math.floor((r.sold_at || Date.now()) / 1000)}:R>`,
    state: t(STATE[r.state] || 'desk.sale_held', { unlocks: `<t:${Math.floor(r.release_at / 1000)}:R>` }),
  }));
  if (!staff) return [t('desk.sales_title'), ...lines].join('\n');
  const tot = suppliers.soldTotals(uid);
  const head = t('desk.sales_title_staff', { cut: SHOP.houseCutPercent, mention: `<@${uid}>`, n: tot.n, gross: usd(tot.gross), earned: usd(tot.earned), ready: usd(suppliers.get(uid)?.balance_cents || 0), held: usd(suppliers.pendingCents(uid)) });
  // One message holds about 4000 characters, so keep the newest lines that fit and say how many are left out.
  const out = [];
  let len = head.length + 120;
  for (const l of lines) { if (len + l.length + 1 > 3900) break; out.push(l); len += l.length + 1; }
  if (out.length < lines.length) out.push(t('desk.sales_more', { n: lines.length - out.length }));
  return [head, ...out].join('\n');
}

function marketText(uid) {
  const rows = suppliers.market(uid);
  return [t('desk.market_title'), ...rows.map((r) => t('desk.market_line', {
    product: products.get(r.id)?.label || r.name, listed: r.listed, lowest: r.lowest ? usd(r.lowest) : '-', market: r.lowest ? usdExact(withFee(r.lowest)) : '-',
    sold: r.sold_week, mine: r.mine ? t('desk.market_mine', { count: r.mine, price: usd(r.my_lowest) }) : '',
  })), t('desk.market_footer')].join('\n');
}

/** Panel buttons and the forms they open. Only the desk's owner can use them. */
async function handleDesk(interaction) {
  const id = interaction.customId;
  const uid = interaction.user.id;
  const client = interaction.client;

  if (id.startsWith('sup:pullcape:')) {
    if (id.split(':')[2] !== uid) return interaction.reply(note(t('desk.not_yours')));
    if (!isApproved(uid)) return interaction.reply(note(t('supplier.not_supplier')));
    return interaction.showModal(pullModal(uid, Number(interaction.values[0])));
  }
  if (id.startsWith('sup:pm:')) {
    const what = id.split(':')[2];
    if (!isApproved(uid)) return interaction.reply(note(t('supplier.not_supplier')));
    if (!agreedAt(uid)) return interaction.reply(note(t('apply.agree_first')));
    if (what === 'pick') return pullPicked(interaction, uid, Number(id.split(':')[3]));
    if (what === 'price' || what === 'pull') {
      const pid = Number(interaction.fields.getStringSelectValues('cape')[0]);
      const p = products.get(pid);
      if (!p) return interaction.reply(note(t('common.error')));
      if (what === 'pull') {
        const n = codes.pull(uid, pid);
        refreshShop(client);
        if (n) await logPull(client, uid, p, n, []);
        await interaction.reply(note(t('supply.removed', { count: n, product: p.label })));
        return refreshPanel(client, uid);
      }
      return setPrice(interaction, uid, p, parsePrice(interaction.fields.getTextInputValue('price')));
    }
    if (what === 'wallet') {
      const coin = coinById(interaction.fields.getStringSelectValues('coin')[0]);
      const address = (interaction.fields.getTextInputValue('address') || '').trim();
      if (!coin) return interaction.reply(note(t('common.error')));
      suppliers.setAddress(uid, coin.id, address);
      await interaction.reply(note(t(address ? 'desk.wallet_saved' : 'desk.wallet_removed', { coin: coin.label })));
      return refreshPanel(client, uid);
    }
    if (what === 'cashout') {
      const coin = coinById(interaction.fields.getStringSelectValues('coin')[0]);
      const w = coin && suppliers.addresses(uid).find((x) => x.coin === coin.id);
      return interaction.reply(note(w ? await payout(client, uid, coin, w.address) : t('desk.no_wallets')));
    }
    return;
  }

  const [, , action, owner] = id.split(':');
  // Staff can open any supplier's sales from their desk; every other button is the supplier's own.
  if (uid !== owner && guild.isStaff(interaction.member)) {
    // Staff can open the read-only buttons on any supplier's desk; everything that changes stock or money is the supplier's own.
    if (action === 'sales') return interaction.reply(note(salesText(owner, true)));
    if (action === 'market') return interaction.reply(note(marketText(owner)));
    if (action === 'guide') return interaction.reply(note(t('desk.guide', vars())));
  }
  if (uid !== owner) return interaction.reply(note(t('desk.not_yours')));
  if (!isApproved(uid)) return interaction.reply(note(t('supplier.not_supplier')));
  if (!agreedAt(uid)) return interaction.reply(note(t('apply.agree_first')));

  if (action === 'add') return interaction.showModal(addModal(false));
  if (action === 'pull') {
    const capes = [...new Set(codes.listingsFor(uid).map((r) => r.product_id))];
    // Nothing on the shelf, but codes held in a buyer's open order: say why they can't be pulled yet.
    const held = suppliers.liveCounts(uid).reserved;
    if (!capes.length && held) return interaction.reply(note(t('supply.pull_only_reserved', { count: held })));
    if (!capes.length) return interaction.reply(note(t('supply.list_empty')));
    if (capes.length === 1) return interaction.showModal(pullModal(uid, capes[0]));
    return interaction.reply(new Card().text(t('desk.pull_pick_cape')).row(capeSelect(uid, `sup:pullcape:${uid}`)).payload({ ephemeral: true }));
  }
  if (action === 'price') {
    if (!codes.listingsFor(uid).length) return interaction.reply(note(t('supply.list_empty')));
    const m = new ModalBuilder().setCustomId(`sup:pm:${action}`).setTitle(t(action === 'price' ? 'desk.price_modal_title' : 'desk.pull_modal_title').slice(0, 45))
      .addLabelComponents(selectLabel('desk.cape_label', capeSelect(uid)));
    if (action === 'price') m.addLabelComponents(input('price', t('desk.price_label'), TextInputStyle.Short, true, 10));
    return interaction.showModal(m);
  }
  if (action === 'wallets') {
    return interaction.showModal(new ModalBuilder().setCustomId('sup:pm:wallet').setTitle(t('desk.wallet_modal_title').slice(0, 45)).addLabelComponents(
      selectLabel('desk.wallet_coin_label', coinSelect(config.coins)),
      input('address', t('desk.wallet_address_label'), TextInputStyle.Short, false, 200),
    ));
  }
  if (action === 'cashout') {
    const saved = suppliers.addresses(uid).map((w) => coinById(w.coin)).filter(Boolean);
    if (!saved.length) return interaction.reply(note(t('desk.no_wallets')));
    return interaction.showModal(new ModalBuilder().setCustomId('sup:pm:cashout').setTitle(t('desk.cashout_modal_title').slice(0, 45))
      .addLabelComponents(selectLabel('desk.cashout_coin_label', coinSelect(saved))));
  }
  if (action === 'sales') { await interaction.reply(note(salesText(uid))); return refreshPanel(client, uid); }
  if (action === 'market') { await interaction.reply(note(marketText(uid))); return refreshPanel(client, uid); }
  if (action === 'guide') return interaction.reply(note(t('desk.guide', vars())));
  if (action === 'pings') {
    setting.set(`undercut.${uid}`, pingsOn(uid) ? '0' : '1');
    return interaction.update({ ...asEdit(panelCard(uid).payload()), attachments: [] });
  }
}

/** Accept, decline and "I've read the rules" in an application ticket. */
async function handleTicket(interaction) {
  const id = interaction.customId;
  const uid = interaction.user.id;
  const client = interaction.client;
  const [, , action, target] = id.split(':');

  if (action === 'read') {
    if (uid !== target) return interaction.reply(note(t('desk.not_yours')));
    if (!isApproved(uid)) return interaction.reply(note(t('supplier.not_supplier')));
    const at = Date.now();
    setting.set(agreedKey(uid), at);
    await interaction.update({ ...asEdit(rulesCard(uid, at).payload()), attachments: [] });
    await guild.log(client, new Card().text(t('apply.agreed_log', { mention: `<@${uid}>`, time: stamp(at) })).payload(), 'suppliers');
    const ch = interaction.channel;
    await ch.send(new Card().text(t('apply.desk_intro', { mention: `<@${uid}>` })).payload()).catch(() => {});
    await postPanel(ch, uid);
    setting.set(deskKey(uid), ch.id);
    return;
  }

  if (!guild.isStaff(interaction.member)) return interaction.reply(note(t('common.no_permission')));
  const s = suppliers.get(target);

  if (action === 'accept') {
    if (s?.status === 'approved') return interaction.reply(note(t('apply.already_decided')));
    suppliers.setStatus(target, 'approved');
    const role = guild.get('supplierRole');
    if (role) await interaction.guild.members.fetch(target).then((m) => m.roles.add(role)).catch(() => {});
    await interaction.update({ ...asEdit(applicationCard(target, appData(interaction.channel.id), t('apply.accepted', { staff: `<@${uid}>`, time: stamp() })).payload()), attachments: [] });
    await interaction.channel.send({ ...rulesCard(target).payload(), allowedMentions: { users: [target] } });
    await interaction.channel.send({ content: t('apply.accepted_ping', { mention: `<@${target}>` }), allowedMentions: { users: [target] } });
    const who = await client.users.fetch(target).catch(() => null);
    if (who) await who.send(asEdit(note(t('apply.accepted_dm', { channel: `<#${interaction.channel.id}>` })))).catch(() => {});
    await guild.log(client, new Card().text(`✅ <@${uid}> accepted <@${target}> as a supplier in <#${interaction.channel.id}>.`).payload(), 'suppliers');
    return;
  }
  if (action === 'decline') {
    if (s?.status === 'approved' || s?.status === 'denied') return interaction.reply(note(t('apply.already_decided')));
    return interaction.showModal(new ModalBuilder().setCustomId(`sup:t:declined:${target}`).setTitle(t('apply.decline_modal_title').slice(0, 45))
      .addLabelComponents(input('reason', t('apply.decline_reason_label'), TextInputStyle.Paragraph, true, 500)));
  }
  if (action === 'declined') {
    if (s?.status === 'approved' || s?.status === 'denied') return interaction.reply(note(t('apply.already_decided')));
    const reason = interaction.fields.getTextInputValue('reason').trim() || '-';
    suppliers.setStatus(target, 'denied');
    setting.set(deskKey(target), null);
    await interaction.reply({ ...new Card().text(t('apply.closing', { mention: `<@${target}>`, reason })).payload(), allowedMentions: { users: [target] } });
    await closeApplicationCard(client, target, t('apply.declined', { staff: `<@${uid}>`, time: stamp(), reason }));
    const u = await client.users.fetch(target).catch(() => null);
    if (u) await u.send(asEdit(note(t('apply.declined_dm', { reason })))).catch(() => {});
    await guild.log(client, new Card().text(`❌ <@${uid}> declined <@${target}>'s supplier application. Reason: ${reason}`).payload(), 'suppliers');
    const tk = tickets.byChannel(interaction.channel.id);
    if (await require('./transcripts').closeTicket(interaction, target, 60000) && tk) tickets.close(tk.id);
  }
}

const appData = (channelId) => {
  const tk = tickets.byChannel(channelId);
  try { return tk ? JSON.parse(tk.data || '{}') : {}; } catch { return {}; }
};

// ---------- components and modals ----------
const STATUS_WHY = {
  available: 'already on sale', reserved: 'in an open order', review: 'waiting for staff review',
  sold: 'already sold', bad: 'flagged as bad', removed: 'pulled by another supplier',
};
/** "These codes are already in the shop" lines, or '' when there are none. */
/** The chain API refused the wallet address itself (4xx / invalid), as opposed to being down or rate limited. */
const badAddress = (e) => /invalid|\b(400|404|422)\b/i.test(e?.message || '') && !/rate limit|429|timeout|timed out|5\d\d/i.test(e?.message || '');

/** Joins lines, keeping only as many as fit in `max` characters, then "…and N more". */
function capLines(lines, max) {
  const out = [];
  let len = 0;
  for (const l of lines) {
    if (len + l.length + 1 > max) break;
    out.push(l);
    len += l.length + 1;
  }
  if (out.length < lines.length) out.push(`-# …and ${lines.length - out.length} more`);
  return out.join('\n');
}

function alreadyText(list) {
  if (!list.length) return '';
  const lines = list.map(({ code, row }) => `- \`…${code.slice(-5)}\` ${STATUS_WHY[row.status] || row.status}${row.status === 'available' || row.status === 'review' ? ` as ${products.get(row.product_id)?.label || 'another cape'}` : ''}`);
  return t('supply.already', { count: list.length, list: capLines(lines, 1500) });
}

/** Sorts the pasted codes and checks the price and limits. { error } or { raw, already, gate }. */
function precheckListing(uid, { pid, cents, pasted }, { dry = false } = {}) {
  if (!products.get(pid)) return { error: t('common.error') };
  if (!cents) return { error: t('supply.bad_price', { min: usd(SHOP.minPriceUsd * 100), max: usd(SHOP.maxPriceUsd * 100) }) };
  // Codes already in the system are sorted out first, so the reply can say why they weren't added.
  // A code its own supplier pulled earlier can be listed again.
  const already = [];
  const raw = [];
  for (const c of pasted) {
    const row = codes.find(c);
    if (row && row.status === 'removed' && row.supplier_id === uid) raw.push(c);
    else if (row) already.push({ code: c, row });
    else raw.push(c);
  }
  if (!raw.length) return { error: alreadyText(already) || t('supply.none_added') };
  const gate = vet.gate(uid, pid, cents, raw.length, { dry });
  if (gate.error) return { error: gate.error };
  return { raw, already, gate };
}

/** "List them": checks every code and puts them on sale (or in staff review). The interaction is already deferred. */
async function listCodes(interaction, uid, l) {
  // Discord only lets the bot edit this message for 15 minutes; a long check posts the result in their desk instead.
  const say = (txt) => interaction.editReply(asEdit(note(txt))).catch(() => notifySupplier(interaction.client, uid, txt));
  const { pid, cents } = l;
  // Checked again: the shelf may have changed while the supplier looked at the breakdown.
  const pre = precheckListing(uid, l);
  if (pre.error) {
    console.log(`Listing: ${uid} stopped before checking: ${pre.error.split('\n')[0].slice(0, 120)}`);
    return say(pre.error);
  }
  const { already, gate: g } = pre;
  for (const c of pre.raw) {
    const row = codes.find(c);
    if (row && row.status === 'removed' && row.supplier_id === uid) codes.forget(row.id);
  }
  let lastEdit = Date.now();
  const progress = async (done, total) => {
    if (done < 0) { // some codes are being tried again after a rate limit
      lastEdit = Date.now();
      return interaction.editReply(asEdit(note(t('supply.checking_retry', { count: -done })))).catch(() => {});
    }
    if (!done || Date.now() - lastEdit < 8000) return; // at most every 8 seconds
    lastEdit = Date.now();
    await interaction.editReply(asEdit(note(t('supply.checking_progress', { done, count: total, time: humanTime(codecheck.estimateSeconds(total - done)) })))).catch(() => {});
  };
  // Check each code before it goes anywhere: used codes and codes for a different cape are refused.
  let chk;
  try {
    chk = await codecheck.checkListing(pid, pre.raw, progress);
  } catch (e) {
    if (g.reviewId) trust.dropReview(g.reviewId); // the review opened above never got any codes
    throw e;
  }
  // Staff may have removed or banned them during the check: then nothing goes up.
  if (!isApproved(uid)) {
    if (g.reviewId) trust.dropReview(g.reviewId);
    return say(t('supplier.not_supplier'));
  }
  console.log(`Listing: ${uid} checked ${pre.raw.length}: ${chk.good.length} good, ${chk.bad.length} failed, ${chk.unknown.length} unchecked`);
  const list = chk.good;
  const p = products.get(pid);
  if (chk.bad.length) {
    const wrong = chk.bad.filter((b) => b.wrongItem);
    await guild.log(interaction.client, new Card().text(`${wrong.length ? '🎭' : '🚫'} <@${uid}> tried to list ${chk.bad.length} ${p?.label} code(s) that failed the check:\n${capLines(chk.bad.map((b) => `- ${b.why}`), 3000)}${wrong.length ? '\n**Listed as the wrong cape.** Consider `/vet strike`.' : ''}`).payload(), 'suppliers');
  }
  const { added, skipped } = list.length ? codes.add(pid, uid, cents, list, g.status, g.reviewId || null) : { added: 0, skipped: 0 };
  l.added = added; // so a crash after this point says what already went up
  await vet.afterAdd(interaction.client, g, added);
  // Codes the checker couldn't check are never put on sale. They wait in their own staff review.
  const held = chk.unknown.length ? await vet.holdUnchecked(interaction.client, uid, pid, cents, chk.unknown, chk.unknownWhy) : 0;
  if (added && g.status === 'available') prices.note(pid, { uid, kind: 'listed', to: cents, count: added });
  refreshShop(interaction.client);
  refreshPanel(interaction.client, uid);
  if (added && g.status === 'available') pingUndercut(interaction.client, pid, cents, uid).catch(() => {});
  const skippedTxt = skipped ? t('supply.skipped', { count: skipped }) : '';
  const failedTxt = chk.bad.length ? `\n${t('supply.check_failed', { count: chk.bad.length, list: capLines(chk.bad.map((b) => `- ${b.why}`), 1500) })}` : '';
  const heldTxt = held ? `\n${t('supply.check_held', { count: held })}` : '';
  const alreadyTxt = already.length ? `\n${alreadyText(already)}` : '';
  return say(t(g.status === 'review' && added ? 'supply.added_review' : 'supply.added', { added, price: usd(cents), skipped: skippedTxt }) + failedTxt + heldTxt + alreadyTxt);
}

async function handle(interaction) {
  const id = interaction.customId;
  const uid = interaction.user.id;

  if (id === 'sup:apply') {
    const s = suppliers.get(uid);
    if (s && (s.status === 'approved' || s.status === 'pending' || s.status === 'banned')) return interaction.reply(note(t('supplier.apply_already')));
    return interaction.showModal(applyModal());
  }
  if (id === 'sup:applymodal') {
    const s = suppliers.get(uid);
    if (s && (s.status === 'approved' || s.status === 'pending' || s.status === 'banned')) return interaction.reply(note(t('supplier.apply_already')));
    return openApplication(interaction);
  }
  if (id.startsWith('sup:p:') || id.startsWith('sup:pm:') || id.startsWith('sup:pullcape:')) return handleDesk(interaction);
  if (id.startsWith('sup:t:')) return handleTicket(interaction);
  if (id.startsWith('sup:approve:') || id.startsWith('sup:deny:')) {
    if (!guild.isStaff(interaction.member)) return interaction.reply(note(t('common.no_permission')));
    const target = id.split(':')[2];
    const ok = id.startsWith('sup:approve:');
    const cur = suppliers.get(target);
    if (cur && cur.status !== 'pending') return interaction.reply(note(t('apply.already_decided')));
    suppliers.setStatus(target, ok ? 'approved' : 'denied');
    const role = guild.get('supplierRole');
    if (ok && role) await interaction.guild.members.fetch(target).then((m) => m.roles.add(role)).catch(() => {});
    const u = await interaction.client.users.fetch(target).catch(() => null);
    if (u) await u.send(asEdit(note(t(ok ? 'supplier.approved_dm' : 'supplier.denied_dm', vars())))).catch(() => {});
    return interaction.update(asEdit(new Card().text(`${ok ? '✅ Approved' : '❌ Denied'} <@${target}> · by <@${uid}>`).payload()));
  }
  if (id.startsWith('sup:addmodal:')) {
    if (id.endsWith(':house')) return interaction.reply(note(t('supply.house_gone'))); // house stock is listed from a supplier desk now
    if (!isApproved(uid)) return interaction.reply(note(t('supplier.not_supplier')));
    if (!agreedAt(uid)) return interaction.reply(note(t('apply.agree_first')));
    const l = {
      pid: Number(interaction.fields.getStringSelectValues('product')[0]),
      cents: parsePrice(interaction.fields.getTextInputValue('price')),
      pasted: [...new Set(interaction.fields.getTextInputValue('codes').split(/\r?\n/).map((s) => s.trim()).filter(Boolean))],
    };
    const pre = precheckListing(uid, l, { dry: true });
    if (pre.error) return interaction.reply(note(pre.error));
    // Nothing is listed yet: show the itemised price first, the supplier confirms with "List them".
    l.nonce = String(++listingSeq);
    pendingListings.set(uid, { ...l, at: Date.now() });
    const card = listingCheck(uid, l, { count: pre.raw.length, review: pre.gate.status === 'review', extra: pre.already.length ? alreadyText(pre.already) : '' });
    // Sent from Change on an older check card: replace that card instead of leaving a second one around.
    // (Only that case: the desk's own Add codes button opens this form from the desk panel, which must stay.)
    const fromCheck = interaction.isFromMessage?.() && JSON.stringify(interaction.message?.components ?? []).includes('sup:list:');
    if (fromCheck) return interaction.update(asEdit(card.payload()));
    return interaction.reply(card.payload({ ephemeral: true }));
  }
  if (id.startsWith('sup:list:')) {
    const [, , action, owner, nonce] = id.split(':');
    if (owner !== uid) return interaction.reply(note(t('desk.not_yours')));
    if (listingBusy.has(uid)) return interaction.reply(note(t('supply.check_busy')));
    const l = pendingListings.get(uid);
    if (l && nonce && l.nonce !== nonce) return interaction.update(asEdit(note(t('supply.check_old')))); // a newer check card replaced this one
    if (!l || Date.now() - l.at > PENDING_MS) {
      pendingListings.delete(uid);
      return interaction.update(asEdit(note(t('supply.check_expired'))));
    }
    if (action === 'edit') return interaction.showModal(addModal(false, l));
    if (action === 'cancel') { pendingListings.delete(uid); return interaction.update(asEdit(note(t('supply.check_cancelled')))); }
    // Removed, banned or rules not agreed since the card was shown: nothing goes on sale.
    if (!isApproved(uid)) { pendingListings.delete(uid); return interaction.update(asEdit(note(t('supplier.not_supplier')))); }
    if (!agreedAt(uid)) { pendingListings.delete(uid); return interaction.update(asEdit(note(t('apply.agree_first')))); }
    const pre = precheckListing(uid, l, { dry: true });
    pendingListings.delete(uid);
    if (pre.error) return interaction.update(asEdit(note(pre.error)));
    // Say straight away that the codes are being checked and roughly how long it takes; the message updates when done.
    listingBusy.add(uid);
    const started = Date.now();
    const count = pre.raw.length;
    console.log(`Listing: ${uid} started checking ${count} code(s) for product ${l.pid}`);
    try {
      await interaction.update(asEdit(note(t('supply.checking', { count, time: humanTime(codecheck.estimateSeconds(count)) }))));
      return await listCodes(interaction, uid, l);
    } catch (e) {
      // Never leave the supplier staring at "checking": say it failed (and whether anything went up), and log why.
      console.error(`Listing: ${uid} failed after ${Math.round((Date.now() - started) / 1000)}s:`, e);
      const txt = l.added ? t('supply.check_crashed_after', { count: l.added }) : t('supply.check_crashed');
      await interaction.editReply(asEdit(note(txt))).catch(() => notifySupplier(interaction.client, uid, txt));
    } finally {
      listingBusy.delete(uid);
      console.log(`Listing: ${uid} done in ${Math.round((Date.now() - started) / 1000)}s`);
    }
  }
  if (id.startsWith('sup:payok:')) {
    if (!guild.isStaff(interaction.member)) return interaction.reply(note(t('common.no_permission')));
    const pid = Number(id.split(':')[2]);
    const req = suppliers.payout(pid);
    if (!req || !['requested', 'approved'].includes(req.status)) return interaction.reply(note('Already handled.'));
    if (funds.blocked(req.supplier_id)) {
      return interaction.reply(note(funds.paused() ? '⏸️ Payouts are paused. Run `/funds resume` first, or Reject to put the money back in their balance.' : `🧊 <@${req.supplier_id}>'s money is frozen. Run \`/funds unfreeze\` first, or Reject to put it back in their balance.`));
    }
    const coin = coinById(req.coin);
    if (!coin) return interaction.reply(note(t('common.error')));
    await interaction.deferUpdate();
    if (req.status === 'approved' && req.coin_units) {
      // A new quote changes the amount the bot looks for: not once a payment for the old one is on its way.
      let sent = { state: 'waiting' };
      try { sent = await payouts.check(req, coin); } catch (e) {
        if (!badAddress(e)) return interaction.followUp(note(t('supply.payout_chain_down', { coin: coin.label, error: e.message })));
      }
      if (sent.state !== 'waiting') return interaction.followUp(note(t('supply.payout_requote_sent', { link: payouts.txLink(coin, sent.tx) })));
    }
    let q;
    try { q = await payouts.quote(req, coin); } catch (e) {
      return interaction.followUp(note(t('supply.payout_quote_failed', { coin: coin.label, error: e.message })));
    }
    // Someone else rejected or marked it paid while the quote was being made: leave their card alone.
    if (!suppliers.approvePayout(pid, q.units, uid)) return interaction.followUp(note('Already handled.'));
    suppliers.setPayoutMsg(pid, `${interaction.channelId}:${interaction.message.id}`);
    payoutSeen.delete(pid);
    const p = suppliers.payout(pid);
    if (req.status === 'requested') {
      await notifySupplier(interaction.client, p.supplier_id, t('supply.payout_approved_note', { id: pid, amount: usd(p.amount_cents), coinAmount: `${q.amount} ${coin.label}`, coin: coin.label }));
    }
    // Look the wallet up once now, so a typo in the address shows before anyone sends money.
    let warn = '';
    try { await payouts.check(p, coin); } catch (e) { warn = t('supply.payout_check_warn', { coin: coin.label, error: e.message }); }
    return interaction.editReply({ ...asEdit(payoutCard(p, { warn }).payload()), attachments: [] });
  }
  if (id.startsWith('sup:paid:') || id.startsWith('sup:reject:')) {
    if (!guild.isStaff(interaction.member)) return interaction.reply(note(t('common.no_permission')));
    const pid = Number(id.split(':')[2]);
    const paid = id.startsWith('sup:paid:');
    const req = suppliers.payout(pid);
    if (paid && req && funds.blocked(req.supplier_id)) {
      return interaction.reply(note(funds.paused() ? '⏸️ Payouts are paused. Run `/funds resume` first, or Reject to put the money back in their balance.' : `🧊 <@${req.supplier_id}>'s money is frozen. Run \`/funds unfreeze\` first, or Reject to put it back in their balance.`));
    }
    let txid = null;
    if (req?.status === 'approved' && req.coin_units) {
      await interaction.deferUpdate(); // the chain lookup can take a few seconds
      const coin = coinById(req.coin);
      let sent = null;
      try { sent = coin ? await payouts.check(req, coin) : null; } catch (e) {
        // Reject: staff may already have sent it, and rejecting would hand the money back a second time. Don't guess,
        // unless the chain says the wallet address itself is invalid (nothing can have been sent to it).
        if (!paid && !badAddress(e)) return interaction.followUp(note(t('supply.payout_chain_down', { coin: coin?.label || req.coin, error: e.message })));
      }
      if (!paid && sent && sent.state !== 'waiting') return interaction.followUp(note(t('supply.payout_reject_sent', { link: payouts.txLink(coin, sent.tx) })));
      // Mark paid: remember which payment it was, so that payment can never settle another payout too.
      if (paid && sent && sent.state !== 'waiting') txid = sent.tx;
    }
    const answer = (p) => (interaction.deferred ? interaction.editReply(p) : interaction.update(p));
    const p = suppliers.resolvePayout(pid, paid, txid);
    if (!p) return interaction.deferred ? interaction.followUp(note('Already handled.')) : interaction.reply(note('Already handled.'));
    await notifySupplier(interaction.client, p.supplier_id, t(paid ? 'supply.payout_paid_dm' : 'supply.payout_rejected_dm', { id: pid, amount: usd(p.amount_cents) }));
    if (!paid) refreshPanel(interaction.client, p.supplier_id);
    return answer({ ...asEdit(new Card().text(`${paid ? '✅ Paid' : '❌ Rejected'} payout #${pid} · ${usd(p.amount_cents)} to <@${p.supplier_id}> · by <@${uid}>`).payload()), attachments: [] });
  }
}

/**
 * Staff: takes someone off the supplier list, pending or approved. Supplier access is bound to the
 * user ID in the database (status 'approved'), so this is what actually removes it. Their codes come
 * off sale, they lose their desk channel, and their balance stays as it is (staff can still pay it
 * out). Unlike a ban they can apply again later. Returns null if they weren't pending or approved.
 */
async function removeSupplier(client, g, uid, byId) {
  const s = suppliers.get(uid);
  if (!s || !['pending', 'approved'].includes(s.status)) return null;
  const was = s.status;
  suppliers.setStatus(uid, 'removed');
  trust.setTrusted(uid, false); // a removed supplier who comes back starts as new
  const pulled = trust.pullCodes(uid);
  setting.set(agreedKey(uid), null);
  setting.set(`supterms.${uid}`, null);
  const by = byId ? ` by <@${byId}>` : '';
  if (was === 'pending') await closeApplicationCard(client, uid, `🚫 Removed${by} ${stamp()}`).catch(() => {});
  const chId = setting.get(deskKey(uid));
  const ch = chId && (await client.channels.fetch(chId).catch(() => null));
  if (ch?.permissionOverwrites) await ch.permissionOverwrites.delete(uid).catch(() => {});
  const role = guild.get('supplierRole');
  if (role && g) await g.members.fetch(uid).then((m) => m.roles.remove(role)).catch(() => {});
  await guild.log(client, new Card().text(`🚫 <@${uid}> removed as a supplier (was ${was})${by}. ${pulled} codes pulled, balance ${usd(s.balance_cents)} left as is.`).payload(), 'suppliers').catch(() => {});
  await notifySupplier(client, uid, t('supply.removed_dm', { balance: s.balance_cents ? t('supply.removed_dm_balance', { amount: usd(s.balance_cents) }) : '' }));
  if (pulled) require('./shop').refreshShop(client);
  return { was, pulled, balance: s.balance_cents, channel: ch?.id || null };
}

module.exports = { refreshChangedPanels, supplierPanel, command, houseCommand, handle, refreshPanel, pingUndercut, agreedAt, removeSupplier, watchPayouts, payoutCard, _test: { panelCard, applicationCard, rulesCard, salesText, marketText, payoutCard, planPull, pullModal } };
