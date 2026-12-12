// Supplier program: apply, list codes, set prices, balances and payouts.
const { ModalBuilder, TextInputBuilder, TextInputStyle, LabelBuilder, StringSelectMenuBuilder, MessageFlags } = require('discord.js');
const config = require('../../config.json');
const { Card, button, note, usd, ButtonStyle, t, asEdit, coinById } = require('../ui');
const { products, codes, suppliers, setting, funds } = require('../db');
const guild = require('../guild');
const { refreshShop } = require('./shop');
const vet = require('./trust');
const codecheck = require('../codecheck');

const SHOP = config.shop;
const TR = config.trust || {};
const vars = () => ({ min: usd(SHOP.minPayoutUsd * 100), cut: SHOP.houseCutPercent, hold: SHOP.supplierHoldHours, newhold: TR.newSupplierHoldHours, trusted: TR.trustedAfterSales, maxlive: TR.newSupplierMaxListed, strikes: TR.strikesToBan });

function supplierPanel() {
  return new Card().banner('supplier').text(t('supplier.title')).text(t('supplier.body')).divider()
    .text(t('supplier.howitworks', vars())).divider().text(t('supplier.fees', vars()))
    .row(button('sup:apply', t('supplier.apply_button'), ButtonStyle.Success, '📦')).text(t('brand.footer'));
}

const input = (id, label, style = TextInputStyle.Short, required = true, max = 400) =>
  new LabelBuilder().setLabel(label.slice(0, 45)).setTextInputComponent(new TextInputBuilder().setCustomId(id).setStyle(style).setRequired(required).setMaxLength(max));

/** Supplier terms the applicant has to accept before the application form opens. */
function termsCard() {
  return new Card().text(t('supplier.terms', vars()))
    .row(button('sup:terms', t('supplier.terms_accept'), ButtonStyle.Success, '✅'));
}

function applyModal() {
  return new ModalBuilder().setCustomId('sup:applymodal').setTitle(t('supplier.apply_modal_title').slice(0, 45)).addLabelComponents(
    input('q1', t('supplier.apply_q1')),
    input('q2', t('supplier.apply_q2')),
    input('q3', t('supplier.apply_q3'), TextInputStyle.Paragraph, false, 1000),
  );
}

function addModal(house) {
  const prods = products.all();
  const select = new StringSelectMenuBuilder().setCustomId('product').setRequired(true)
    .addOptions(prods.slice(0, 25).map((p) => ({ label: p.name, value: String(p.id), emoji: require('../capes').selectEmoji(p) })));
  return new ModalBuilder().setCustomId(`sup:addmodal:${house ? 'house' : 'me'}`).setTitle(t('supply.add_modal_title').slice(0, 45)).addLabelComponents(
    new LabelBuilder().setLabel(t('supply.add_product_label').slice(0, 45)).setStringSelectMenuComponent(select),
    input('price', t('supply.add_price_label'), TextInputStyle.Short, true, 10),
    input('codes', t('supply.add_codes_label'), TextInputStyle.Paragraph, true, 4000),
  );
}

const isApproved = (id) => suppliers.get(id)?.status === 'approved';

function parsePrice(raw) {
  const n = Number(String(raw).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n < SHOP.minPriceUsd || n > SHOP.maxPriceUsd) return null;
  return Math.round(n * 100);
}

// ---------- slash command: /supply ----------
async function command(interaction) {
  const sub = interaction.options.getSubcommand();
  const uid = interaction.user.id;
  const staff = guild.isStaff(interaction.member);

  if (sub === 'add') {
    const house = interaction.options.getBoolean('house') || false;
    if (house && !staff) return interaction.reply(note(t('common.no_permission')));
    if (!house && !isApproved(uid)) return interaction.reply(note(t('supplier.not_supplier')));
    return interaction.showModal(addModal(house));
  }
  if (!isApproved(uid)) return interaction.reply(note(t('supplier.not_supplier')));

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
      return interaction.reply(note(t('supply.removed', { count: n, product: p.label })));
    }
    const cents = parsePrice(interaction.options.getNumber('price'));
    if (!cents) return interaction.reply(note(t('supply.bad_price', { min: usd(SHOP.minPriceUsd * 100), max: usd(SHOP.maxPriceUsd * 100) })));
    const n = codes.reprice(uid, pid, cents);
    refreshShop(interaction.client);
    return interaction.reply(note(t('supply.price_updated', { count: n, product: p.label, price: usd(cents) })));
  }
  if (sub === 'payout') {
    const coin = coinById(interaction.options.getString('coin'));
    const address = interaction.options.getString('address').trim();
    if (funds.blocked(uid)) return interaction.reply(note(t('supply.payout_paused')));
    const s = suppliers.get(uid);
    const min = SHOP.minPayoutUsd * 100;
    if (s.balance_cents < min) return interaction.reply(note(t('supply.payout_low', { min: usd(min), available: usd(s.balance_cents) })));
    const amount = s.balance_cents;
    const pid = suppliers.requestPayout(uid, amount, coin.id, address);
    if (!pid) return interaction.reply(note(t('common.error')));
    await guild.log(interaction.client, new Card().text(t('supply.payout_staff', { id: pid, mention: `<@${uid}>`, amount: usd(amount), coin: coin.label, address }))
      .row(button(`sup:paid:${pid}`, t('supply.payout_paid_button'), ButtonStyle.Success), button(`sup:reject:${pid}`, t('supply.payout_reject_button'), ButtonStyle.Danger)).payload());
    return interaction.reply(note(t('supply.payout_sent', { amount: usd(amount), coin: coin.label })));
  }
}

// ---------- components and modals ----------
const STATUS_WHY = {
  available: 'already on sale', reserved: 'in an open order', review: 'waiting for staff review',
  sold: 'already sold', bad: 'flagged as bad', removed: 'pulled by another supplier',
};
/** "These codes are already in the shop" lines, or '' when there are none. */
function alreadyText(list) {
  if (!list.length) return '';
  const lines = list.map(({ code, row }) => `- \`…${code.slice(-5)}\` ${STATUS_WHY[row.status] || row.status}${row.status === 'available' || row.status === 'review' ? ` as ${products.get(row.product_id)?.label || 'another cape'}` : ''}`);
  return t('supply.already', { count: list.length, list: lines.join('\n') });
}

async function handle(interaction) {
  const id = interaction.customId;
  const uid = interaction.user.id;

  if (id === 'sup:apply') {
    const s = suppliers.get(uid);
    if (s && (s.status === 'approved' || s.status === 'pending')) return interaction.reply(note(t('supplier.apply_already')));
    return interaction.reply(termsCard().payload({ ephemeral: true }));
  }
  if (id === 'sup:terms') {
    const s = suppliers.get(uid);
    if (s && (s.status === 'approved' || s.status === 'pending')) return interaction.reply(note(t('supplier.apply_already')));
    setting.set(`supterms.${uid}`, Date.now());
    return interaction.showModal(applyModal());
  }
  if (id === 'sup:applymodal') {
    const accepted = Number(setting.get(`supterms.${uid}`)) || 0;
    if (!accepted) return interaction.reply(termsCard().payload({ ephemeral: true }));
    suppliers.setStatus(uid, 'pending');
    const f = (k) => interaction.fields.getTextInputValue(k) || '-';
    await guild.log(interaction.client, new Card().text(t('supplier.app_staff', { terms: t('supplier.terms_line', { time: `<t:${Math.floor(accepted / 1000)}:R>` }), mention: `<@${uid}>`, username: interaction.user.username, q1: f('q1'), q2: f('q2'), q3: f('q3') }))
      .row(button(`sup:approve:${uid}`, t('supplier.approve_button'), ButtonStyle.Success), button(`sup:deny:${uid}`, t('supplier.deny_button'), ButtonStyle.Danger)).payload());
    return interaction.reply(note(t('supplier.apply_sent')));
  }
  if (id.startsWith('sup:approve:') || id.startsWith('sup:deny:')) {
    if (!guild.isStaff(interaction.member)) return interaction.reply(note(t('common.no_permission')));
    const target = id.split(':')[2];
    const ok = id.startsWith('sup:approve:');
    suppliers.setStatus(target, ok ? 'approved' : 'denied');
    const role = guild.get('supplierRole');
    if (ok && role) await interaction.guild.members.fetch(target).then((m) => m.roles.add(role)).catch(() => {});
    const u = await interaction.client.users.fetch(target).catch(() => null);
    if (u) await u.send(asEdit(note(t(ok ? 'supplier.approved_dm' : 'supplier.denied_dm', vars())))).catch(() => {});
    return interaction.update(asEdit(new Card().text(`${ok ? '✅ Approved' : '❌ Denied'} <@${target}> · by <@${uid}>`).payload()));
  }
  if (id.startsWith('sup:addmodal:')) {
    const house = id.endsWith(':house');
    if (house && !guild.isStaff(interaction.member)) return interaction.reply(note(t('common.no_permission')));
    if (!house && !isApproved(uid)) return interaction.reply(note(t('supplier.not_supplier')));
    const pid = Number(interaction.fields.getStringSelectValues('product')[0]);
    const cents = parsePrice(interaction.fields.getTextInputValue('price'));
    if (!cents) return interaction.reply(note(t('supply.bad_price', { min: usd(SHOP.minPriceUsd * 100), max: usd(SHOP.maxPriceUsd * 100) })));
    const pasted = [...new Set(interaction.fields.getTextInputValue('codes').split(/\r?\n/).map((s) => s.trim()).filter(Boolean))];
    const owner = house ? 'house' : uid;
    // Codes already in the system are sorted out first, so the reply can say why they weren't added.
    // A code its own supplier pulled earlier can be listed again.
    const already = [];
    const raw = [];
    for (const c of pasted) {
      const row = codes.find(c);
      if (row && row.status === 'removed' && row.supplier_id === owner) { codes.forget(row.id); raw.push(c); }
      else if (row) already.push({ code: c, row });
      else raw.push(c);
    }
    if (!raw.length) return interaction.reply(note(alreadyText(already) || t('supply.none_added')));
    const g = vet.gate(owner, pid, cents, raw.length);
    if (g.error) return interaction.reply(note(g.error));
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    // Check each code before it goes anywhere: used codes and codes for a different cape are refused.
    const chk = await codecheck.checkListing(pid, raw);
    const list = chk.good;
    const p = products.get(pid);
    if (chk.bad.length) {
      const wrong = chk.bad.filter((b) => b.wrongItem);
      await guild.log(interaction.client, new Card().text(`${wrong.length ? '🎭' : '🚫'} <@${uid}> tried to list ${chk.bad.length} ${p?.label} code(s) that failed the check:\n${chk.bad.map((b) => `- ${b.why}`).join('\n')}${wrong.length ? '\n**Listed as the wrong cape.** Consider `/vet strike`.' : ''}`).payload());
    }
    const { added, skipped } = list.length ? codes.add(pid, owner, cents, list, g.status, g.reviewId || null) : { added: 0, skipped: 0 };
    await vet.afterAdd(interaction.client, g, added);
    // Codes the checker couldn't check are never put on sale. They wait in their own staff review.
    const held = chk.unknown.length ? await vet.holdUnchecked(interaction.client, owner, pid, cents, chk.unknown, chk.unknownWhy) : 0;
    refreshShop(interaction.client);
    const skippedTxt = skipped ? t('supply.skipped', { count: skipped }) : '';
    const failedTxt = chk.bad.length ? `\n${t('supply.check_failed', { count: chk.bad.length, list: chk.bad.map((b) => `- ${b.why}`).join('\n') })}` : '';
    const heldTxt = held ? `\n${t('supply.check_held', { count: held })}` : '';
    const alreadyTxt = already.length ? `\n${alreadyText(already)}` : '';
    return interaction.editReply(asEdit(note(t(g.status === 'review' && added ? 'supply.added_review' : 'supply.added', { added, price: usd(cents), skipped: skippedTxt }) + failedTxt + heldTxt + alreadyTxt)));
  }
  if (id.startsWith('sup:paid:') || id.startsWith('sup:reject:')) {
    if (!guild.isStaff(interaction.member)) return interaction.reply(note(t('common.no_permission')));
    const pid = Number(id.split(':')[2]);
    const paid = id.startsWith('sup:paid:');
    const req = suppliers.payout(pid);
    if (paid && req && funds.blocked(req.supplier_id)) {
      return interaction.reply(note(funds.paused() ? '⏸️ Payouts are paused. Run `/funds resume` first, or Reject to put the money back in their balance.' : `🧊 <@${req.supplier_id}>'s money is frozen. Run \`/funds unfreeze\` first, or Reject to put it back in their balance.`));
    }
    const p = suppliers.resolvePayout(pid, paid);
    if (!p) return interaction.reply(note('Already handled.'));
    const u = await interaction.client.users.fetch(p.supplier_id).catch(() => null);
    if (u) await u.send(asEdit(note(t(paid ? 'supply.payout_paid_dm' : 'supply.payout_rejected_dm', { id: pid, amount: usd(p.amount_cents) })))).catch(() => {});
    return interaction.update(asEdit(new Card().text(`${paid ? '✅ Paid' : '❌ Rejected'} payout #${pid} · ${usd(p.amount_cents)} to <@${p.supplier_id}> · by <@${uid}>`).payload()));
  }
}

module.exports = { supplierPanel, command, handle };
