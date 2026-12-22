// /tokens: admin tools for the Microsoft tokens the code checker uses.
// Token values are never shown, logged or echoed back. Lists show only the last 4 characters.
const { ModalBuilder, TextInputBuilder, TextInputStyle, LabelBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const config = require('../../config.json');
const { Card, button, note, ButtonStyle, asEdit } = require('../ui');
const ansi = require('../ansi');
const { products } = require('../db');
const codecheck = require('../codecheck');
const ms = require('../checkers/microsoft');

const isAdmin = (member) => Boolean(member?.permissions?.has(PermissionFlagsBits.Administrator));
const ago = (ms) => {
  if (!ms) return 'never';
  const m = Math.round((Date.now() - ms) / 60000);
  return m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`;
};

function statusCard(rows, { tested = true, top = '' } = {}) {
  const working = rows.filter((r) => r.health === 'working').length;
  const on = codecheck.useMicrosoft();
  const accs = ms.accountSummary();
  const expiredManual = rows.some((r) => r.health === 'expired' && r.n != null);
  const expiredAcct = rows.some((r) => r.health === 'expired' && r.n == null);
  const tip = expiredManual
    ? '-# Swap the expired manual ones: `/tokens add` with fresh tokens, then `/tokens remove which:expired`.'
    : expiredAcct
      ? '-# An account token expired. Account tokens renew on the server every 6 hours, or run `sudo systemctl start capeify-ms-renew`.'
      : '-# Account tokens renew on the server every 6 hours. Tokens added by hand last about a day. The staff log gets a post when one stops working.';
  if (ansi.enabled()) {
    const tokState = (h) => (h === 'working' ? ansi.green(h) : h === 'expired' || h === 'error' ? ansi.red(h) : ansi.yellow(h));
    const workingStr = !rows.length ? ansi.red('none loaded')
      : working === rows.length ? ansi.green(`${working} of ${rows.length} working`)
        : working > 0 ? ansi.yellow(`${working} of ${rows.length} working`)
          : ansi.red(`0 of ${rows.length} working`);
    const headBlock = ansi.block([
      top ? ansi.cyan(top) : null,
      `${ansi.white('Microsoft checker:')} ${on ? ansi.green('on') : ansi.red('off (codeCheck.microsoft.enabled in config.json)')}`,
      `${ansi.white('Tokens:')}            ${workingStr}`,
    ]);
    const listBlock = rows.length
      ? ansi.block(rows.map((r) => {
        const tag = r.n != null ? `#${r.n}` : (r.label || 'account');
        const http = r.http ? ` ${r.http >= 400 ? ansi.red(`(${r.http})`) : ansi.gray(`(${r.http})`)}` : '';
        const when = tested ? '' : ansi.gray(`, checked ${ago(r.checkedAt)}`);
        return `${ansi.white(tag)} ${ansi.cyan(r.masked)} ${tokState(r.health)}${http}${when}`;
      }))
      : 'None yet. Add checker accounts on the server (MS-TOKENS.md), or tokens by hand with `/tokens add`.';
    const accBlock = accs.length
      ? ansi.block(accs.flatMap((a) => {
        const badge = a.state === 'ok' ? (a.fresh ? ansi.green('[ok]') : ansi.yellow('[stale]')) : ansi.red('[down]');
        const st = a.state === 'ok' ? ansi.green(a.state) : ansi.red(a.state);
        const line = `${badge} ${ansi.white(a.name)} ${st}, token ${a.hasToken ? ago(a.tokenAt) : ansi.red('none')}`;
        return a.state !== 'ok' && a.note ? [line, `  ${ansi.red(a.note)}`] : [line];
      }))
      : '-# No checker accounts yet. Add them on the server: `sudo bash scripts/ms-accounts.sh add`';
    return new Card().text('### Code checker tokens').text(headBlock).divider().text(listBlock).divider().text(`**Checker accounts** (renewed every 6 hours)\n${accBlock}`).text(tip)
      .row(button('tokens:test', 'Test all now', ButtonStyle.Secondary), button('tokens:add', 'Add tokens', ButtonStyle.Primary))
      .payload({ ephemeral: true });
  }
  const head = [
    top,
    `**Microsoft checker:** ${on ? 'on' : 'off (codeCheck.microsoft.enabled in config.json)'}`,
    `**Tokens:** ${rows.length ? `${working} of ${rows.length} working` : 'none loaded'}`,
  ].filter(Boolean).join('\n');
  const list = rows.length
    ? rows.map((r) => `${r.n != null ? `#${r.n}` : `**${r.label || 'account'}**`} \`${r.masked}\` ${r.health}${r.http ? ` (${r.http})` : ''}${tested ? '' : `, checked ${ago(r.checkedAt)}`}`).join('\n')
    : 'None yet. Add checker accounts on the server (MS-TOKENS.md), or tokens by hand with `/tokens add`.';
  const accList = accs.length
    ? accs.map((a) => `${a.state === 'ok' ? (a.fresh ? '[ok]' : '[stale]') : '[down]'} **${a.name}** ${a.state}, token ${a.hasToken ? ago(a.tokenAt) : 'none'}${a.state !== 'ok' && a.note ? `\n-# ${a.note}` : ''}`).join('\n')
    : '-# No checker accounts yet. Add them on the server: `sudo bash scripts/ms-accounts.sh add`';
  return new Card().text('### Code checker tokens').text(head).divider().text(list).divider().text(`**Checker accounts** (renewed every 6 hours)\n${accList}`).text(tip)
    .row(button('tokens:test', 'Test all now', ButtonStyle.Secondary), button('tokens:add', 'Add tokens', ButtonStyle.Primary))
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
    return interaction.reply(statusCard(ms.summary(), { tested: false, top: `Removed ${gone} token(s).` }));
  }
  if (sub === 'test' || sub === 'learn') {
    const code = interaction.options.getString('code').trim();
    const pid = interaction.options.getString('cape');
    const p = pid ? products.get(Number(pid)) : null;
    if (sub === 'learn' && !p) return interaction.reply(note('Pick the cape this code is.'));
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const r = await codecheck.liveCheck(code);
    const masked = code.length > 6 ? `…${code.slice(-5)}` : code;
    const resultLabel = { ok: 'unused', bad: 'used or invalid', unknown: 'no answer', skipped: 'checker is off' }[r.state];
    const ids = r.ids ? `${r.ids.productId}${r.ids.skuId ? ` / sku ${r.ids.skuId}` : ''}` : null;
    if (ansi.enabled()) {
      const stColor = r.state === 'ok' ? ansi.green : r.state === 'bad' ? ansi.red : ansi.yellow;
      const aLines = [
        `${ansi.white('Code:')}       ${ansi.cyan(masked)}`,
        `${ansi.white('Result:')}     ${stColor(resultLabel)}${r.reason ? ` (${r.reason})` : ''}`,
        ids ? `${ansi.white('Product id:')} ${ansi.cyan(ids)}` : null,
      ];
      if (sub === 'learn') {
        if (!r.ids) aLines.push(ansi.red("Microsoft's reply has no product id, so there's nothing to learn from."));
        else {
          codecheck.learn(r.ids, p.id);
          aLines.push(`${ansi.green('Learned:')}    ${p.label}`);
        }
      } else if (r.state === 'ok' || r.raw) {
        const who = codecheck.identify(r);
        if (who.product) aLines.push(`${ansi.white('Cape:')}       ${ansi.green(who.product.label)} ${ansi.gray(`(from ${who.how})`)}`);
        else if (who.capeName) aLines.push(`${ansi.white('Cape:')}       ${ansi.yellow(`"${who.capeName}" (not a cape the shop sells)`)}`);
        else aLines.push(`${ansi.white('Cape:')}       ${ansi.yellow("couldn't tell")} ${ansi.gray(`(teach with /tokens learn)`)}`);
      }
      const card = new Card().text(ansi.block(aLines));
      if (r.raw) {
        const raw = JSON.stringify(r.raw, null, 2).split(code).join('XXXXX').slice(0, 1500);
        card.divider().text(`**Microsoft's reply**\n\`\`\`json\n${raw}\n\`\`\``);
      }
      return interaction.editReply(asEdit(card.payload()));
    }
    const lines = [
      `**Code:** \`${masked}\``,
      `**Result:** ${resultLabel}${r.reason ? ` (${r.reason})` : ''}`,
    ];
    if (ids) lines.push(`**Product id:** \`${ids}\``);

    if (sub === 'learn') {
      if (!r.ids) {
        lines.push("Microsoft's reply has no product id, so there's nothing to learn from. Send the reply below to the developer.");
      } else {
        codecheck.learn(r.ids, p.id);
        lines.push(`**Learned:** codes with this product id are ${p.label}. Works with redeemed codes too, so you can teach it with used ones.`);
      }
    } else if (r.state === 'ok' || r.raw) {
      const who = codecheck.identify(r);
      if (who.product) lines.push(`**Cape:** ${who.product.label} (from ${who.how})`);
      else if (who.capeName) lines.push(`**Cape:** "${who.capeName}" (not a cape the shop sells)`);
      else lines.push(`**Cape:** couldn't tell. Teach it with \`/tokens learn code:${masked.startsWith('…') ? '<this code>' : masked} cape:<the cape>\` (a used code of the same cape works too).`);
      if (p) {
        const verdict = who.product ? (who.product.id === p.id ? 'yes' : 'no') : who.capeName ? 'no' : 'can\'t tell, so it would go to staff';
        lines.push(`**Is it ${p.label}?** ${verdict}`);
      }
    }
    const card = new Card().text('### Code check').text(lines.join('\n'));
    if (r.raw) {
      const raw = JSON.stringify(r.raw, null, 1).split(code).join('XXXXX');
      card.text(`-# Microsoft's reply (code hidden):\n\`\`\`json\n${raw.length > 1500 ? `${raw.slice(0, 1500)}\n…` : raw}\n\`\`\``);
    }
    card.text('-# Nothing was redeemed.');
    return interaction.editReply(asEdit(card.payload()));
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
    const top = `Added ${r.added} token(s)${r.dupes ? `, skipped ${r.dupes} already saved` : ''}. Testing them now.`;
    return testAndShow(interaction, top);
  }
}

/** Posts a staff log line when a token dies or none are left. Called from index.js. */
function wireAlerts(client, log) {
  ms.setAlert((msg) => {
    log(client, new Card().text(`**Code checker:** ${msg}`).payload()).catch?.(() => {});
  });
}

/** Tests every token every few hours so dead ones are caught before a buyer is waiting. */
function startHealthChecks() {
  const hours = config.codeCheck?.microsoft?.healthCheckHours ?? 3;
  if (!codecheck.useMicrosoft()) return;
  const alerts = () => { try { ms.accountAlerts(); } catch (e) { console.warn(`Code checker: ${e.message}`); } };
  setTimeout(alerts, 30000);
  setInterval(alerts, 5 * 60000);
  if (!hours) return;
  setTimeout(() => ms.testAll().catch(() => {}), 60000);
  setInterval(() => ms.testAll().catch(() => {}), hours * 3600000);
}

module.exports = { command, handle, wireAlerts, startHealthChecks, statusCard };
