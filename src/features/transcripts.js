// Ticket transcripts: when a ticket closes, save it as .html + .txt in data/transcripts and post a
// "ticket closed" card with both files to the transcripts channel (/setup channels transcripts:).
const fs = require('node:fs');
const path = require('node:path');
const { ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, FileBuilder, AttachmentBuilder } = require('discord.js');
const { V2 } = require('../ui');
const guild = require('../guild');

const DIR = path.join(__dirname, '..', '..', 'data', 'transcripts');
const MUTED = 0x4f545c;

// Codes are buyer-only. Older delivery messages had them in the ticket, so they never reach a transcript.
const redact = (s) => String(s).replace(/\|\|`[^`\n]+`\|\|/g, '||`[code hidden]`||');

const stamp = (d) => `${d.toISOString().replace('T', ' ').slice(0, 19)} UTC`;
const h = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function componentText(components) {
  const out = [];
  const walk = (list) => {
    for (const c of list || []) {
      const j = c.toJSON ? c.toJSON() : c;
      if (j.type === 10) out.push(j.content);
      walk(j.components);
    }
  };
  walk(components);
  return out.join('\n');
}

async function fetchAll(channel) {
  const all = [];
  let before;
  while (all.length < 5000) {
    const batch = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (!batch.size) break;
    all.push(...batch.values());
    before = batch.last().id;
    if (batch.size < 100) break;
  }
  return all.reverse();
}

const entryOf = (m) => ({
  at: m.createdAt,
  author: m.member?.displayName || m.author.globalName || m.author.username,
  bot: m.author.bot,
  avatar: m.author.displayAvatarURL?.({ size: 64 }) || '',
  text: redact([m.content, componentText(m.components), ...m.embeds.map((e) => [e.title, e.description, ...(e.fields || []).map((f) => `${f.name}: ${f.value}`)].filter(Boolean).join('\n'))].filter(Boolean).join('\n')),
  files: [...m.attachments.values()].map((a) => ({ name: a.name, url: a.url })),
});

const HIDDEN = '(not saved: this ticket can have login details in it)';
/**
 * Plain text (previews inside Discord) and HTML (opens like a chat log in any browser) versions of a ticket.
 * hideOwner: cape service tickets, where the buyer may have typed a login code or password. Their messages, and
 * the bot's (its first one repeats what they wrote in the form), are kept out.
 */
async function build(channel, { ownerId, ownerName, closedBy, hideOwner = false }) {
  const entries = (await fetchAll(channel)).map((m) => (hideOwner && (m.author.bot || m.author.id === ownerId) ? { ...entryOf(m), text: HIDDEN, files: [] } : entryOf(m)));
  const header = [
    `Capeify ticket transcript: #${channel.name}`,
    `Opened by: ${ownerName} (${ownerId})`,
    `Closed by: ${closedBy}, ${stamp(new Date())}`,
    `Messages: ${entries.length}`,
  ];
  const txt = `${header.join('\n')}\n${'─'.repeat(60)}\n\n${entries.map((e) =>
    `[${stamp(e.at)}] ${e.author}${e.bot ? ' (bot)' : ''}\n${(e.text || '(no text)').split('\n').map((l) => `  ${l}`).join('\n')}${e.files.map((f) => `\n  [file] ${f.name}: ${f.url}`).join('')}`).join('\n\n')}\n`;

  // Light markdown so bold/code/small text read well; everything is escaped first.
  const md = (s) => h(s)
    .replace(/```([\s\S]*?)```/g, '<pre>$1</pre>').replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/\|\|([^|\n]+)\|\|/g, '<span class="sp">$1</span>')
    .replace(/^-# (.*)$/gm, '<small>$1</small>').replace(/^#{1,3} (.*)$/gm, '<b>$1</b>').replace(/^&gt; (.*)$/gm, '<q>$1</q>')
    .replace(/&lt;t:(\d+)(?::\w)?&gt;/g, (m, t) => { const d = new Date(Number(t) * 1000); return Number.isNaN(d.getTime()) ? m : stamp(d); })
    .replace(/\n/g, '<br>');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${h(channel.name)} - Capeify transcript</title><style>
:root{color-scheme:dark}body{margin:0;background:#0a0e17;color:#dbe2ea;font:15px/1.45 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif}
.wrap{max-width:860px;margin:0 auto;padding:28px 16px}header{background:#111827;border:1px solid #1f2937;border-left:4px solid #33BFFF;border-radius:10px;padding:16px 18px;margin-bottom:22px}
header h1{margin:0 0 6px;font-size:18px;color:#fff}header div{color:#94a3b8;font-size:13px}
.m{display:flex;gap:12px;padding:8px 6px;border-radius:8px}.m:hover{background:#111827}.m img{width:38px;height:38px;border-radius:50%;flex:none;background:#1f2937}
.n{font-weight:600;color:#fff}.bot{font-size:10px;background:#5865f2;color:#fff;border-radius:3px;padding:1px 4px;margin-left:6px;vertical-align:2px}
.t{color:#64748b;font-size:12px;margin-left:8px}.b{margin-top:2px;overflow-wrap:anywhere}code{background:#1f2937;border-radius:4px;padding:1px 4px}
pre{background:#1f2937;border-radius:6px;padding:8px;white-space:pre-wrap}small{color:#94a3b8}q{display:block;border-left:3px solid #334155;padding-left:8px;color:#cbd5e1}q:before,q:after{content:none}
.sp{background:#334155;color:#334155;border-radius:3px}.sp:hover{color:#dbe2ea}a{color:#33BFFF}footer{color:#475569;font-size:12px;text-align:center;margin-top:26px}
</style></head><body><div class="wrap"><header><h1>${h(channel.name)}</h1>${header.slice(1).map((l) => `<div>${h(l)}</div>`).join('')}</header>
${entries.map((e) => `<div class="m"><img src="${h(e.avatar)}" alt=""><div><span class="n">${h(e.author)}</span>${e.bot ? '<span class="bot">BOT</span>' : ''}<span class="t">${h(stamp(e.at))}</span><div class="b">${e.text ? md(e.text) : '<small>(no text)</small>'}${e.files.map((f) => `<div><a href="${h(f.url)}">${h(f.name)}</a></div>`).join('')}</div></div></div>`).join('\n')}
<footer>Transcript saved ${h(stamp(new Date()))}</footer></div></body></html>`;
  return { txt, html, count: entries.length };
}

function card({ channelName, ownerId, closedBy, count, files }) {
  const text = (s) => new TextDisplayBuilder().setContent(s);
  const c = new ContainerBuilder().setAccentColor(MUTED)
    .addTextDisplayComponents(text(`### ${channelName} closed`))
    .addTextDisplayComponents(text(`**Opened by** <@${ownerId}>\n**Closed by** <@${closedBy}>\n**Messages** ${count}\n-# Closed <t:${Math.floor(Date.now() / 1000)}:f>`))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small));
  for (const f of files) c.addFileComponents(new FileBuilder().setURL(`attachment://${f}`));
  return c;
}

/**
 * Saves a transcript of the ticket, posts it to the transcripts channel, then deletes the channel after `delayMs`.
 * If the transcript can't be saved anywhere, the channel is kept and staff are told why.
 */
async function closeTicket(interaction, ownerId, delayMs = 10000, { hideOwner = false } = {}) {
  const channel = interaction.channel;
  let saved = false;
  try {
    const owner = await interaction.client.users.fetch(ownerId).catch(() => null);
    const tr = await build(channel, { ownerId, ownerName: owner?.username || ownerId, closedBy: interaction.user.username, hideOwner });
    const base = `${channel.name}-${new Date().toISOString().slice(0, 10)}-${String(channel.id).slice(-6)}`;
    const files = [`${base}.html`, `${base}.txt`];
    try {
      fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(DIR, files[0]), tr.html);
      fs.writeFileSync(path.join(DIR, files[1]), tr.txt);
      saved = true;
    } catch (e) {
      console.error('transcript save', e.message);
    }
    const logId = guild.get('transcripts');
    const log = logId && (await interaction.client.channels.fetch(logId).catch(() => null));
    if (log) {
      await log.send({
        flags: V2,
        components: [card({ channelName: channel.name, ownerId, closedBy: interaction.user.id, count: tr.count, files })],
        files: [new AttachmentBuilder(Buffer.from(tr.html, 'utf8'), { name: files[0] }), new AttachmentBuilder(Buffer.from(tr.txt, 'utf8'), { name: files[1] })],
        allowedMentions: { parse: [] },
      }).then(() => { saved = true; }).catch((e) => console.error('transcript post', e.message));
    }
  } catch (e) {
    console.error('transcript build', e.message);
  }
  if (!saved) {
    await channel.send({ content: "Couldn't save a transcript, so this ticket was **not** deleted. Check the bot can read message history here and post in the transcripts channel." }).catch(() => {});
    return false;
  }
  setTimeout(() => channel?.delete().catch(() => {}), delayMs);
  return true;
}

module.exports = { closeTicket, build };
