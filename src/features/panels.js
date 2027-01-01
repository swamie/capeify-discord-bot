// Info panels, middleman, trading and giveaways.
const { ModalBuilder, TextInputBuilder, TextInputStyle, LabelBuilder, StringSelectMenuBuilder, UserSelectMenuBuilder, TextDisplayBuilder, PermissionFlagsBits } = require('discord.js');
const config = require('../../config.json');
const { Card, button, note, usd, parseUsd, ButtonStyle, t, asEdit, coinById } = require('../ui');
const transcripts = require('./transcripts');
const payments = require('../payments');
const { cards } = payments;
const { tickets, giveaways, setting, products } = require('../db');
const tag = require('./tag');
const guard = require('./giveawayguard');
const guild = require('../guild');

// ---------- simple text panels ----------
// The banner already shows the panel's name, so these cards have no title of their own.
const simple = (name, ...keys) => () => {
  const c = new Card().banner(name);
  keys.forEach((k, i) => {
    if (i > 0) c.divider();
    c.text(t(`${name}.${k}`));
  });
  return c;
};
const rulesPanel = simple('rules', 'body');
// The ToS is longer than one Discord message (4000 characters), so it posts as one card plus follow-ups.
function tosVars() {
  const s = config.shop;
  const tr = config.trust || {};
  return {
    paying: t('tos.paying'),
    cardhold: payments.cardsOn() ? ` ${t('tos.card_hold', { days: cards.settings().supplierHoldDays })}` : '',
    minprice: usd(Math.round(s.minPriceUsd * 100)),
    maxprice: `$${Number(s.maxPriceUsd).toLocaleString('en-US')}`,
    cut: s.houseCutPercent,
    hold: s.supplierHoldHours,
    newhold: Math.max(tr.newSupplierHoldHours || 0, s.supplierHoldHours),
    feepct: s.buyerFeePercent,
    feemin: `$${Number(s.buyerFeeMinUsd).toFixed(2)}`,
    minpayout: usd(Math.round(s.minPayoutUsd * 100)),
    reportHours: tr.reportWindowHours || 24,
  };
}
function tosPanel() {
  const v = tosVars();
  const card = new Card().banner('tos').text(t('tos.title')).text(t('tos.body', v));
  // follow-ups keep the same edge colour as the first message
  card.followUps = [new Card().tint('tos').text(t('tos.body2', v)), new Card().tint('tos').text(t('tos.body3', v)).text(t('brand.footer'))];
  return card;
}
const newsPanel = simple('news', 'body');
const tagperksPanel = () => new Card().banner('tagperks').text(t('tagperks.body', { bonus: tag.bonusEntries() })).text(t('brand.footer'));
const giveawaysPanel = simple('giveaways', 'body');
const guidePanel = simple('guide', 'body', 'buying', 'glossary');
const vouchesPanel = simple('vouches', 'body');
const faqPanel = () => new Card().banner('faq').text(t('faq.body', { cardanswer: t('faq.card_answer') }));

// ---------- welcome (links to other panels' channels) ----------
const chan = (name) => {
  const id = setting.get(`panelch.${name}`);
  return id ? `<#${id}>` : `#${name}`;
};
function welcomePanel() {
  const links = Object.fromEntries(['shop', 'guide', 'payments', 'vouches', 'support', 'rules', 'faq', 'general'].map((n) => [n, chan(n)]));
  return new Card().banner('welcome').text(t('welcome.title')).text(t('welcome.body')).divider()
    .text(t('welcome.channels', links)).text(t('brand.footer'));
}

// ---------- ping roles ----------
/** [{ id, label, emoji }] from content.md roles.buttons ("role ID | label | emoji" per line). */
function pingRoles() {
  return t('roles.buttons').split('\n').map((l) => l.split('|').map((x) => x.trim())).filter(([id]) => /^\d{15,}$/.test(id || ''))
    .map(([id, label, emoji]) => ({ id, label: label || 'Role', emoji: emoji || undefined }));
}

// One ping role per cape, kept in setting caperole.<product id>. Made when the bot starts and when a cape is added,
// so a cape is never without one. The price-changes post mentions it when that cape's lowest price changes.
const capeRole = (pid) => setting.get(`caperole.${pid}`);

const creatingCapeRole = new Map();
async function ensureCapeRole(g, p) {
  const id = capeRole(p.id);
  if (id && (g.roles.cache.get(id) || (await g.roles.fetch(id).catch(() => null)))) return id;
  if (creatingCapeRole.has(p.id)) return creatingCapeRole.get(p.id);
  const job = (async () => {
    const again = capeRole(p.id);
    if (again && (g.roles.cache.get(again) || (await g.roles.fetch(again).catch(() => null)))) return again;
    const role = await g.roles.create({ name: t('roles.cape_role_name', { cape: p.name }).slice(0, 100), mentionable: false, reason: 'Cape price pings' });
    setting.set(`caperole.${p.id}`, role.id);
    return role.id;
  })();
  creatingCapeRole.set(p.id, job);
  try { return await job; } finally { creatingCapeRole.delete(p.id); }
}

/** Makes the ping role of every cape that has none (or whose role was deleted). Returns the names it made roles for. */
async function ensureCapeRoles(client) {
  const gid = process.env.GUILD_ID || client.guilds.cache.first()?.id;
  const g = gid && (await client.guilds.fetch(gid).catch(() => null));
  if (!g) return [];
  await g.roles.fetch().catch(() => null);
  const made = [];
  for (const p of products.all()) {
    const had = capeRole(p.id);
    try {
      if ((await ensureCapeRole(g, p)) !== had) made.push(p.name);
    } catch (e) {
      console.warn(`Cape ping role: couldn't make one for ${p.name}: ${e.message}`);
    }
  }
  if (made.length) console.log(`Cape ping roles: made ${made.length} (${made.join(', ')})`);
  return made;
}

function rolesPanel() {
  const c = new Card().banner('roles').text(t('roles.body')).divider().text(t('roles.list'));
  const btns = pingRoles().map((r) => button(`rr:${r.id}`, r.label, ButtonStyle.Secondary, r.emoji));
  for (let i = 0; i < btns.length; i += 5) c.row(...btns.slice(i, i + 5));
  const capes = products.all().slice(0, 20);
  if (capes.length) {
    c.divider().text(t('roles.capes', { prices: chan('prices') }));
    const cb = capes.map((p) => button(`rc:${p.id}`, p.name.slice(0, 80), ButtonStyle.Secondary, require('../capes').selectEmoji(p)));
    for (let i = 0; i < cb.length; i += 5) c.row(...cb.slice(i, i + 5));
  }
  return c;
}

// ---------- payments ----------
function paymentsPanel() {
  const coins = payments.methods().map((c) => `**${c.label}** (${c.name})`).join('\n');
  return new Card().banner('payments').text(t('payments.title')).text(t('payments.body')).divider()
    .text(t('payments.coins', { coins })).gap().text(t('payments.how')).divider().text(t('payments.notes'));
}

// ---------- support ----------
function supportPanel() {
  return new Card().banner('support').text(t('support.body')).divider()
    .text(t('support.topics')).row(button('support:open', t('support.button'), ButtonStyle.Primary)).text(t('brand.footer'));
}
function supportModal(service) {
  const lbl = (s) => s.slice(0, 45);
  if (service) {
    return new ModalBuilder().setCustomId(`support:modal:${service}`).setTitle(lbl(t('support.modal_title'))).addLabelComponents(
      new LabelBuilder().setLabel(lbl(t('support.modal_q1'))).setDescription(t('capeservice.form_note').slice(0, 100))
        .setTextInputComponent(new TextInputBuilder().setCustomId('q1').setStyle(TextInputStyle.Paragraph).setMaxLength(1000)),
    );
  }
  return new ModalBuilder().setCustomId('support:modal').setTitle(lbl(t('support.modal_title'))).addLabelComponents(
    new LabelBuilder().setLabel(lbl(t('support.modal_q1'))).setTextInputComponent(new TextInputBuilder().setCustomId('q1').setStyle(TextInputStyle.Paragraph).setMaxLength(1000)),
    new LabelBuilder().setLabel(lbl(t('support.modal_q2'))).setTextInputComponent(new TextInputBuilder().setCustomId('q2').setStyle(TextInputStyle.Short).setMaxLength(20).setRequired(false)),
  );
}

// ---------- cape services (done on the buyer's account, no codes) ----------
const SERVICES = ['golemhero', 'showdown'];
const servicePanel = (name, ...keys) => () => {
  const c = new Card().banner(name).text(t(`${name}.title`));
  for (const k of keys) c.divider().text(t(`${name}.${k}`));
  return c.divider().text(t('capeservice.risk')).row(button(`support:open:${name}`, t('capeservice.button'), ButtonStyle.Primary));
};
const golemheroPanel = servicePanel('golemhero', 'body', 'how');
const showdownPanel = servicePanel('showdown', 'body', 'avalanche', 'how');

/** Saves where a service panel was posted, so /reload can update it. */
const rememberService = (key, chId, msgId) => { if (SERVICES.includes(key)) setting.set(`panel.${key}`, `${chId}:${msgId}`); };
/** Puts the current content.md text on the posted service panels. */
async function refreshServices(client) {
  for (const [key, panel] of [['golemhero', golemheroPanel], ['showdown', showdownPanel]]) {
    const [chId, msgId] = (setting.get(`panel.${key}`) || '').split(':');
    if (!msgId) continue;
    const ch = await client.channels.fetch(chId).catch(() => null);
    const msg = ch && (await ch.messages.fetch(msgId).catch(() => null));
    if (msg) await msg.edit({ ...asEdit(panel().payload()), attachments: [] }).catch((e) => console.error(`${key} panel refresh`, e.message));
  }
}

// ---------- middleman ----------
function middlemanFee(cents) {
  for (const tier of config.middleman.tiers) {
    if (tier.upTo === undefined || cents <= tier.upTo * 100) {
      if (tier.flat !== undefined) return tier.flat * 100;
      return Math.max(Math.round((cents * tier.percent) / 100), Math.round((tier.minFlat || 0) * 100));
    }
  }
  return 0;
}

function middlemanPanel() {
  const menu = new StringSelectMenuBuilder().setCustomId('mm:coin').setPlaceholder(t('middleman.select_placeholder'))
    .addOptions(config.coins.map((c) => ({ label: `${c.label} (${c.name})`, value: c.id })));
  return new Card().banner('middleman').text(t('middleman.body'))
    .row(menu).divider().text(t('middleman.steps')).gap().text(t('middleman.fee')).divider()
    .text(t('middleman.problem'));
}

function middlemanModal(coin) {
  const lbl = (s) => s.slice(0, 45);
  return new ModalBuilder().setCustomId(`mm:modal:${coin}`).setTitle(lbl(t('middleman.modal_title'))).addLabelComponents(
    new LabelBuilder().setLabel(lbl(t('middleman.modal_other'))).setUserSelectMenuComponent(new UserSelectMenuBuilder().setCustomId('other').setRequired(true).setMaxValues(1)),
    new LabelBuilder().setLabel(lbl(t('middleman.modal_item'))).setTextInputComponent(new TextInputBuilder().setCustomId('item').setStyle(TextInputStyle.Short).setMaxLength(200)),
    new LabelBuilder().setLabel(lbl(t('middleman.modal_amount'))).setTextInputComponent(new TextInputBuilder().setCustomId('amount').setStyle(TextInputStyle.Short).setMaxLength(12)),
  );
}

function ticketButtons(id) {
  return [button(`tk:problem:${id}`, t('order.problem_button'), ButtonStyle.Danger), button(`tk:close:${id}`, t('order.close_button'), ButtonStyle.Secondary)];
}

// ---------- trading ----------
function tradingPanel() {
  return new Card().banner('trading').text(t('trading.body')).divider()
    .text(t('trading.rules', { middleman: chan('middleman') }));
}

// ---------- giveaways ----------
/** nobody: what to say when it ended without a winner. */
function giveawayCard(g, endedWinners, nobody = g.tag_only ? 'giveaway.no_tagged' : 'giveaway.no_entries') {
  const entries = giveaways.entries(g.id).length;
  const ends = `<t:${Math.floor(g.ends_at / 1000)}:R>`;
  const c = new Card().banner('strip-giveaway').text(t('giveaway.title', { prize: g.prize }));
  if (endedWinners) {
    const list = endedWinners.length ? endedWinners.map((u) => `<@${u}>`).join(', ') : t(nobody);
    c.text(t('giveaway.ended_body', { ends, winnerlist: list }));
  } else {
    c.text(t('giveaway.body', { ends, winners: g.winners, entries, host: `<@${g.host_id}>` }));
    if (g.tag_only) c.text(t('giveaway.tag_only_note'));
    else if (tag.bonusEntries()) c.text(t('giveaway.tag_note', { bonus: tag.bonusEntries() }));
    if (guard.on()) c.text(t('giveaway.guard_note', { days: guard.rules().minAccountDays, hours: guard.rules().minServerHours }));
    c.row(button(`gw:enter:${g.id}`, t('giveaway.enter_button'), ButtonStyle.Success));
  }
  return c;
}

function parseDuration(s) {
  const m = String(s).trim().match(/^(\d+)\s*(m|h|d)$/i);
  if (!m) return null;
  return Number(m[1]) * { m: 60000, h: 3600000, d: 86400000 }[m[2].toLowerCase()];
}

/** The Giveaway Pings role from the ping panel (roles.buttons in content.md). */
const giveawayPing = () => pingRoles().find((r) => /giveaway/i.test(r.label))?.id;

async function postGiveawayMessage(client, g, channel = null) {
  const ch = channel || (client && (await client.channels.fetch(g.channel_id).catch(() => null)));
  if (!ch) return null;
  const ping = giveawayPing();
  const card = giveawayCard(g).payload({ allowedMentions: { roles: ping ? [ping] : [] } });
  if (ping) card.components.unshift(new TextDisplayBuilder().setContent(`<@&${ping}>`));
  const msg = await ch.send(card);
  giveaways.setMessage(g.id, ch.id, msg.id);
  return msg;
}

async function startGiveaway(interaction) {
  if (!guild.isStaff(interaction.member)) return interaction.reply(note(t('common.no_permission')));
  const ms = parseDuration(interaction.options.getString('duration'));
  if (!ms) return interaction.reply(note('Use a duration like 30m, 12h or 3d.'));
  const winners = interaction.options.getInteger('winners') || 1;
  const tagOnly = interaction.options.getBoolean('tag_only') ?? false;
  const rawCredit = interaction.options.getString('credit_usd');
  let creditCents = 0;
  if (rawCredit) {
    const creditConfig = require('../credit/config');
    creditCents = creditConfig.parseStrictCents(rawCredit);
    if (!creditCents) return interaction.reply(note('Enter a valid positive USD amount for `credit_usd`.'));
  }
  const prize = interaction.options.getString('prize');
  const id = giveaways.add(prize, winners, interaction.user.id, Date.now() + ms, tagOnly);
  if (creditCents > 0) {
    const { db } = require('../db');
    const creditConfig = require('../credit/config');
    db.prepare(`UPDATE giveaways SET channel_id = ?, credit_cents = ?, credit_status = 'pending_approval' WHERE id = ?`).run(interaction.channel.id, creditCents, id);
    const total = creditCents * winners;
    const owners = [...creditConfig.ownerIds()];
    const card = new Card()
      .text(`### Credit giveaway approval #${id}`)
      .text([
        `**Host:** <@${interaction.user.id}>`,
        `**Channel:** <#${interaction.channel.id}>`,
        `**Prize:** ${prize} (**${usd(creditCents)}** credit × ${winners} winner(s) = **${usd(total)}** total)`,
        'Approving takes the total prize out of the award mint into the giveaway pool and posts the giveaway.',
      ].join('\n'))
      .row(
        button(`gw:cr_ok:${id}`, 'Approve & start', ButtonStyle.Success),
        button(`gw:cr_no:${id}`, 'Decline', ButtonStyle.Danger),
      );
    const payload = card.payload({ allowedMentions: { users: owners } });
    if (owners.length) payload.components.unshift(new TextDisplayBuilder().setContent(owners.map((o) => `<@${o}>`).join(' ')));
    await guild.log(interaction.client, payload, 'actions');
    return interaction.reply(note(`Credit giveaway #${id} (**${usd(total)}** total) sent to the two owners for approval.`));
  }
  const { db } = require('../db');
  db.prepare('UPDATE giveaways SET channel_id = ? WHERE id = ?').run(interaction.channel.id, id);
  await postGiveawayMessage(interaction.client, giveaways.get(id), interaction.channel);
  return interaction.reply(note('Giveaway started.'));
}

async function cancelGiveaway(interaction, id) {
  const { db } = require('../db');
  const creditConfig = require('../credit/config');
  const creditLedger = require('../credit/ledger');
  const g = giveaways.get(id);
  if (!g) return interaction.reply(note('No giveaway with that ID.'));
  if (g.credit_cents > 0 && !creditConfig.isOwner(interaction.user.id) && !guild.isStaff(interaction.member)) {
    return interaction.reply(note(t('common.no_permission')));
  }
  if (!guild.isStaff(interaction.member) && !creditConfig.isOwner(interaction.user.id)) {
    return interaction.reply(note(t('common.no_permission')));
  }
  if (g.ended) return interaction.reply(note(`Giveaway #${id} has already ended.`));
  giveaways.end(id);
  if (g.credit_cents > 0 && g.credit_status === 'funded') {
    creditLedger.cancelGiveawayPool({ txKey: `giveaway-cancel:${id}`, giveawayId: id, actorId: interaction.user.id, note: `Giveaway #${id} cancelled` });
    db.prepare(`UPDATE giveaways SET credit_status = 'cancelled' WHERE id = ?`).run(id);
  } else if (g.credit_cents > 0) {
    db.prepare(`UPDATE giveaways SET credit_status = 'cancelled' WHERE id = ?`).run(id);
  }
  const ch = g.channel_id && (await interaction.client.channels.fetch(g.channel_id).catch(() => null));
  const msg = ch && g.message_id && (await ch.messages.fetch(g.message_id).catch(() => null));
  if (msg) await msg.edit({ ...asEdit(new Card().banner('strip-giveaway').text(`### Giveaway cancelled: ${g.prize}`).payload()), attachments: [] }).catch(() => {});
  return interaction.reply(note(`Giveaway #${id} cancelled.${g.credit_cents > 0 ? ' Any remaining prize pool has been returned.' : ''}`));
}

const saveWinner = (id, slot, userId, txKey = null) => require('../db').db.prepare(`INSERT OR IGNORE INTO giveaway_winners (giveaway_id, slot, user_id, paid_tx_key, created_at) VALUES (?, ?, ?, ?, ?)`)
  .run(id, slot, userId, txKey, Date.now());

/** The entries that may win, with the tag wearers and the alt check, or null if that needs the member list and it can't be read. */
async function canWin(client, g, entries, guildId) {
  const needed = guard.on() || g.tag_only;
  const list = entries.length && guildId && (needed || tag.bonusEntries()) ? await tag.memberList(client, guildId) : null;
  if (!list) return needed && entries.length ? null : { pool: entries, tagged: null, check: null };
  const tagged = tag.wearersIn(list, guildId);
  const wearing = g.tag_only ? entries.filter((u) => tagged.has(u)) : entries; // first, so the check never keeps an account that can't win over one that can
  const check = guard.on() ? await guard.review(client, g, wearing, list, guildId) : null;
  return { pool: check ? check.ok : wearing, tagged, check, noTag: entries.length - wearing.length };
}

/** Staff: who would be taken out of a giveaway right now. */
async function checkGiveaway(interaction, id) {
  if (!guild.isStaff(interaction.member)) return interaction.reply(note(t('common.no_permission')));
  const g = giveaways.get(id);
  if (!g) return interaction.reply(note('No giveaway with that ID.'));
  if (!guard.on()) return interaction.reply(note('The alt check is turned off in config.json (giveaways.guard).'));
  const entries = giveaways.entries(id);
  const who = await canWin(interaction.client, g, entries, interaction.guildId);
  const text = !entries.length ? 'Nobody has entered yet.' : who ? guard.summary(who.check, entries.length, who.noTag) : "Couldn't read the member list. Try again in a minute.";
  return interaction.reply(note(`### Giveaway #${id}: ${g.prize}\n${text}`));
}

/** Staff: always let someone in, or keep them out of every giveaway. */
async function giveawayMember(interaction) {
  if (!guild.isStaff(interaction.member)) return interaction.reply(note(t('common.no_permission')));
  const user = interaction.options.getUser('user');
  const rule = interaction.options.getString('rule');
  guard.setRule(user.id, rule, interaction.user.id);
  const text = { allow: `<@${user.id}> can now enter and win every giveaway. The alt check skips them.`, block: `<@${user.id}> can't enter or win giveaways anymore.`, clear: `<@${user.id}> is checked like everyone else again.` }[rule];
  await guild.log(interaction.client, new Card().text(`<@${interaction.user.id}> changed a giveaway rule. ${text}`).payload(), 'actions');
  return interaction.reply(note(text));
}

async function rerollGiveaway(interaction, id) {
  const { db } = require('../db');
  const creditLedger = require('../credit/ledger');
  if (!guild.isStaff(interaction.member)) return interaction.reply(note(t('common.no_permission')));
  const g = giveaways.get(id);
  if (!g || !g.ended) return interaction.reply(note('That giveaway has not ended yet.'));
  const say = (text) => interaction.reply(note(text)); // slow commands already answered "thinking" (src/commands.js)
  if (g.credit_cents > 0 && g.credit_status !== 'funded') return say("This giveaway's credit was already paid out or returned, so it can't be rerolled.");
  if (ending) return say('The bot is drawing a giveaway right now. Try again in a minute.');
  const entries = giveaways.entries(id);
  const who = await canWin(interaction.client, g, entries, interaction.guildId);
  if (!who) return say("Couldn't read the member list to check the entries. Try again in a minute.");
  const prior = db.prepare('SELECT user_id, slot, paid_tx_key FROM giveaway_winners WHERE giveaway_id = ?').all(id);
  // A winner whose credit couldn't be paid stays in, for when that's sorted out.
  const alreadyWon = new Set(prior.filter((r) => !g.credit_cents || r.paid_tx_key).map((r) => r.user_id));
  const [winner] = tag.drawWinners(who.pool.filter((u) => !alreadyWon.has(u)), 1, () => 1);
  if (!winner) return say('No remaining entrants to reroll.');
  if (g.credit_cents > 0 && g.credit_status === 'funded') {
    const paidSlots = new Set(prior.filter((r) => r.paid_tx_key).map((r) => r.slot));
    const unpaidSlot = Array.from({ length: g.winners }, (_, i) => i + 1).find((slot) => !paidSlots.has(slot));
    if (!unpaidSlot) return say('All credit prize slots for this giveaway were already paid out.');
    const txKey = `giveaway-win:${id}:slot:${unpaidSlot}`;
    const paid = creditLedger.payGiveawayWinner({ txKey, giveawayId: id, userId: winner, amountCents: g.credit_cents, actorId: interaction.user.id });
    if (!paid.ok) return say(`Could not pay rerolled winner <@${winner}>: ${paid.error}`);
    db.prepare(`INSERT OR REPLACE INTO giveaway_winners (giveaway_id, slot, user_id, paid_tx_key, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(id, unpaidSlot, winner, txKey, Date.now());
  } else saveWinner(id, prior.length + 1, winner);
  const ch = g.channel_id && (await interaction.client.channels.fetch(g.channel_id).catch(() => null));
  if (ch) await ch.send({ ...asEdit(new Card().text(`Rerolled winner for **${g.prize}**: <@${winner}>!`).payload()), allowedMentions: { users: [winner] } }).catch(() => {});
  return say(`Rerolled giveaway #${id}: <@${winner}> won${g.credit_cents > 0 ? ` (**${usd(g.credit_cents)}** Capeify Credit credited)` : ''}.${who.check ? `\n${who.check.about(winner)}` : ''}${prior.length ? '' : "\nThis giveaway's first winners weren't saved, so check it isn't one of them."}`);
}

/** Takes entries out of tag-only giveaways when the member no longer wears the tag (or left). They can enter again with it on. */
async function checkTagEntries(client) {
  for (const g of giveaways.openTagOnly()) {
    if (g.credit_cents > 0 && g.credit_status !== 'funded') continue;
    const before = giveaways.entries(g.id); // read first: someone who enters during the check isn't judged on an older list
    if (!before.length) continue;
    const ch = await client.channels.fetch(g.channel_id).catch(() => null);
    const tagged = ch?.guildId ? await tag.wearers(client, ch.guildId) : null;
    if (!tagged || giveaways.get(g.id).ended) continue;
    const out = before.filter((u) => !tagged.has(u));
    if (!out.length) continue;
    for (const u of out) giveaways.drop(g.id, u);
    const msg = await ch.messages.fetch(g.message_id).catch(() => null);
    if (msg && !giveaways.get(g.id).ended) await msg.edit({ ...asEdit(giveawayCard(g).payload()), attachments: [] }).catch(() => {});
  }
}

let ending = false;
const waiting = new Set(); // tag-only giveaways staff were told about
/** Without the member list nobody can be checked, so a tag-only draw waits instead of guessing. */
async function drawWaits(client, g) {
  if (waiting.has(g.id)) return;
  waiting.add(g.id);
  await guild.log(client, new Card().text(`Giveaway **${g.prize}** is over, but the bot couldn't read the member list to check the entries. It keeps trying and draws as soon as it can.`).payload(), 'actions');
}
const WINNERS_PER_CARD = 8;
/** Tells staff who won and what the bot knows about them, before anyone hands over a code. */
async function reportDraw(client, g, winners, { check, noTag, unpaid }, entries) {
  const top = `### Giveaway #${g.id} drawn: ${g.prize}`;
  const next = unpaid.length ? `Couldn't pay the credit to ${unpaid.join(', ')}. The others are paid. Run \`/giveaway reroll\` to pay that prize to someone who entered.`
    : g.credit_cents > 0 ? 'Their credit is already paid.' : 'Check the winners before you give them their prize. To pick someone else, run `/giveaway reroll`.';
  for (let i = 0; i < winners.length; i += WINNERS_PER_CARD) {
    const lines = winners.slice(i, i + WINNERS_PER_CARD).map((u) => `- ${check.about(u)}`);
    await guild.log(client, new Card().text([...(i ? [] : [top, next]), ...lines].join('\n')).payload(), 'actions');
  }
  await guild.log(client, new Card().text([...(winners.length ? [] : [top]), guard.summary(check, entries, noTag)].join('\n')).payload(), 'actions');
}
async function endGiveaways(client) {
  if (ending) return;
  ending = true;
  try { await endDue(client); } finally { ending = false; }
}
async function endDue(client) {
  const { db } = require('../db');
  const creditLedger = require('../credit/ledger');
  for (const g of giveaways.due()) {
    if (g.credit_cents > 0 && g.credit_status !== 'funded') continue; // unapproved credit giveaways never draw
    const entries = giveaways.entries(g.id);
    let gone = false;
    const ch = await client.channels.fetch(g.channel_id).catch((e) => { gone = e.code === 10003; return null; });
    if (gone) {
      giveaways.end(g.id);
      if (g.credit_cents > 0 && g.credit_status === 'funded') {
        creditLedger.cancelGiveawayPool({ txKey: `giveaway-cancel:${g.id}`, giveawayId: g.id, actorId: 'bot', note: 'Giveaway channel deleted' });
        db.prepare(`UPDATE giveaways SET credit_status = 'cancelled' WHERE id = ?`).run(g.id);
      }
      waiting.delete(g.id);
      continue;
    }
    const bonus = g.tag_only ? 0 : tag.bonusEntries(); // everyone left in a tag-only draw wears it, so the odds are equal
    const who = await canWin(client, g, entries, ch?.guildId).catch((e) => { console.error(`giveaway #${g.id} check`, e); return null; });
    if (giveaways.get(g.id).ended) { waiting.delete(g.id); continue; } // cancelled while the entries were being checked
    if (!who) { await drawWaits(client, g); continue; }
    giveaways.end(g.id);
    waiting.delete(g.id);
    const unpaid = [];
    const winners = tag.drawWinners(who.pool, g.winners, (u) => 1 + (who.tagged?.has(u) ? bonus : 0));
    if (g.credit_cents > 0 && g.credit_status === 'funded') {
      for (let i = 0; i < winners.length; i++) {
        const wUid = winners[i];
        const slot = i + 1;
        const txKey = `giveaway-win:${g.id}:slot:${slot}`;
        const paid = creditLedger.payGiveawayWinner({ txKey, giveawayId: g.id, userId: wUid, amountCents: g.credit_cents, actorId: 'bot' });
        if (!paid.ok) unpaid.push(`<@${wUid}> (${paid.error})`);
        db.prepare(`INSERT OR IGNORE INTO giveaway_winners (giveaway_id, slot, user_id, paid_tx_key, created_at) VALUES (?, ?, ?, ?, ?)`)
          .run(g.id, slot, wUid, paid.ok ? txKey : null, Date.now());
        if (paid.ok) {
          const u = await client.users.fetch(wUid).catch(() => null);
          if (u) await u.send(new Card().text(`You won **${usd(g.credit_cents)}** Capeify Credit in the giveaway for **${g.prize}**!`).payload()).catch(() => {});
        }
      }
      // Slots nobody won go back. After a failed payment the money stays, so a reroll can still pay it.
      if (!unpaid.length) creditLedger.cancelGiveawayPool({ txKey: `giveaway-cancel:${g.id}`, giveawayId: g.id, actorId: 'bot', note: winners.length ? 'Unused prize slots' : 'No entries' });
      db.prepare(`UPDATE giveaways SET credit_status = ? WHERE id = ?`).run(unpaid.length ? 'funded' : 'completed', g.id);
    } else winners.forEach((u, i) => saveWinner(g.id, i + 1, u));
    const msg = ch && (await ch.messages.fetch(g.message_id).catch(() => null));
    if (msg) await msg.edit({ ...asEdit(giveawayCard(g, winners, who.check?.out.size && !who.pool.length ? 'giveaway.no_eligible' : undefined).payload()), attachments: [] }).catch(() => {});
    if (ch && winners.length) {
      await ch.send({ ...asEdit(new Card().text(t('giveaway.winner_post', { winnerlist: winners.map((u) => `<@${u}>`).join(', '), prize: g.prize })).payload()), allowedMentions: { users: winners } }).catch(() => {});
    }
    if (who.check) {
      guard.saveOut(g.id, who.check.out);
      await reportDraw(client, g, winners, { ...who, unpaid }, entries.length);
    }
  }
}

// ---------- router ----------
async function handle(interaction) {
  const id = interaction.customId;
  const uid = interaction.user.id;

  if (id === 'mm:coin') return interaction.showModal(middlemanModal(interaction.values[0]));
  if (id.startsWith('mm:modal:')) {
    if (!guild.ready()) return interaction.reply(note(t('common.not_setup')));
    const coin = coinById(id.split(':')[2]);
    const other = interaction.fields.getSelectedUsers('other')?.first();
    const cents = parseUsd(interaction.fields.getTextInputValue('amount'));
    if (!other || other.bot || other.id === uid || !cents) return interaction.reply(note(t('common.error')));
    await interaction.deferReply({ flags: 64 });
    const item = interaction.fields.getTextInputValue('item');
    const tid = tickets.add('middleman', uid, { other: other.id, coin: coin.id, cents, item });
    const ch = await guild.openTicket(interaction.guild, `deal-${tid}-${interaction.user.username}`, [uid, other.id]);
    tickets.setChannel(tid, ch.id);
    const role = guild.get('staffRole');
    await ch.send(new Card().banner('strip-deal').text(t('middleman.ticket_title', { id: tid }))
      .text(t('middleman.ticket_body', { mention: `<@${uid}>`, other: `<@${other.id}>`, item, amount: usd(cents), coin: coin.label, fee: usd(middlemanFee(cents)) }))
      .row(...ticketButtons(tid)).payload());
    await ch.send({ content: `<@${uid}> <@${other.id}>${role ? ` <@&${role}>` : ''}`, allowedMentions: { users: [uid, other.id], roles: role ? [role] : [] } });
    return interaction.editReply(asEdit(note(t('middleman.opened', { channel: `<#${ch.id}>` }))));
  }
  if (id === 'support:open') return interaction.showModal(supportModal());
  if (id.startsWith('support:open:')) return interaction.showModal(supportModal(id.split(':')[2]));
  if (id === 'support:modal' || id.startsWith('support:modal:')) {
    const service = SERVICES.find((s) => s === id.split(':')[2]);
    if (!guild.ready()) return interaction.reply(note(t('common.not_setup')));
    await interaction.deferReply({ flags: 64 });
    const q1 = interaction.fields.getTextInputValue('q1');
    const q2 = service ? t(`${service}.name`) : interaction.fields.getTextInputValue('q2') || '-';
    // What a service buyer types is never stored: it could be a login code or password.
    const tid = tickets.add('support', uid, service ? { service } : { q1, q2 });
    const ch = await guild.openTicket(interaction.guild, `support-${tid}-${interaction.user.username}`, [uid]);
    tickets.setChannel(tid, ch.id);
    const role = guild.get('staffRole');
    await ch.send(new Card().banner('strip-support').text(t('support.ticket_body', { mention: `<@${uid}>`, q1, q2 })).row(...ticketButtons(tid)).payload());
    if (role) await ch.send({ content: `<@&${role}>`, allowedMentions: { roles: [role] } });
    return interaction.editReply(asEdit(note(t('support.opened', { channel: `<#${ch.id}>` }))));
  }
  if (id.startsWith('tk:')) {
    const [, action] = id.split(':');
    if (action === 'problem') {
      const role = guild.get('staffRole');
      await interaction.reply(note(t('order.problem_sent')));
      return interaction.channel.send({ content: `${role ? `<@&${role}> ` : ''}<@${uid}> needs help here.`, allowedMentions: { roles: role ? [role] : [] } });
    }
    if (action === 'close') {
      if (!guild.isStaff(interaction.member)) return interaction.reply(note(t('common.no_permission')));
      const tk = tickets.byChannel(interaction.channel.id);
      await interaction.reply(note(t('order.closing')));
      const hideText = Boolean(tk && JSON.parse(tk.data || '{}').service);
      if (await transcripts.closeTicket(interaction, tk?.user_id || uid, 10000, { hideText }) && tk) tickets.close(tk.id);
      return;
    }
  }
  if (id.startsWith('rr:')) {
    const role = pingRoles().find((r) => r.id === id.slice(3));
    if (!role || !interaction.inGuild()) return interaction.reply(note(t('common.error')));
    try {
      const member = await interaction.guild.members.fetch(uid);
      const has = member.roles.cache.has(role.id);
      if (has) await member.roles.remove(role.id, 'Ping roles panel');
      else await member.roles.add(role.id, 'Ping roles panel');
      return interaction.reply(note(t(has ? 'roles.removed' : 'roles.added', { role: role.label })));
    } catch (e) {
      console.error('ping role', e.message);
      return interaction.reply(note(t('roles.error')));
    }
  }

  if (id.startsWith('rc:')) {
    const p = products.get(Number(id.slice(3)));
    if (!p || !interaction.inGuild()) return interaction.reply(note(t('common.error')));
    try {
      const roleId = await ensureCapeRole(interaction.guild, p);
      const member = await interaction.guild.members.fetch(uid);
      const has = member.roles.cache.has(roleId);
      if (has) await member.roles.remove(roleId, 'Cape price pings');
      else await member.roles.add(roleId, 'Cape price pings');
      return interaction.reply(note(t(has ? 'roles.cape_removed' : 'roles.cape_added', { cape: p.label })));
    } catch (e) {
      console.error('cape ping role', e.message);
      return interaction.reply(note(t('roles.error')));
    }
  }

  if (id.startsWith('gw:cr_ok:') || id.startsWith('gw:cr_no:')) {
    const creditConfig = require('../credit/config');
    const creditLedger = require('../credit/ledger');
    const { db } = require('../db');
    if (!creditConfig.isOwner(uid)) return interaction.reply(note('Only the two Capeify owners can approve or decline credit giveaways.'));
    const gid = Number(id.split(':')[2]);
    const approve = id.startsWith('gw:cr_ok:');
    const g = giveaways.get(gid);
    if (!g || g.credit_status !== 'pending_approval') return interaction.reply(note('That giveaway was already decided.'));
    if (!approve) {
      db.prepare(`UPDATE giveaways SET ended = 1, credit_status = 'declined', credit_approved_by = ?, credit_approved_at = ? WHERE id = ?`).run(uid, Date.now(), gid);
      return interaction.update(asEdit(new Card().text(`Credit giveaway #${gid} (**${g.prize}**) **declined** by <@${uid}>.`).payload()));
    }
    const total = g.credit_cents * g.winners;
    const funded = creditLedger.fundGiveaway({ txKey: `giveaway-fund:${gid}`, giveawayId: gid, ownerId: uid, totalCents: total, note: `Giveaway #${gid}: ${g.prize}` });
    if (!funded.ok) return interaction.reply(note(`Could not fund giveaway: ${funded.error}`));
    db.prepare(`UPDATE giveaways SET credit_status = 'funded', credit_approved_by = ?, credit_approved_at = ? WHERE id = ?`).run(uid, Date.now(), gid);
    await postGiveawayMessage(interaction.client, giveaways.get(gid));
    await guild.log(interaction.client, new Card().text(`<@${uid}> approved & funded credit giveaway #${gid} (**${usd(total)}** total).`).payload(), 'credit');
    return interaction.update(asEdit(new Card().text(`Credit giveaway #${gid} (**${g.prize}**, ${usd(total)} total) **approved & started** by <@${uid}>.`).payload()));
  }

  if (id.startsWith('gw:enter:')) {
    const g = giveaways.get(Number(id.split(':')[2]));
    if (!g || g.ended) return interaction.reply(note(t('common.error')));
    if (g.ends_at <= Date.now()) return interaction.reply(note(t('giveaway.closed')));
    // The tag itself is checked, not the tag role: the role is only updated every half hour. Leaving is always allowed.
    if (g.tag_only && !giveaways.entered(g.id, uid) && !tag.wearsUser(interaction.user, interaction.guildId)) return interaction.reply(note(t('giveaway.need_tag')));
    const refused = !giveaways.entered(g.id, uid) && guard.refusal(interaction, g);
    if (refused) return interaction.reply(note(refused));
    const joined = giveaways.toggle(g.id, uid);
    const bonus = tag.bonusEntries();
    const key = !joined ? 'giveaway.left' : g.tag_only ? 'giveaway.entered_tag_only' : bonus && tag.wearsUser(interaction.user, interaction.guildId) ? 'giveaway.entered_tag' : 'giveaway.entered';
    await interaction.reply(note(t(key, { bonus, entries: 1 + bonus })));
    if (giveaways.get(g.id).ended) return; // drawn meanwhile: don't put the running card back over the winners
    return interaction.message.edit({ ...asEdit(giveawayCard(g).payload()), attachments: [] }).catch(() => {});
  }
}

module.exports = { ensureCapeRoles,
  welcomePanel, rolesPanel, capeRole, paymentsPanel, supportPanel, faqPanel, rulesPanel, tosPanel, newsPanel, tagperksPanel, giveawaysPanel, guidePanel, vouchesPanel, middlemanPanel, tradingPanel, golemheroPanel, showdownPanel, rememberService, refreshServices,
  middlemanFee, startGiveaway, cancelGiveaway, rerollGiveaway, checkGiveaway, giveawayMember, endGiveaways, checkTagEntries, handle, giveawayCard, ticketButtons,
};
