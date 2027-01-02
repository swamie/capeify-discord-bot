const { ModalBuilder, TextInputBuilder, TextInputStyle, LabelBuilder, StringSelectMenuBuilder, MessageFlags } = require('discord.js');
const config = require('../../config.json');
const { Card, button, note, usd, parseUsd, usdExact, ButtonStyle, t, asEdit, coinById, capLines, TEXT_LIMIT } = require('../ui');
const { buyerFee, withFee, feePercent, supplierShare } = require('../fees');
const { db, products, codes, suppliers, setting, funds, tickets, trust, payoutMath, shopSwitch } = require('../db');
const guild = require('../guild');
const { refreshShop } = require('./shop');
const vet = require('./trust');
const codecheck = require('../codecheck');
const payouts = require('../payments/payouts');
const cardPayments = require('../payments');
const { notifySupplier } = require('./notify');
const prices = require('./prices');

const SHOP = config.shop;
const TR = config.trust || {};
const cardRule = () => (cardPayments.cardsOn() ? ` ${t('supply.card_rule', { days: cardPayments.cards.settings().supplierHoldDays })}` : '');
const holdLine = () => (SHOP.supplierHoldHours || TR.newSupplierHoldHours
  ? t('supplier.hold_on', { hold: SHOP.supplierHoldHours, newhold: TR.newSupplierHoldHours }) : t('supplier.hold_off')) + cardRule();
const vars = () => ({ min: usd(SHOP.minPayoutUsd * 100), cut: SHOP.houseCutPercent, holdline: holdLine(), trusted: TR.trustedAfterSales, maxlive: TR.newSupplierMaxListed, strikes: TR.strikesToBan, minpayout: usd(SHOP.minPayoutUsd * 100) });
const stamp = (ms = Date.now()) => `<t:${Math.floor(ms / 1000)}:f>`;

function supplierPanel() {
  return new Card().banner('supplier').text(t('supplier.body')).divider()
    .text(t('supplier.howitworks', vars())).divider().text(t('supplier.fees', vars()))
    .row(button('sup:apply', t('supplier.apply_button'), ButtonStyle.Success)).text(t('brand.footer'));
}

const input = (id, label, style = TextInputStyle.Short, required = true, max = 400) =>
  new LabelBuilder().setLabel(label.slice(0, 45)).setTextInputComponent(new TextInputBuilder().setCustomId(id).setStyle(style).setRequired(required).setMaxLength(max));

function applyModal() {
  return new ModalBuilder().setCustomId('sup:applymodal').setTitle(t('supplier.apply_modal_title').slice(0, 45)).addLabelComponents(
    input('q1', t('supplier.apply_q1')),
    input('q2', t('supplier.apply_q2')),
    input('q3', t('supplier.apply_q3'), TextInputStyle.Paragraph, false, 1000),
  );
}

function addModal(prefill = null) {
  const prods = products.all();
  const select = new StringSelectMenuBuilder().setCustomId('product').setRequired(true)
    .addOptions(prods.slice(0, 25).map((p) => ({ label: p.name.slice(0, 100), value: String(p.id), emoji: require('../capes').selectEmoji(p), default: prefill?.pid === p.id })));
  const price = new TextInputBuilder().setCustomId('price').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(10);
  const list = new TextInputBuilder().setCustomId('codes').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(4000);
  if (prefill) {
    price.setValue((prefill.cents / 100).toFixed(2));
    list.setValue(prefill.pasted.join('\n').slice(0, 4000));
  }
  return new ModalBuilder().setCustomId(prefill ? 'sup:addmodal:edit' : 'sup:addmodal:me').setTitle(t('supply.add_modal_title').slice(0, 45)).addLabelComponents(
    new LabelBuilder().setLabel(t('supply.add_product_label').slice(0, 45)).setStringSelectMenuComponent(select),
    new LabelBuilder().setLabel(t('supply.add_price_label').slice(0, 45)).setDescription(t('supply.add_price_help', { pct: feePercent() }).slice(0, 100)).setTextInputComponent(price),
    new LabelBuilder().setLabel(t('supply.add_codes_label').slice(0, 45)).setTextInputComponent(list),
  );
}

const pendingListings = new Map();
const PENDING_MS = 15 * 60000;
const listingBusy = new Set();
let listingSeq = 0;

const supplierPricePair = (cents) => t('supply.prices', { price: usdExact(cents), market: usdExact(withFee(cents)) });
const feeVars = () => ({ pct: feePercent(), feemin: usdExact(Math.round(SHOP.buyerFeeMinUsd * 100)) });

const LISTINGS_PER_PAGE = 10;
const LISTINGS_TEXT = 1800;

function listingPages(blocks) {
  const pages = [];
  for (const b of blocks) {
    const last = pages.at(-1);
    if (last && last.length < LISTINGS_PER_PAGE && [...last, b].join('\n').length <= LISTINGS_TEXT) last.push(b);
    else pages.push([b]);
  }
  return pages;
}

function addListings(c, uid, page, navId, emptyKey) {
  const pages = listingPages(codes.listingsFor(uid).map((r) => t('supply.list_line', { product: products.get(r.product_id)?.label || r.product, count: r.count, unit: r.count === 1 ? 'code' : 'codes', prices: supplierPricePair(r.price_cents) })));
  if (!pages.length) return c.text(t(emptyKey));
  const at = Math.min(Math.max(0, page), pages.length - 1);
  c.text(pages[at].join('\n')).text(t('supply.list_fee', feeVars()));
  if (pages.length > 1) {
    c.text(t('supply.list_page', { page: at + 1, pages: pages.length }))
      .row(button(navId(at - 1), t('supply.list_prev'), ButtonStyle.Secondary).setDisabled(at === 0), button(navId(at + 1), t('supply.list_next'), ButtonStyle.Secondary).setDisabled(at === pages.length - 1));
  }
  return c;
}

const listCard = (uid, page = 0) => addListings(new Card().text(t('supply.list_title')), uid, page, (n) => `sup:p:list:${uid}:${n}`, 'supply.list_empty');

const humanTime = (sec) => (sec < 60 ? `${Math.max(5, Math.ceil(sec / 5) * 5)} seconds` : `${Math.ceil(sec / 60)} minute${Math.ceil(sec / 60) === 1 ? '' : 's'}`);

function priceBreakdown(uid, pid, cents) {
  const others = codes.lowestOthers(uid, pid);
  const rank = others == null ? t('supply.check_rank_alone')
    : cents < others ? t('supply.check_rank_first', { next: usdExact(withFee(others)) })
      : cents === others ? t('supply.check_rank_tie', { market: usdExact(withFee(others)) })
        : t('supply.check_rank_behind', { market: usdExact(withFee(others)), listed: usdExact(others) });
  return t('supply.check_lines', {
    ...feeVars(), price: usdExact(cents), fee: usdExact(buyerFee(cents)), market: usdExact(withFee(cents)),
    yours: usdExact(supplierShare(cents)), cut: SHOP.houseCutPercent, rank,
  });
}

function listingCheck(uid, l, { count, review, extra = '' }) {
  const p = products.get(l.pid);
  const k = `${uid}:${l.nonce}`;
  return new Card().text(t('supply.check_title', { count, cape: p?.label || 'cape' })).text(priceBreakdown(uid, l.pid, l.cents))
    .text(review ? t('supply.check_review') : '').text(extra).text(t('supply.check_footer'))
    .row(
      button(`sup:list:go:${k}`, t('supply.check_go'), ButtonStyle.Success),
      button(`sup:list:edit:${k}`, t('supply.check_edit'), ButtonStyle.Secondary),
      button(`sup:list:cancel:${k}`, t('supply.check_cancel'), ButtonStyle.Secondary),
    );
}

const isApproved = (id) => suppliers.get(id)?.status === 'approved';
const agreedKey = (id) => `suprules.${id}`;
const agreedAt = (id) => Number(setting.get(agreedKey(id))) || null;
const canSell = (id) => isApproved(id) && Boolean(agreedAt(id));
const isHouse = (id) => id === 'house';
const nameFor = (id) => (isHouse(id) ? 'House stock' : `<@${id}>`);

function parsePrice(raw) {
  const cents = parseUsd(raw);
  return cents === null || cents < Math.round(SHOP.minPriceUsd * 100) || cents > Math.round(SHOP.maxPriceUsd * 100) ? null : cents;
}
/** One code per line, the same code twice counts once. */
const splitCodes = (text) => [...new Set(String(text).split(/\r?\n/).map((s) => s.trim()).filter(Boolean))];

// ---------- slash command: /supply ----------
async function command(interaction) {
  const sub = interaction.options.getSubcommand();
  const uid = interaction.user.id;

  if (!isApproved(uid)) return interaction.reply(note(t('supplier.not_supplier')));
  if (shopSwitch.paused() && ['add', 'price', 'remove', 'payout'].includes(sub)) return interaction.reply(note(t('supply.shop_paused')));
  if (sub === 'panel') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const ch = await deskChannel(interaction.guild, interaction.user);
    if (!ch) return interaction.editReply(asEdit(note(t('common.not_setup'))));
    if (!agreedAt(uid)) {
      await ch.send({ ...rulesCard(uid).payload(), allowedMentions: { users: [uid] } });
      return interaction.editReply(asEdit(note(t('apply.agree_first_here', { channel: `<#${ch.id}>` }))));
    }
    await postPanel(ch, uid);
    return interaction.editReply(asEdit(note(t('desk.opened', { channel: `<#${ch.id}>` }))));
  }
  if (!agreedAt(uid)) return interaction.reply(note(t('apply.agree_first')));
  if (sub === 'add') return interaction.showModal(addModal());

  if (sub === 'list') return interaction.reply(listCard(uid).payload({ ephemeral: true }));
  if (sub === 'balance') {
    const s = suppliers.get(uid);
    return interaction.reply(note(t('supply.balance', { min: usd(SHOP.minPayoutUsd * 100), available: usd(s.balance_cents), pending: usd(suppliers.pendingCents(uid)), sold: s.sold_count })));
  }
  if (sub === 'price' || sub === 'remove') {
    const pid = Number(interaction.options.getString('cape'));
    const p = products.get(pid);
    if (!p) return interaction.reply(note(t('common.error')));
    if (sub === 'remove') {
      const { count: n } = await pullStock(interaction.client, uid, p);
      return interaction.reply(note(t('supply.removed', { count: n, product: p.label })));
    }
    return setPrice(interaction, uid, p, parsePrice(interaction.options.getNumber('price')));
  }
  if (sub === 'payout') {
    const coin = coinById(interaction.options.getString('coin'));
    const address = interaction.options.getString('address').trim();
    const creditConfig = require('../credit/config');
    if (creditConfig.canUse(uid, 'conversion')) return interaction.reply(payoutModeCard(uid, { coin, address }));
    return interaction.reply(cashoutCard(uid, coin, address));
  }
}

/** Takes every code of one cape off sale. Codes in an open order come off if that order falls through. */
async function pullStock(client, uid, p) {
  const count = codes.pull(uid, p.id);
  refreshShop(client);
  refreshPanel(client, uid);
  if (count) await logPull(client, uid, p, count, []);
  return { count, reserved: codes.reservedFor(uid, p.id) };
}

/**
 * Changes one cape's price. House stock has no wait between changes, so a mistyped price can be fixed at once.
 * count is codes on sale only. inReview codes got the new price too.
 */
function repriceStock(client, uid, p, cents) {
  const from = codes.lowestOf(uid, p.id);
  const wait = from === cents || isHouse(uid) ? 0 : prices.repriceWait(uid, p.id);
  if (wait) return { wait };
  const count = codes.reprice(uid, p.id, cents);
  if (count && from !== cents) {
    prices.repriced(uid, p.id);
    prices.note(p.id, { uid, kind: 'price', from, to: cents, count });
  }
  refreshShop(client);
  const inReview = db.prepare(`SELECT COUNT(*) n FROM codes WHERE supplier_id = ? AND product_id = ? AND status = 'review'`).get(uid, p.id).n;
  return { count, inReview, reserved: codes.reservedFor(uid, p.id) };
}

async function setPrice(interaction, uid, p, cents) {
  if (!cents) return interaction.reply(note(t('supply.bad_price', { min: usd(SHOP.minPriceUsd * 100), max: usd(SHOP.maxPriceUsd * 100) })));
  const { wait, count: n, reserved: busy } = repriceStock(interaction.client, uid, p, cents);
  if (wait) return interaction.reply(note(t('supply.price_wait', { product: p.label, time: humanTime(wait / 1000) })));
  await interaction.reply(note([t('supply.price_updated', { count: n, product: p.label }), n ? priceBreakdown(uid, p.id, cents) : supplierPricePair(cents), busy ? t('supply.price_reserved', { count: busy }) : ''].filter(Boolean).join('\n')));
  await refreshPanel(interaction.client, uid);
  if (n) await pingUndercut(interaction.client, p.id, cents, uid).catch((e) => console.warn('undercut', e.message));
}

/** What a payout is made of, as one line: sales covered, total sold, what Capeify kept and what the supplier gets. q is a quote or a saved payout. */
function breakdownLine(q, staff = false) {
  const pct = q.sold ? Math.round((q.kept * 1000) / q.sold) / 10 : SHOP.houseCutPercent;
  return t(staff ? 'supply.cashout_breakdown_staff' : 'supply.cashout_breakdown', { n: q.n, sales: q.n === 1 ? 'sale' : 'sales', sold: usdExact(q.sold), kept: usdExact(q.kept), pct, receive: usdExact(q.receive) });
}
const savedQuote = (p) => ({ n: p.sales_n, sold: p.sold_cents, kept: p.kept_cents, other: p.other_cents, receive: p.amount_cents });

/** Why this supplier can't cash out right now, or null. */
function payoutBlock(uid, coin, address, byStaff = false) {
  if (!coin || !address) return t('common.error');
  if (funds.blocked(uid)) return byStaff ? (funds.paused() ? `Payouts are paused. Run \`${funds.resumeWith()}\` first.` : `<@${uid}>'s money is frozen. Run \`/funds unfreeze\` first.`) : t('supply.payout_paused');
  if (funds.payoutStop(uid) === 'report') return byStaff ? `<@${uid}> has an open buyer report. Settle it before paying them out.` : t('supply.payout_reported');
  const s = suppliers.get(uid);
  const min = byStaff ? 1 : SHOP.minPayoutUsd * 100;
  if (!s || s.balance_cents < min) return t('supply.payout_low', { min: usd(min), available: usd(s?.balance_cents || 0) });
  return null;
}

const pendingCashouts = new Map(); // uid -> { coin, address, at }
const SALES_PER_PAGE = 12;

/** The private "check before you cash out" card: the breakdown from their real sales, with Confirm, View sales and Cancel. */
function cashoutCard(uid, coin, address) {
  const block = payoutBlock(uid, coin, address);
  if (block) return note(block);
  const amount = suppliers.get(uid).balance_cents;
  const q = payoutMath.quote(uid, amount);
  const nonce = require('node:crypto').randomBytes(4).toString('hex');
  pendingCashouts.set(uid, { coin: coin.id, address, amount, nonce, at: Date.now() });
  const pct = q.sold ? Math.round((q.kept * 1000) / q.sold) / 10 : SHOP.houseCutPercent;
  const c = new Card().text(t('supply.cashout_title', { amount: usdExact(amount) })).text(breakdownLine(q)).text(t('supply.cashout_once', { pct }));
  if (q.held) c.text(t('supply.cashout_held', { held: usdExact(q.held) }));
  if (q.other) c.text(t('supply.cashout_other', { other: usdExact(q.other) }));
  return c.text(t('supply.cashout_to', { coin: coin.label, address }))
    .row(button(`sup:co:go:${uid}:${nonce}`, t('supply.cashout_go'), ButtonStyle.Success), button(`sup:co:sales:${uid}:0`, t('supply.cashout_sales'), ButtonStyle.Secondary), button(`sup:co:no:${uid}`, t('supply.cashout_cancel'), ButtonStyle.Secondary))
    .payload({ ephemeral: true });
}

/** One page of the sales behind a payout: date, cape, sold price, what Capeify kept and the supplier's share. Never codes or buyers. */
function salesPage(rows, page, navId) {
  if (!rows.length) return note(t('supply.payout_sales_none'));
  const pages = Math.ceil(rows.length / SALES_PER_PAGE);
  const at = Math.min(Math.max(0, page), pages - 1);
  const lines = rows.slice().reverse().slice(at * SALES_PER_PAGE, (at + 1) * SALES_PER_PAGE).map((x) => t('supply.payout_sale_line', {
    date: `<t:${Math.floor((x.sold_at || 0) / 1000)}:d>`, cape: products.get(x.product_id)?.label || x.product || 'Cape', price: usdExact(x.price), kept: usdExact(x.kept), share: usdExact(x.share),
    part: x.part < x.share ? t('supply.payout_sale_part', { part: usdExact(x.part) }) : '',
  }));
  const c = new Card().text(t('supply.payout_sales_title', { page: at + 1, pages, n: rows.length, sales: rows.length === 1 ? 'sale' : 'sales' })).text(lines.join('\n'));
  if (pages > 1) c.row(button(navId(at - 1), t('supply.payout_sales_prev'), ButtonStyle.Secondary).setDisabled(at === 0), button(navId(at + 1), t('supply.payout_sales_next'), ButtonStyle.Secondary).setDisabled(at >= pages - 1));
  return c.payload({ ephemeral: true });
}
const savedRows = (pid) => payoutMath.rows(pid).map((x) => ({ ...x, price: x.price_cents, kept: x.kept_cents, share: x.share_cents, part: x.part_cents }));

/** byStaff: a payout owner is paying out someone who is no longer a supplier, so the minimum doesn't apply. */
async function payout(client, uid, coin, address, { byStaff = false, amount = null } = {}) {
  const block = payoutBlock(uid, coin, address, byStaff);
  if (block) return block;
  const pay = amount ?? suppliers.get(uid).balance_cents;
  if (suppliers.get(uid).balance_cents < pay) return t('supply.payout_low', { min: usd(byStaff ? 0.01 : SHOP.minPayoutUsd), available: usd(suppliers.get(uid).balance_cents) });
  const pid = suppliers.requestPayout(uid, pay, coin.id, address);
  if (!pid) return t('common.error');
  const msg = await guild.log(client, guild.pingPayers(payoutCard(suppliers.payout(pid)).payload()), 'actions');
  if (!msg) {
    suppliers.resolvePayout(pid, false);
    db.prepare(`UPDATE payouts SET status = 'failed' WHERE id = ?`).run(pid);
    console.error(`payout #${pid}: couldn't post the staff card, request undone`);
    return t('supply.payout_not_posted');
  }
  suppliers.setPayoutMsg(pid, `${msg.channelId}:${msg.id}`);
  refreshPanel(client, uid);
  return t('supply.payout_sent', { amount: usd(pay), coin: coin.label, breakdown: breakdownLine(savedQuote(suppliers.payout(pid))) }).trim();
}

const CREDIT_PRESETS_CENTS = [500, 1000, 1500, 2000, 5000, 10000];
const pendingConversions = new Map(); // `${uid}:${nonce}` -> { uid, creditCents, cryptoCents, coinId, address, at }
let convSeq = 0;

/** 3-choice payout menu when supplier conversions are enabled: All crypto, All Capeify Credit, or Some of each. */
function payoutModeCard(uid, { coin = null, address = null } = {}) {
  const creditConfig = require('../credit/config');
  const s = suppliers.get(uid);
  const avail = s?.balance_cents || 0;
  const minCrypto = SHOP.minPayoutUsd * 100;
  const minConv = creditConfig.supplierConversionMinCents();
  const maxConv = creditConfig.supplierConversionMaxCents();
  const wallets = suppliers.addresses(uid);
  const hasCryptoWallet = Boolean((coin && address) || wallets.length);

  if (funds.blocked(uid)) return note(t('supply.payout_paused'));
  if (funds.payoutStop(uid) === 'report') return note(t('supply.payout_reported'));
  if (avail < Math.min(minCrypto, minConv)) {
    return note(`Available earnings (**${usdExact(avail)}**) are below the minimum payout.`);
  }

  const canAllCrypto = hasCryptoWallet && avail >= minCrypto;
  const canAllCredit = avail >= minConv && avail <= maxConv;
  const canSplit = hasCryptoWallet && avail >= minConv + minCrypto;

  const lines = [
    '### Choose how to take your payout',
    `**Available earnings:** ${usdExact(avail)}${suppliers.pendingCents(uid) ? ` (${usdExact(suppliers.pendingCents(uid))} held — not eligible)` : ''}`,
    '-# Only available earnings can be used. Credit can only be spent at Capeify and can never be turned back into crypto.',
  ];
  if (coin && address) pendingCashouts.set(uid, { coin: coin.id, address, at: Date.now() });
  const btns = [
    button(`sup:pmode:crypto:${uid}`, 'All crypto', ButtonStyle.Primary).setDisabled(!canAllCrypto),
    button(`sup:pmode:credit:${uid}`, 'All Capeify Credit', ButtonStyle.Success).setDisabled(!canAllCredit),
    button(`sup:pmode:split:${uid}`, 'Some of each', ButtonStyle.Secondary).setDisabled(!canSplit),
  ];
  return new Card().text(lines.join('\n')).row(...btns).payload({ ephemeral: true });
}

/** Credit preset buttons ($5, $10, $15, $20, $50, $100, Custom) hiding amounts the supplier can't afford. */
function creditAmountPickerCard(uid, mode, coin, address) {
  const s = suppliers.get(uid);
  const avail = s?.balance_cents || 0;
  const minCrypto = SHOP.minPayoutUsd * 100;
  const maxForMode = mode === 'split' ? avail - minCrypto : avail;
  const affordable = CREDIT_PRESETS_CENTS.filter((c) => c <= maxForMode);
  const card = new Card()
    .text(`### ${mode === 'split' ? 'Split payout: pick Capeify Credit amount' : 'All Capeify Credit'}`)
    .text([
      `**Available earnings:** ${usdExact(avail)}`,
      mode === 'split'
        ? `Pick how much to take as Capeify Credit. The rest goes to **${coin.label}** (minimum crypto payout: **${usdExact(minCrypto)}**).`
        : 'Pick an amount from $5 to $1,000, or press Custom.',
    ].join('\n'));
  const btns = affordable.map((c) => button(`sup:pcr:amt:${uid}:${mode}:${c}`, usd(c), ButtonStyle.Primary));
  btns.push(button(`sup:pcr:custom:${uid}:${mode}`, 'Custom', ButtonStyle.Secondary));
  for (let i = 0; i < btns.length; i += 5) card.row(...btns.slice(i, i + 5));
  if (coin && address) pendingCashouts.set(uid, { coin: coin.id, address, at: Date.now() });
  return card.payload({ ephemeral: true });
}

/** Pre-confirm summary for All Capeify Credit or Split payout. */
function conversionConfirmCard(uid, creditCents, cryptoCents, coin, address) {
  const creditConfig = require('../credit/config');
  const creditLedger = require('../credit/ledger');
  const s = suppliers.get(uid);
  const avail = s?.balance_cents || 0;
  const minConv = creditConfig.supplierConversionMinCents();
  const maxConv = creditConfig.supplierConversionMaxCents();
  const minCrypto = SHOP.minPayoutUsd * 100;

  if (funds.blocked(uid)) return note(t('supply.payout_paused'));
  if (funds.payoutStop(uid) === 'report') return note(t('supply.payout_reported'));
  if (creditCents < minConv || creditCents > maxConv) {
    return note(`Capeify Credit amount must be between **${usdExact(minConv)}** and **${usdExact(maxConv)}**.`);
  }
  if (creditCents + cryptoCents > avail) {
    return note(`Total (**${usdExact(creditCents + cryptoCents)}**) exceeds your available earnings (**${usdExact(avail)}**).`);
  }
  if (cryptoCents > 0 && cryptoCents < minCrypto) {
    return note(`The crypto remainder (**${usdExact(cryptoCents)}**) is below the **${usdExact(minCrypto)}** payout minimum. Lower the credit amount or take it all as Capeify Credit.`);
  }
  const w = creditLedger.getWallet(uid);
  const cap = creditConfig.maxBalanceCents();
  if (w.frozen) return note('Your Capeify Credit wallet is frozen.');
  if (w.available_cents + w.reserved_cents + creditCents > cap) {
    return note(`Adding **${usdExact(creditCents)}** would push your Capeify Credit wallet over the **${usdExact(cap)}** balance cap.`);
  }

  const nonce = String(++convSeq);
  pendingConversions.set(`${uid}:${nonce}`, {
    uid,
    creditCents,
    cryptoCents,
    coinId: coin?.id || null,
    address: address || null,
    at: Date.now(),
  });
  const left = avail - creditCents - cryptoCents;
  const lines = [
    `**Capeify Credit (instant):** ${usdExact(creditCents)}`,
    cryptoCents > 0 ? `**Crypto payout (${coin.label}):** ${usdExact(cryptoCents)} to \`${address}\` (standard network fee applies; goes through normal approval)` : '**Crypto payout:** $0.00',
    `**Earnings left after:** ${usdExact(left)}`,
    '',
    '**Important:** Capeify Credit can only be spent at Capeify and **cannot be turned back into crypto or supplier earnings**.',
  ];
  return new Card()
    .text('### Confirm supplier payout')
    .text(lines.join('\n'))
    .row(
      button(`sup:pcr:go:${uid}:${nonce}`, 'Confirm payout', ButtonStyle.Success),
      button(`sup:pcr:no:${uid}:${nonce}`, 'Cancel', ButtonStyle.Secondary),
    )
    .payload({ ephemeral: true });
}

async function executeConversionPayout(client, uid, p, nonce) {
  const txKey = `sup-conv:${uid}:${nonce}`;
  let res;
  try {
    res = suppliers.requestCreditPayout(uid, p.creditCents, p.cryptoCents, p.coinId, p.address, txKey);
  } catch (e) {
    if (e.creditError?.error === 'balance_cap') return `Cannot convert: would exceed the ${usdExact(e.creditError.capCents)} Capeify Credit cap.`;
    if (e.creditError?.error === 'wallet_frozen' || e.creditError?.error === 'global_frozen') return 'Capeify Credit is currently frozen.';
    throw e;
  }
  if (!res.ok) return `Payout could not be completed (${res.error}).`;
  if (res.idempotent) return 'Already processed.';

  await guild.log(client, new Card().text(`<@${uid}> converted **${usdExact(res.creditCents)}** of supplier earnings to Capeify Credit (payout #${res.creditPid})${res.cryptoCents ? ` + requested **${usdExact(res.cryptoCents)}** in ${p.coinId.toUpperCase()} (payout #${res.cryptoPid})` : ''}.`).payload(), 'credit');

  let cryptoNote = '';
  if (res.cryptoPid) {
    const coin = coinById(p.coinId);
    const msg = await guild.log(client, guild.pingPayers(payoutCard(suppliers.payout(res.cryptoPid)).payload()), 'actions');
    if (!msg) {
      // Only undo the crypto part; leave the instant credit untouched.
      suppliers.resolvePayout(res.cryptoPid, false);
      db.prepare(`UPDATE payouts SET status = 'failed' WHERE id = ?`).run(res.cryptoPid);
      cryptoNote = `\nCould not post the crypto payout card, so **${usdExact(res.cryptoCents)}** was returned to your supplier earnings. Your **${usdExact(res.creditCents)}** Capeify Credit was kept.`;
    } else {
      suppliers.setPayoutMsg(res.cryptoPid, `${msg.channelId}:${msg.id}`);
      cryptoNote = `\nYour **${usdExact(res.cryptoCents)}** **${coin?.label || p.coinId}** payout (#${res.cryptoPid}) was sent for normal approval.`;
    }
  }
  refreshPanel(client, uid);
  return `Added **${usdExact(res.creditCents)}** to your Capeify Credit balance (new balance: **${usdExact(res.creditBalanceCents)}**).${cryptoNote}`;
}

const appKey = (uid) => `supapp.${uid}`;
const deskKey = (uid) => `supch.${uid}`;
const ticketOf = (uid) => {
  const ch = uid && uid !== 'house' ? setting.get(deskKey(uid)) : '';
  return ch ? ` <#${ch}>` : '';
};

function whoCard(pid) {
  const p = products.get(pid);
  if (!p) return note('No cape with that name.');
  const rows = codes.listedByProduct(pid);
  const c = new Card().text(t('who.title', { cape: p.label || p.name }));
  if (!rows.length) return c.text(t('who.empty')).payload({ ephemeral: true });
  return c.text(capLines(rows.map((r) => t('who.line', {
    who: nameFor(r.supplier_id),
    ticket: ticketOf(r.supplier_id),
    count: r.count,
    unit: r.count === 1 ? 'code' : 'codes',
    price: usd(r.price_cents),
  })))).payload({ ephemeral: true });
}

async function whoCommand(interaction) {
  if (!guild.canPay(interaction.user)) return interaction.reply(note(t('who.denied')));
  return interaction.reply(whoCard(Number(interaction.options.getString('cape'))));
}
const panelKey = (uid) => `suppanel.${uid}`;

function applicationCard(uid, a, status) {
  const c = new Card().text(t('apply.ticket_title'))
    .text(t('apply.ticket_details', {
      mention: `<@${uid}>`, capes: a.q1 || '-', amount: a.q2 || '-', note: a.q3 || '-',
      strikes: trust.strikesSince(uid, 30 * 86400000), applied: stamp(a.at),
    }));
  if (status) return c.divider().text(status);
  return c.divider().text(t('apply.ticket_welcome', { mention: `<@${uid}>` }))
    .row(button(`sup:t:accept:${uid}`, t('apply.accept_button'), ButtonStyle.Success), button(`sup:t:decline:${uid}`, t('apply.decline_button'), ButtonStyle.Danger));
}

const closeButton = (uid) => button(`sup:t:close:${uid}`, t('desk.btn_close'), ButtonStyle.Secondary);

function rulesCard(uid, readAt) {
  const c = new Card().text(t('apply.rules_title')).text(t('apply.rules', vars()));
  if (readAt) return c.divider().text(t('apply.rules_read', { mention: `<@${uid}>`, time: stamp(readAt) }));
  return c.row(button(`sup:t:read:${uid}`, t('apply.rules_button'), ButtonStyle.Success), closeButton(uid));
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * After the rules text changes, edits the rules message in every open supplier ticket to the new text.
 * Whoever already agreed stays agreed. Runs once per rules text. Returns how many messages it edited.
 */
async function refreshRulesCards(client, gapMs = 1500) {
  const sig = require('node:crypto').createHash('sha256').update(`2:${t('apply.rules', vars())}`).digest('hex').slice(0, 16);
  if (setting.get('suprules.text') === sig) return 0;
  // Older rules messages have a different heading (an emoji in it), so match the words and the numbered rules, not the exact title.
  const title = t('apply.rules_title').split('\n')[0].replace(/^[#\s]+/, '');
  const isRules = (m) => { const body = JSON.stringify(m.components || []); return body.includes(title) && body.includes('`1`') && body.includes('`3`'); };
  let edited = 0;
  for (const { key, value } of db.prepare(`SELECT key, value FROM settings WHERE key LIKE 'supch.%' AND value IS NOT NULL`).all()) {
    const uid = key.slice('supch.'.length);
    try {
      const ch = await client.channels.fetch(value).catch(() => null);
      const recent = ch && (await ch.messages.fetch({ limit: 100 }));
      const mine = recent && [...recent.values()].filter((m) => m.author?.id === client.user.id && isRules(m));
      for (const m of mine || []) {
        await m.edit({ ...asEdit(rulesCard(uid, agreedAt(uid)).payload()), attachments: [] });
        edited++;
        await pause(gapMs);
      }
    } catch (e) {
      console.warn(`Supplier rules in ticket of ${uid}: ${e.message}`);
    }
  }
  setting.set('suprules.text', sig);
  if (edited) console.log(`Supplier rules: updated ${edited} posted rules message(s)`);
  return edited;
}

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

async function closeApplicationCard(client, uid, status) {
  const [chId, msgId] = (setting.get(appKey(uid)) || '').split(':');
  if (!chId) return;
  const ch = await client.channels.fetch(chId).catch(() => null);
  const msg = ch && (await ch.messages.fetch(msgId).catch(() => null));
  const tk = ch && tickets.byChannel(ch.id);
  const a = tk ? JSON.parse(tk.data || '{}') : {};
  if (msg) await msg.edit({ ...asEdit(applicationCard(uid, a, status).payload()), attachments: [] }).catch(() => {});
}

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

const deskPageIndexByUid = new Map();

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
    .text(t('desk.listings_title'));
  addListings(c, uid, deskPageIndexByUid.get(uid) || 0, (n) => `sup:p:page:${uid}:${n}`, 'desk.listings_empty')
    .divider()
    .text(t('desk.wallets_title'))
    .text(wallets.length ? wallets.map((w) => `${coinById(w.coin)?.label || w.coin}: \`${w.address}\``).join('\n') : t('desk.wallets_empty'));
  const b = (action, key, style = ButtonStyle.Secondary, disabled = false) => button(`sup:p:${action}:${uid}`, t(key), style).setDisabled(disabled);
  const on = pingsOn(uid);
  const creditConfig = require('../credit/config');
  const canCashoutCredit = creditConfig.canUse(uid, 'conversion') && s.balance_cents >= creditConfig.supplierConversionMinCents();
  c.row(b('add', 'desk.btn_add', ButtonStyle.Success), b('price', 'desk.btn_price', ButtonStyle.Secondary, !listings.length), b('pull', 'desk.btn_pull', ButtonStyle.Secondary, !listings.length && !live.reserved))
    .row(b('wallets', 'desk.btn_wallets', ButtonStyle.Primary), b('cashout', 'desk.btn_cashout', ButtonStyle.Secondary, (!wallets.length || s.balance_cents < min) && !canCashoutCredit), b('sales', 'desk.btn_sales'))
    .row(b('market', 'desk.btn_market'), b('guide', 'desk.btn_guide'), b('pings', on ? 'desk.btn_pings_on' : 'desk.btn_pings_off', on ? ButtonStyle.Success : ButtonStyle.Secondary))
    .row(closeButton(uid))
    .text(t('desk.footer', { ...vars(), updated: `<t:${Math.floor(Date.now() / 1000)}:R>` }));
  return c;
}

async function postPanel(ch, uid) {
  const msg = await ch.send(panelCard(uid).payload());
  setting.set(panelKey(uid), `${ch.id}:${msg.id}`);
  return msg;
}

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

/** Keeps a desk at the bottom of its ticket: if anything was sent after it, post it again and remove the old one. */
async function bumpPanel(client, uid) {
  const saved = setting.get(panelKey(uid));
  if (!saved) return false;
  const [chId, msgId] = saved.split(':');
  const ch = await client.channels.fetch(chId);
  const newest = (await ch.messages.fetch({ limit: 1 })).first();
  if (newest?.id === msgId) return false;
  const p = panelCard(uid).payload();
  const msg = await ch.send({ ...p, flags: p.flags | MessageFlags.SuppressNotifications });
  // The ticket was closed or a new desk was posted while this one was sending: keep that result.
  if (setting.get(panelKey(uid)) !== saved) {
    await msg.delete().catch(() => {});
    return false;
  }
  setting.set(panelKey(uid), `${chId}:${msg.id}`);
  await ch.messages.delete(msgId).catch((e) => { if (e.code !== 10008) console.error(`old supplier panel ${uid}:`, e.message); });
  return true;
}

async function bumpPanels(client) {
  for (const { user_id: uid } of suppliers.deskSignatures()) {
    await bumpPanel(client, uid).catch((e) => { if (e.code !== 10003) console.error(`supplier panel bump ${uid}:`, e.message); });
  }
}

const deskSeen = new Map();
async function refreshChangedPanels(client) {
  for (const { user_id: uid, sig } of suppliers.deskSignatures()) {
    if (deskSeen.get(uid) === sig) continue;
    deskSeen.set(uid, sig);
    await refreshPanel(client, uid);
  }
}

const lastPing = new Map();
async function pingUndercut(client, pid, cents, byId) {
  const p = products.get(pid);
  for (const r of suppliers.undercut(pid, cents, byId)) {
    if (!pingsOn(r.supplier_id)) continue;
    const k = `${r.supplier_id}:${pid}:${r.price}`;
    if (lastPing.has(k) && lastPing.get(k) <= cents) continue;
    lastPing.set(k, cents);
    await notifySupplier(client, r.supplier_id, t('desk.undercut', { mention: `<@${r.supplier_id}>`, product: p?.label, price: usd(cents), prices: supplierPricePair(r.price), market: usdExact(withFee(cents)) }));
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

const PULL_MAX = 120; // a modal text box holds 4000 characters
const pullShown = new Map();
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
  await guild.log(client, new Card().text(t('supply.pulled_log', { mention: nameFor(uid), count: n, product: p.label, codes: shown ? ` (${shown}${list.length > 15 ? ', …' : ''})` : '', left })).payload(), 'suppliers');
}

async function pullPicked(interaction, uid, pid) {
  const p = products.get(pid);
  const ids = pullShown.get(`${uid}:${pid}`);
  if (!p || !ids) return interaction.reply(note(t('desk.pull_expired')));
  pullShown.delete(`${uid}:${pid}`);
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

function payoutCard(p, { warn = '', seen = null } = {}) {
  const coin = coinById(p.coin);
  const c = new Card().text(t('supply.payout_staff', { id: p.id, mention: `<@${p.supplier_id}>`, ticket: ticketOf(p.supplier_id), amount: usd(p.amount_cents), coin: coin?.label || p.coin, address: p.address }));
  if (p.sales_n != null) {
    c.text(breakdownLine(savedQuote(p), true));
    if (p.other_cents) c.text(t('supply.cashout_other', { other: usdExact(p.other_cents) }));
  }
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
  if (p.sales_n) row.push(button(`sup:ps:${p.id}:0`, t('supply.cashout_sales'), ButtonStyle.Secondary));
  return c.row(...row);
}

/** For staff: why this payout must wait, or '' if it can go ahead. */
function payoutStopText(p) {
  const why = funds.payoutStop(p.supplier_id);
  if (!why) return '';
  return t(why === 'report' ? 'supply.payout_stop_report' : 'supply.payout_stop_owes', { mention: `<@${p.supplier_id}>`, owes: usd(Math.abs(suppliers.get(p.supplier_id)?.balance_cents || 0)) });
}

/** Puts the reason to wait on a supplier's open payout cards and tells both payout owners. */
async function warnOpenPayouts(client, uid) {
  for (const p of db.prepare(`SELECT * FROM payouts WHERE supplier_id = ? AND status IN ('requested', 'approved')`).all(uid)) {
    const warn = payoutStopText(p);
    if (!warn) continue;
    if (p.tx) continue; // already sent and seen on the chain, there's nothing to stop
    await editPayoutCard(client, p, payoutCard(p, { warn }));
    await guild.log(client, guild.pingPayers(new Card().text(t('supply.payout_warn', { id: p.id, amount: usd(p.amount_cents), why: warn })).payload()), 'actions');
  }
}

/** Redraws a supplier's open payout cards with their current warning (clearing stale warnings once reports settle). */
async function refreshOpenPayouts(client, uid) {
  for (const p of db.prepare(`SELECT * FROM payouts WHERE supplier_id = ? AND status IN ('requested', 'approved')`).all(uid)) {
    if (p.tx) continue;
    await editPayoutCard(client, p, payoutCard(p, { warn: payoutStopText(p) }));
  }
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

const approvingPayouts = new Set();
const payoutSeen = new Set();
let watchingPayouts = false;
async function watchPayouts(client) {
  if (watchingPayouts) return;
  watchingPayouts = true;
  try {
    for (const p of suppliers.approvedPayouts()) {
      const coin = coinById(p.coin);
      if (!coin || !p.coin_units) continue;
      let r;
      try { r = await payouts.check(p, coin); } catch (e) { console.warn(`payout #${p.id} check: ${e.message}`); continue; }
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
  return [head, capLines(lines, TEXT_LIMIT - 100 - head.length - 120, (n) => t('desk.sales_more', { n }))].join('\n');
}

function marketText(uid) {
  const lines = suppliers.market(uid).map((r) => t('desk.market_line', {
    product: products.get(r.id)?.label || r.name, listed: r.listed, lowest: r.lowest ? usd(r.lowest) : '-', market: r.lowest ? usdExact(withFee(r.lowest)) : '-',
    sold: r.sold_week, mine: r.mine ? `\n${t(r.mine > 1 ? 'desk.market_mine_many' : 'desk.market_mine', { count: r.mine, prices: supplierPricePair(r.my_lowest) })}` : '',
  }));
  const title = t('desk.market_title');
  const footer = t('desk.market_footer');
  return [title, capLines(lines, TEXT_LIMIT - 100 - title.length - footer.length), footer].join('\n');
}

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
      return interaction.reply(w ? cashoutCard(uid, coin, w.address) : note(t('desk.no_wallets')));
    }
    return;
  }

  const [, , action, owner, page] = id.split(':');
  const turnPage = () => {
    deskPageIndexByUid.set(owner, Number(page) || 0);
    return interaction.update({ ...asEdit(panelCard(owner).payload()), attachments: [] });
  };
  if (uid !== owner && guild.isStaff(interaction.member)) {
    if (action === 'page') return turnPage();
    if (action === 'sales') return interaction.reply(note(salesText(owner, true)));
    if (action === 'market') return interaction.reply(note(marketText(owner)));
    if (action === 'guide') return interaction.reply(note(t('desk.guide', vars())));
  }
  if (uid !== owner) return interaction.reply(note(t('desk.not_yours')));
  if (!isApproved(uid)) return interaction.reply(note(t('supplier.not_supplier')));
  if (!agreedAt(uid)) return interaction.reply(note(t('apply.agree_first')));

  if (action === 'page') return turnPage();
  if (action === 'list') return interaction.update(asEdit(listCard(uid, Number(page) || 0).payload()));
  if (action === 'add') return interaction.showModal(addModal());
  if (action === 'pull') {
    const capes = [...new Set(codes.listingsFor(uid).map((r) => r.product_id))];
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
    const creditConfig = require('../credit/config');
    if (creditConfig.canUse(uid, 'conversion')) return interaction.reply(payoutModeCard(uid));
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

  // Closing only deletes the channel. Codes, balance and payouts live in the database and keep working:
  // supplier messages fall back to DMs, and /supply panel opens a new desk channel.
  if (action === 'close') {
    if (s?.status === 'pending') return interaction.reply(note(t('desk.close_pending')));
    const live = suppliers.liveCounts(target);
    const pay = suppliers.openPayouts(target);
    const summary = t('desk.close_confirm', {
      mention: `<@${target}>`, listed: live.available, review: live.review, reserved: live.reserved,
      ready: usd(s?.balance_cents || 0), held: usd(suppliers.pendingCents(target)), payouts: pay.n, payout_total: usd(pay.s),
    });
    return interaction.reply({
      ...new Card().text(summary)
        .row(button(`sup:t:closeok:${target}`, t('desk.close_yes'), ButtonStyle.Danger), button(`sup:t:closeno:${target}`, t('desk.close_no'), ButtonStyle.Secondary))
        .payload({ ephemeral: true }),
    });
  }
  if (action === 'closeno') return interaction.update(asEdit(note(t('desk.close_cancelled'))));
  if (action === 'closeok') {
    if (s?.status === 'pending') return interaction.update(asEdit(note(t('desk.close_pending'))));
    if (setting.get(deskKey(target)) !== interaction.channel.id) return interaction.update(asEdit(note(t('desk.close_wrong_channel'))));
    await interaction.update(asEdit(note(t('desk.close_done'))));
    const tk = tickets.byChannel(interaction.channel.id);
    if (!(await require('./transcripts').closeTicket(interaction, target, 10000))) return;
    if (tk) tickets.close(tk.id);
    for (const k of [deskKey(target), panelKey(target), appKey(target)]) setting.set(k, null);
    await notifySupplier(client, target, t('desk.closed_dm'));
    await guild.log(client, new Card().text(t('desk.closed_log', { staff: `<@${uid}>`, mention: `<@${target}>` })).payload(), 'suppliers');
    return;
  }

  if (action === 'accept') {
    if (s?.status === 'approved') return interaction.reply(note(t('apply.already_decided')));
    suppliers.setStatus(target, 'approved');
    const role = guild.get('supplierRole');
    if (role) await interaction.guild.members.fetch(target).then((m) => m.roles.add(role)).catch(() => {});
    await interaction.update({ ...asEdit(applicationCard(target, appData(interaction.channel.id), t('apply.accepted', { staff: `<@${uid}>`, time: stamp() })).payload()), attachments: [] });
    require('./stats').syncStaffSellers(client, [target]).catch(() => {});
    await interaction.channel.send({ ...rulesCard(target).payload(), allowedMentions: { users: [target] } });
    await interaction.channel.send({ content: t('apply.accepted_ping', { mention: `<@${target}>` }), allowedMentions: { users: [target] } });
    const who = await client.users.fetch(target).catch(() => null);
    if (who) await who.send(asEdit(note(t('apply.accepted_dm', { channel: `<#${interaction.channel.id}>` })))).catch(() => {});
    await guild.log(client, new Card().text(`<@${uid}> accepted <@${target}> as a supplier in <#${interaction.channel.id}>.`).payload(), 'suppliers');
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
    await guild.log(client, new Card().text(`<@${uid}> declined <@${target}>'s supplier application. Reason: ${reason}`).payload(), 'suppliers');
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
const badAddress = (e) => /invalid|\b(400|404|422)\b/i.test(e?.message || '') && !/rate limit|429|timeout|timed out|5\d\d/i.test(e?.message || '');

function alreadyText(list) {
  if (!list.length) return '';
  const lines = list.map(({ code, row }) => `- \`…${code.slice(-5)}\` ${STATUS_WHY[row.status] || row.status}${row.status === 'available' || row.status === 'review' ? ` as ${products.get(row.product_id)?.label || 'another cape'}` : ''}`);
  return t('supply.already', { count: list.length, list: capLines(lines, 1500) });
}

function precheckListing(uid, { pid, cents, pasted }, { dry = false } = {}) {
  if (!products.get(pid)) return { error: t('common.error') };
  if (!cents) return { error: t('supply.bad_price', { min: usd(SHOP.minPriceUsd * 100), max: usd(SHOP.maxPriceUsd * 100) }) };
  const already = [];
  const raw = [];
  for (const c of pasted) {
    const row = codes.find(c);
    if (row && row.status === 'removed' && row.supplier_id === uid) raw.push(c);
    else if (row) already.push({ code: c, row });
    else raw.push(c);
  }
  if (!raw.length) return { error: alreadyText(already) || t('supply.none_added'), already };
  const gate = vet.gate(uid, pid, cents, raw.length, { dry });
  if (gate.error) return { error: gate.error };
  return { raw, already, gate };
}

/**
 * Checks pasted codes and puts the good ones on sale. uid is a supplier, or 'house' for Capeify's own stock.
 * Returns { error, already? } or { added, skipped, failed: [why], held, already: [{ code, row }], status }.
 * l.added is set once codes are listed, so a caller can tell how far it got if something throws after that.
 */
async function listStock(client, uid, l, { onProgress = null, onRetry = null } = {}) {
  const { pid, cents } = l;
  const pre = precheckListing(uid, l);
  if (pre.error) {
    console.log(`Listing: ${uid} stopped before checking: ${pre.error.split('\n')[0].slice(0, 120)}`);
    return { error: pre.error, already: pre.already };
  }
  const { already, gate: g } = pre;
  for (const c of pre.raw) {
    const row = codes.find(c);
    if (row && row.status === 'removed' && row.supplier_id === uid) codes.forget(row.id);
  }
  let chk;
  try {
    chk = await codecheck.checkListing(pid, pre.raw, onProgress, onRetry);
  } catch (e) {
    if (g.reviewId) trust.dropReview(g.reviewId);
    throw e;
  }
  if (!isHouse(uid) && !isApproved(uid)) {
    if (g.reviewId) trust.dropReview(g.reviewId);
    return { error: t('supplier.not_supplier') };
  }
  console.log(`Listing: ${uid} checked ${pre.raw.length}: ${chk.good.length} good, ${chk.bad.length} failed, ${chk.unknown.length} unchecked`);
  const list = chk.good;
  const p = products.get(pid);
  if (chk.bad.length) {
    const wrong = chk.bad.filter((b) => b.wrongItem);
    await guild.log(client, new Card().text(`${nameFor(uid)} tried to list ${chk.bad.length} ${p?.label} code(s) that failed the check:\n${capLines(chk.bad.map((b) => `- ${b.why}`), 3000)}${wrong.length ? `\n**Listed as the wrong cape.**${isHouse(uid) ? '' : ' Consider `/vet strike`.'}` : ''}`).payload(), 'suppliers');
  }
  const { added, skipped } = list.length ? codes.add(pid, uid, cents, list, g.status, g.reviewId || null) : { added: 0, skipped: 0 };
  l.added = added;
  await vet.afterAdd(client, g, added);
  const held = chk.unknown.length ? await vet.holdUnchecked(client, uid, pid, cents, chk.unknown, chk.unknownWhy) : 0;
  if (added && g.status === 'available') prices.note(pid, { uid, kind: 'listed', to: cents, count: added });
  refreshShop(client);
  refreshPanel(client, uid);
  if (added && g.status === 'available') pingUndercut(client, pid, cents, uid).catch(() => {});
  return { added, skipped, failed: chk.bad.map((b) => b.why), held, already, status: g.status };
}

async function listCodes(interaction, uid, l) {
  // Discord only lets the bot edit this message for 15 minutes; a long check posts the result in their desk instead.
  const say = (txt) => interaction.editReply(asEdit(note(txt))).catch(() => notifySupplier(interaction.client, uid, txt));
  let lastEdit = Date.now();
  const onRetry = async (count) => {
    lastEdit = Date.now();
    await interaction.editReply(asEdit(note(t('supply.checking_retry', { count })))).catch(() => {});
  };
  const onProgress = async (done, total) => {
    if (!done || Date.now() - lastEdit < 8000) return;
    lastEdit = Date.now();
    await interaction.editReply(asEdit(note(t('supply.checking_progress', { done, count: total, time: humanTime(codecheck.estimateSeconds(total - done)) })))).catch(() => {});
  };
  const r = await listStock(interaction.client, uid, l, { onProgress, onRetry });
  if (r.error) return say(r.error);
  const skippedTxt = r.skipped ? t('supply.skipped', { count: r.skipped }) : '';
  const failedTxt = r.failed.length ? `\n${t('supply.check_failed', { count: r.failed.length, list: capLines(r.failed.map((why) => `- ${why}`), 1500) })}` : '';
  const heldTxt = r.held ? `\n${t('supply.check_held', { count: r.held })}` : '';
  const alreadyTxt = r.already.length ? `\n${alreadyText(r.already)}` : '';
  const newHold = Math.max(TR.newSupplierHoldHours || 0, SHOP.supplierHoldHours || 0);
  const holdnote = newHold > 0 ? ' and their money is held a bit longer' : '';
  return say(t(r.status === 'review' && r.added ? 'supply.added_review' : 'supply.added', { added: r.added, prices: supplierPricePair(l.cents), skipped: skippedTxt, holdnote }) + failedTxt + heldTxt + alreadyTxt);
}

/** Buttons and forms that change a supplier's listings, wallets or money. Looking at them stays open while the shop is paused. */
const CHANGES = /^sup:(pullcape:|pm:|pmode:|pcr:|addmodal|list:(?!cancel)|co:go:|p:(add|pull|price|wallets|cashout):)/;

async function handle(interaction) {
  const id = interaction.customId;
  const uid = interaction.user.id;
  if (shopSwitch.paused() && CHANGES.test(id)) return interaction.reply(note(t('supply.shop_paused')));

  if (id.startsWith('sup:pmode:')) {
    const [, , mode, owner] = id.split(':');
    if (owner !== uid) return interaction.reply(note(t('desk.not_yours')));
    if (!isApproved(uid)) return interaction.reply(note(t('supplier.not_supplier')));
    const creditConfig = require('../credit/config');
    if (!creditConfig.canUse(uid, 'conversion')) return interaction.reply(note('Supplier credit conversions are currently switched off.'));
    const saved = pendingCashouts.get(uid);
    const wallets = suppliers.addresses(uid);
    const defaultCoin = saved ? coinById(saved.coin) : wallets[0] ? coinById(wallets[0].coin) : null;
    const defaultAddr = saved ? saved.address : wallets[0]?.address || null;
    if (mode === 'crypto') {
      if (saved && defaultCoin && defaultAddr) return interaction.update(asEdit(cashoutCard(uid, defaultCoin, defaultAddr)));
      const list = wallets.map((w) => coinById(w.coin)).filter(Boolean);
      if (!list.length) return interaction.reply(note(t('desk.no_wallets')));
      return interaction.showModal(new ModalBuilder().setCustomId('sup:pm:cashout').setTitle(t('desk.cashout_modal_title').slice(0, 45))
        .addLabelComponents(selectLabel('desk.cashout_coin_label', coinSelect(list))));
    }
    if (mode === 'credit') {
      const avail = suppliers.get(uid)?.balance_cents || 0;
      return interaction.update(asEdit(conversionConfirmCard(uid, avail, 0, null, null)));
    }
    if (mode === 'split') {
      if (!defaultCoin || !defaultAddr) return interaction.reply(note(t('desk.no_wallets')));
      return interaction.update(asEdit(creditAmountPickerCard(uid, 'split', defaultCoin, defaultAddr)));
    }
    return;
  }

  if (id.startsWith('sup:pcr:')) {
    const parts = id.split(':');
    const [, , action, owner] = parts;
    if (owner !== uid) return interaction.reply(note(t('desk.not_yours')));
    if (!isApproved(uid)) return interaction.reply(note(t('supplier.not_supplier')));
    const creditConfig = require('../credit/config');
    if (!creditConfig.canUse(uid, 'conversion')) return interaction.reply(note('Supplier credit conversions are currently switched off.'));

    if (action === 'amt') {
      const mode = parts[4];
      const creditCents = Number(parts[5]);
      const avail = suppliers.get(uid)?.balance_cents || 0;
      const saved = pendingCashouts.get(uid);
      const wallets = suppliers.addresses(uid);
      const coin = saved ? coinById(saved.coin) : wallets[0] ? coinById(wallets[0].coin) : null;
      const address = saved ? saved.address : wallets[0]?.address || null;
      const cryptoCents = mode === 'split' ? avail - creditCents : 0;
      return interaction.update(asEdit(conversionConfirmCard(uid, creditCents, cryptoCents, coin, address)));
    }
    if (action === 'custom') {
      const mode = parts[4];
      return interaction.showModal(new ModalBuilder().setCustomId(`sup:pcr:modal:${uid}:${mode}`).setTitle('Custom Capeify Credit amount')
        .addLabelComponents(input('amount', 'Credit amount in USD ($5 to $1,000)', TextInputStyle.Short, true, 12)));
    }
    if (action === 'modal') {
      const mode = parts[4];
      const creditCents = creditConfig.parseStrictCents(interaction.fields.getTextInputValue('amount'));
      if (!creditCents) return interaction.reply(note('Enter a valid dollar amount between $5 and $1,000.'));
      const avail = suppliers.get(uid)?.balance_cents || 0;
      const saved = pendingCashouts.get(uid);
      const wallets = suppliers.addresses(uid);
      const coin = saved ? coinById(saved.coin) : wallets[0] ? coinById(wallets[0].coin) : null;
      const address = saved ? saved.address : wallets[0]?.address || null;
      const cryptoCents = mode === 'split' ? avail - creditCents : 0;
      return interaction.reply(conversionConfirmCard(uid, creditCents, cryptoCents, coin, address));
    }
    if (action === 'no') {
      const nonce = parts[4];
      pendingConversions.delete(`${uid}:${nonce}`);
      return interaction.update(asEdit(note('Payout cancelled.')));
    }
    if (action === 'go') {
      const nonce = parts[4];
      const key = `${uid}:${nonce}`;
      const pending = pendingConversions.get(key);
      pendingConversions.delete(key);
      if (!pending || Date.now() - pending.at > PENDING_MS) return interaction.update(asEdit(note(t('supply.cashout_expired'))));
      await interaction.deferUpdate();
      return interaction.editReply(asEdit(note(await executeConversionPayout(interaction.client, uid, pending, nonce))));
    }
    return;
  }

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
    await interaction.update(asEdit(new Card().text(`${ok ? 'Approved' : 'Denied'} <@${target}> by <@${uid}>`).payload()));
    if (ok) require('./stats').syncStaffSellers(interaction.client, [target]).catch(() => {});
    return;
  }
  if (id.startsWith('sup:addmodal:')) {
    if (!isApproved(uid)) return interaction.reply(note(t('supplier.not_supplier')));
    if (!agreedAt(uid)) return interaction.reply(note(t('apply.agree_first')));
    const l = {
      pid: Number(interaction.fields.getStringSelectValues('product')[0]),
      cents: parsePrice(interaction.fields.getTextInputValue('price')),
      pasted: splitCodes(interaction.fields.getTextInputValue('codes')),
    };
    const pre = precheckListing(uid, l, { dry: true });
    if (pre.error) return interaction.reply(note(pre.error));
    l.nonce = String(++listingSeq);
    pendingListings.set(uid, { ...l, at: Date.now() });
    const card = listingCheck(uid, l, { count: pre.raw.length, review: pre.gate.status === 'review', extra: pre.already.length ? alreadyText(pre.already) : '' });
    if (id === 'sup:addmodal:edit' && interaction.isFromMessage?.()) return interaction.update(asEdit(card.payload()));
    return interaction.reply(card.payload({ ephemeral: true }));
  }
  if (id.startsWith('sup:list:')) {
    const [, , action, owner, nonce] = id.split(':');
    if (owner !== uid) return interaction.reply(note(t('desk.not_yours')));
    if (listingBusy.has(uid)) return interaction.reply(note(t('supply.check_busy')));
    const l = pendingListings.get(uid);
    if (l && nonce && l.nonce !== nonce) return interaction.update(asEdit(note(t('supply.check_old'))));
    if (!l || Date.now() - l.at > PENDING_MS) {
      pendingListings.delete(uid);
      return interaction.update(asEdit(note(t('supply.check_expired'))));
    }
    if (action === 'edit') return interaction.showModal(addModal(l));
    if (action === 'cancel') { pendingListings.delete(uid); return interaction.update(asEdit(note(t('supply.check_cancelled')))); }
    if (!isApproved(uid)) { pendingListings.delete(uid); return interaction.update(asEdit(note(t('supplier.not_supplier')))); }
    if (!agreedAt(uid)) { pendingListings.delete(uid); return interaction.update(asEdit(note(t('apply.agree_first')))); }
    const pre = precheckListing(uid, l, { dry: true });
    pendingListings.delete(uid);
    if (pre.error) return interaction.update(asEdit(note(pre.error)));
    listingBusy.add(uid);
    const started = Date.now();
    const count = pre.raw.length;
    console.log(`Listing: ${uid} started checking ${count} code(s) for product ${l.pid}`);
    try {
      await interaction.update(asEdit(note(t('supply.checking', { count, time: humanTime(codecheck.estimateSeconds(count)) }))));
      return await listCodes(interaction, uid, l);
    } catch (e) {
      console.error(`Listing: ${uid} failed after ${Math.round((Date.now() - started) / 1000)}s:`, e);
      const txt = l.added ? t('supply.check_crashed_after', { count: l.added }) : t('supply.check_crashed');
      await interaction.editReply(asEdit(note(txt))).catch(() => notifySupplier(interaction.client, uid, txt));
    } finally {
      listingBusy.delete(uid);
      console.log(`Listing: ${uid} done in ${Math.round((Date.now() - started) / 1000)}s`);
    }
  }
  if (id.startsWith('sup:co:')) {
    const [, , action, owner, page, nav] = id.split(':');
    if (owner !== uid) return interaction.reply(note(t('desk.not_yours')));
    if (action === 'sales') {
      const view = salesPage(payoutMath.quote(uid, suppliers.get(uid)?.balance_cents || 0).rows, Number(page) || 0, (n) => `sup:co:sales:${uid}:${n}:n`);
      return nav ? interaction.update(asEdit(view)) : interaction.reply(view);
    }
    const pending = pendingCashouts.get(uid);
    if (action === 'no') {
      pendingCashouts.delete(uid);
      return interaction.update(asEdit(note(t('supply.cashout_cancelled'))));
    }
    if (!pending || pending.nonce !== page || Date.now() - pending.at > PENDING_MS) return interaction.update(asEdit(note(t('supply.cashout_expired'))));
    pendingCashouts.delete(uid);
    await interaction.deferUpdate();
    return interaction.editReply(asEdit(note(await payout(interaction.client, uid, coinById(pending.coin), pending.address, { amount: pending.amount }))));
  }
  if (id.startsWith('sup:ps:')) {
    const [, , pid, page, nav] = id.split(':');
    const p = suppliers.payout(Number(pid));
    if (!p || (p.supplier_id !== uid && !guild.isStaff(interaction.member))) return interaction.reply(note(t('desk.not_yours')));
    const view = salesPage(savedRows(p.id), Number(page) || 0, (n) => `sup:ps:${p.id}:${n}:n`);
    return nav ? interaction.update(asEdit(view)) : interaction.reply(view);
  }
  if (id.startsWith('sup:payok:')) {
    if (!guild.canPay(interaction.user)) return interaction.reply(note(t('common.payers_only')));
    const pid = Number(id.split(':')[2]);
    if (approvingPayouts.has(pid)) return interaction.reply(note('Already quoting this payout. Hold on a moment.'));
    const req = suppliers.payout(pid);
    if (!req || !['requested', 'approved'].includes(req.status) || req.tx) return interaction.reply(note('Already handled.'));
    if (funds.blocked(req.supplier_id)) {
      return interaction.reply(note(funds.paused() ? `Payouts are paused. Run \`${funds.resumeWith()}\` first, or Reject to put the money back in their balance.` : `<@${req.supplier_id}>'s money is frozen. Run \`/funds unfreeze\` first, or Reject to put it back in their balance.`));
    }
    const stop = payoutStopText(req);
    if (stop) return interaction.reply(note(stop));
    const coin = coinById(req.coin);
    if (!coin) return interaction.reply(note(t('common.error')));
    approvingPayouts.add(pid);
    try {
      await interaction.deferUpdate();
      if (req.status === 'approved' && req.coin_units) {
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
      const late = payoutStopText(req); // a report can come in while the price is being fetched
      if (late) return interaction.followUp(note(late));
      if (!suppliers.approvePayout(pid, q.units, uid)) return interaction.followUp(note('Already handled.'));
      suppliers.setPayoutMsg(pid, `${interaction.channelId}:${interaction.message.id}`);
      payoutSeen.delete(pid);
      const p = suppliers.payout(pid);
      if (req.status === 'requested') {
        await notifySupplier(interaction.client, p.supplier_id, t('supply.payout_approved_note', { id: pid, amount: usd(p.amount_cents), coinAmount: `${q.amount} ${coin.label}`, coin: coin.label }));
      }
      let warn = '';
      try { await payouts.check(p, coin); } catch (e) { warn = t('supply.payout_check_warn', { coin: coin.label, error: e.message }); }
      return interaction.editReply({ ...asEdit(payoutCard(p, { warn }).payload()), attachments: [] });
    } finally {
      approvingPayouts.delete(pid);
    }
  }
  if (id.startsWith('sup:refund:')) {
    if (!guild.canPay(interaction.user)) return interaction.reply(note(t('common.payers_only')));
    const pid = Number(id.split(':')[2]);
    const req = suppliers.payout(pid);
    if (!req || req.status !== 'rejected' || req.refunded) return interaction.reply(note('Already handled.'));
    await interaction.deferUpdate();
    const coin = coinById(req.coin);
    if (req.coin_units && coin) {
      let sent = null;
      try { sent = await payouts.check(req, coin); } catch (e) {
        if (!badAddress(e)) return interaction.followUp(note(`Couldn't check ${coin.label} (${e.message}), so the balance wasn't refunded yet. Try again in a minute, or press **Mark paid** if you already sent it.`));
      }
      if (sent && sent.state !== 'waiting') {
        return interaction.followUp(note(`A payment for payout #${pid} showed up on-chain (${payouts.txLink(coin, sent.tx)}). Press **Mark paid** on this card to record it instead of refunding their balance.`));
      }
    }
    const p = suppliers.refundRejectedPayout(pid);
    if (!p) return interaction.followUp(note('Already handled.'));
    await notifySupplier(interaction.client, p.supplier_id, t('supply.payout_rejected_dm', { id: pid, amount: usd(p.amount_cents) }));
    refreshPanel(interaction.client, p.supplier_id);
    return interaction.editReply({ ...asEdit(new Card().text(`Refunded ${usd(p.amount_cents)} back to <@${p.supplier_id}>'s balance for rejected payout #${pid} by <@${uid}>`).payload()), attachments: [] });
  }
  if (id.startsWith('sup:paid:') || id.startsWith('sup:reject:')) {
    if (!guild.canPay(interaction.user)) return interaction.reply(note(t('common.payers_only')));
    const pid = Number(id.split(':')[2]);
    const paid = id.startsWith('sup:paid:');
    const req = suppliers.payout(pid);
    if (paid && req && funds.blocked(req.supplier_id)) {
      return interaction.reply(note(funds.paused() ? `Payouts are paused. Run \`${funds.resumeWith()}\` first, or Reject to put the money back in their balance.` : `<@${req.supplier_id}>'s money is frozen. Run \`/funds unfreeze\` first, or Reject to put it back in their balance.`));
    }
    // An approved payout may already be sent, so Mark paid still works on it. One that was never approved has to wait.
    const stop = paid && req?.status === 'requested' ? payoutStopText(req) : '';
    if (stop) return interaction.reply(note(stop));
    if (!paid && req?.tx) {
      const coin = coinById(req.coin);
      return interaction.reply(note(t('supply.payout_reject_sent', { link: coin ? payouts.txLink(coin, req.tx) : req.tx })));
    }
    let txid = req?.tx || null;
    const manualReconcile = paid && req?.status === 'rejected' && !req.refunded;
    if ((req?.status === 'approved' || manualReconcile) && req.coin_units) {
      await interaction.deferUpdate();
      const coin = coinById(req.coin);
      let sent = null;
      try { sent = coin ? await payouts.check(req, coin) : null; } catch (e) {
        if (!paid && !badAddress(e)) return interaction.followUp(note(t('supply.payout_chain_down', { coin: coin?.label || req.coin, error: e.message })));
      }
      if (!paid && sent && sent.state !== 'waiting') return interaction.followUp(note(t('supply.payout_reject_sent', { link: payouts.txLink(coin, sent.tx) })));
      if (paid && sent && sent.state !== 'waiting') txid = sent.tx;
    }
    const answer = (p) => (interaction.deferred ? interaction.editReply(p) : interaction.update(p));
    const autoRefund = req?.status === 'requested' || funds.payoutRefundMode() === 'auto';
    const p = manualReconcile ? suppliers.markRejectedPaid(pid, txid) : suppliers.resolvePayout(pid, paid, txid, { refund: autoRefund });
    if (!p) return interaction.deferred ? interaction.followUp(note('Already handled.')) : interaction.reply(note('Already handled.'));
    if (paid || p.refunded) {
      const coin = coinById(p.coin);
      const dm = paid && txid && coin && p.coin_units
        ? t('supply.payout_paid_dm_tx', { id: pid, amount: usd(p.amount_cents), coinAmount: `${payouts.amountOf(p, coin)} ${coin.label}`, link: payouts.txLink(coin, txid) })
        : t(paid ? 'supply.payout_paid_dm' : 'supply.payout_rejected_dm', { id: pid, amount: usd(p.amount_cents) });
      await notifySupplier(interaction.client, p.supplier_id, dm);
      if (!paid) refreshPanel(interaction.client, p.supplier_id);
      return answer({ ...asEdit(new Card().text(`${paid ? 'Paid' : 'Rejected'} payout #${pid}, ${usd(p.amount_cents)} to <@${p.supplier_id}> by <@${uid}>`).payload()), attachments: [] });
    }
    const manualCard = new Card()
      .text(`Rejected payout #${pid}, ${usd(p.amount_cents)} to <@${p.supplier_id}> by <@${uid}>.\nBalance was **not** refunded yet (manual refund mode). Confirm neither payout owner sent the coins, then press **Credit balance back**, or press **Mark paid** if the coins were sent.`)
      .row(button(`sup:refund:${pid}`, 'Credit balance back', ButtonStyle.Secondary), button(`sup:paid:${pid}`, t('supply.payout_paid_button'), ButtonStyle.Success));
    return answer({ ...asEdit(manualCard.payload()), attachments: [] });
  }
}

async function removeSupplier(client, g, uid, byId) {
  const s = suppliers.get(uid);
  if (!s || !['pending', 'approved'].includes(s.status)) return null;
  const was = s.status;
  suppliers.setStatus(uid, 'removed');
  trust.setTrusted(uid, false);
  const pulled = trust.pullCodes(uid);
  setting.set(agreedKey(uid), null);
  setting.set(`supterms.${uid}`, null);
  const by = byId ? ` by <@${byId}>` : '';
  if (was === 'pending') await closeApplicationCard(client, uid, `Removed${by} ${stamp()}`).catch(() => {});
  const chId = setting.get(deskKey(uid));
  const ch = chId && (await client.channels.fetch(chId).catch(() => null));
  if (ch?.permissionOverwrites) await ch.permissionOverwrites.delete(uid).catch(() => {});
  if (chId) require('./maintenance').forgetMember(chId, uid);
  const role = guild.get('supplierRole');
  if (role && g) await g.members.fetch(uid).then((m) => m.roles.remove(role)).catch(() => {});
  await guild.log(client, new Card().text(`<@${uid}> removed as a supplier (was ${was})${by}. ${pulled} codes pulled, balance ${usd(s.balance_cents)}.`).payload(), 'suppliers').catch(() => {});
  await notifySupplier(client, uid, t('supply.removed_dm', { balance: s.balance_cents ? t('supply.removed_dm_balance', { amount: usd(s.balance_cents) }) : '' }));
  if (pulled) require('./shop').refreshShop(client);
  return { was, pulled, balance: s.balance_cents, channel: ch?.id || null };
}

module.exports = { listStock, repriceStock, pullStock, parsePrice, splitCodes, maskCode, statusWhy: STATUS_WHY, refreshRulesCards, refreshChangedPanels, bumpPanels, supplierPanel, command, handle, refreshPanel, pingUndercut, supplierPricePair, agreedAt, removeSupplier, payout, warnOpenPayouts, refreshOpenPayouts, watchPayouts, payoutCard, whoCommand, _test: { cashoutCard, salesPage, breakdownLine, panelCard, applicationCard, rulesCard, salesText, marketText, payoutCard, planPull, pullModal, whoCard } };
