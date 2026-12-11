// /tokens: admin tools for the Microsoft tokens the code checker uses.
// Token values are never shown, logged or echoed back. Lists show only the last 4 characters.
const { ModalBuilder, TextInputBuilder, TextInputStyle, LabelBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const config = require('../../config.json');
const { Card, button, note, ButtonStyle, asEdit } = require('../ui');
const { products } = require('../db');
const codecheck = require('../codecheck');
const ms = require('../checkers/microsoft');

const ICON = { working: '✅', expired: '❌', 'rate limited': '⏳', 'no answer': '❔', untested: '⚪' };
const isAdmin = (member) => Boolean(member?.permissions?.has(PermissionFlagsBits.Administrator));
const ago = (ms) => {
  if (!ms) return 'never';
  const m = Math.round((Date.now() - ms) / 60000);
  return m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`;
};

function statusCard(rows, { tested = true, top = '' } = {}) {
  const working = rows.filter((r) => r.health === 'working').length;
  const on = codecheck.useMicrosoft();
  const head = [
    top,
    `**Microsoft checker:** ${on ? 'on' : 'off (codeCheck.microsoft.enabled in config.json)'}`,
    `**Tokens:** ${rows.length ? `${working} of ${rows.length} working` : 'none loaded'}`,
  ].filter(Boolean).join('\n');
  const list = rows.length
    ? rows.map((r) => `${ICON[r.health] || '❔'} #${r.n} \`${r.masked}\` ${r.health}${r.http ? ` (${r.http})` : ''}${tested ? '' : ` · checked ${ago(r.checkedAt)}`}`).join('\n')
    : 'Add some with `/tokens add`.';
  const tip = rows.some((r) => r.health === 'expired')
    ? '-# Swap the expired ones: `/tokens add` with fresh tokens, then `/tokens remove which:expired`.'
    : '-# Tokens usually last about a day. The bot tests them every few hours and posts in the staff log when one dies.';
  return new Card().text('### 🔑 Code checker tokens').text(head).divider().text(list).text(tip)
    .row(button('tokens:test', 'Test all now', ButtonStyle.Secondary, '🔄'), button('tokens:add', 'Add tokens', ButtonStyle.Primary, '➕'))
    .payload({ ephemeral: true });
}

function addModal() {
  return new ModalBuilder().setCustomId('tokens:addmodal').setTitle('Add Microsoft tokens').addLabelComponents(
    new LabelBuilder().setLabel('Tokens, one per line')
      .setDescription('Same format as your own checker uses. Saved to the server only, never shown again.')
      .setTextInputComponent(new TextInputBuilder().setCustomId('tokens').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(4000)),
  );
}

async function testAndShow(interaction, top = '') {
  const rows = await ms.testAll();
  return interaction.editReply(asEdit(statusCard(rows, { top })));
}

// ---------- /tokens ----------
async function command(interaction) {
  if (!isAdmin(interaction.member)) return interaction.reply(note('Admins only.'));
  const sub = interaction.options.getSubcommand();

  if (sub === 'status') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    return testAndShow(interaction);
  }
  if (sub === 'add') return interaction.showModal(addModal());
  if (sub === 'remove') {
    const which = interaction.options.getString('which');
    const n = interaction.options.getInteger('number');
    if (which === 'number' && !n) return interaction.reply(note('Pick the token number too, eg `number:2`. `/tokens status` shows the numbers.'));
    const gone = ms.removeTokens(which === 'number' ? n : which);
    return interaction.reply(statusCard(ms.summary(), { tested: false, top: `🗑️ Removed ${gone} token(s).` }));
  }
  if (sub === 'test') {
    const code = interaction.options.getString('code').trim();
    const pid = interaction.options.getString('cape');
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const r = await codecheck.liveCheck(code);
    const p = pid ? products.get(Number(pid)) : null;
    const masked = code.length > 6 ? `…${code.slice(-5)}` : code;
    const lines = [
      `**Code:** \`${masked}\``,
      `**Result:** ${{ ok: '✅ unused', bad: '❌ used or invalid', unknown: '❔ no answer', skipped: '⚪ checker is off' }[r.state]}${r.reason ? ` (${r.reason})` : ''}`,
      `**Microsoft says it unlocks:** ${r.item ? `"${r.item}"` : 'not found in the reply'}`,
    ];
    if (p) lines.push(`**Matches ${p.name}:** ${codecheck.itemMatches(p, r.item) ? 'yes' : 'no'}`);
    lines.push('-# Nothing was redeemed. If the name above is right but a cape shows "no", set it with `/product checkname`.');
    return interaction.editReply(asEdit(new Card().text('### 🔎 Code check').text(lines.join('\n')).payload()));
  }
}

// ---------- buttons and modal ----------
async function handle(interaction) {
  if (!isAdmin(interaction.member)) return interaction.reply(note('Admins only.'));
  const id = interaction.customId;
  if (id === 'tokens:add') return interaction.showModal(addModal());
  if (id === 'tokens:test') {
    await interaction.deferUpdate();
    return testAndShow(interaction);
  }
  if (id === 'tokens:addmodal') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const r = ms.addTokens(interaction.fields.getTextInputValue('tokens'));
    const top = `➕ Added ${r.added} token(s)${r.dupes ? `, skipped ${r.dupes} already saved` : ''}. Testing them now.`;
    return testAndShow(interaction, top);
  }
}

/** Posts a staff log line when a token dies or none are left. Called from index.js. */
function wireAlerts(client, log) {
  ms.setAlert((msg) => {
    log(client, new Card().text(`🔑 **Code checker:** ${msg}`).payload()).catch?.(() => {});
  });
}

/** Tests every token every few hours so dead ones are caught before a buyer is waiting. */
function startHealthChecks() {
  const hours = config.codeCheck?.microsoft?.healthCheckHours ?? 3;
  if (!codecheck.useMicrosoft() || !hours) return;
  setTimeout(() => ms.testAll().catch(() => {}), 60000);
  setInterval(() => ms.testAll().catch(() => {}), hours * 3600000);
}

module.exports = { command, handle, wireAlerts, startHealthChecks, statusCard };
