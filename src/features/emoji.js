// /stealemoji: copy custom emojis from anywhere into this server. Staff only.
// Accepts pasted emojis (<:name:id> or <a:name:id>, several at once), a bare emoji ID, or an image URL.
const dns = require('node:dns').promises;
const net = require('node:net');
const { PermissionFlagsBits, MessageFlags } = require('discord.js');
const { note, Card, asEdit } = require('../ui');
const ansi = require('../ansi');
const guild = require('../guild');

const MAX_BYTES = 256 * 1024; // Discord's emoji file limit
const SLOTS = { 0: 50, 1: 100, 2: 150, 3: 250 }; // per type (static and animated) by boost level
const MAX_AT_ONCE = 10;

let fetchImpl = (...a) => fetch(...a);
let customFetch = false;

function isPrivateIp(ip) {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  const low = ip.toLowerCase();
  if (low.startsWith('::ffff:')) {
    const rest = low.slice(7);
    if (net.isIPv4(rest)) return isPrivateIp(rest);
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
    if (hex) {
      const hi = parseInt(hex[1], 16);
      const lo = parseInt(hex[2], 16);
      return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return true;
  }
  if (low.startsWith('64:ff9b:')) return true;
  return low === '::' || low === '::1' || low.startsWith('fc') || low.startsWith('fd') || /^fe[89ab]/.test(low);
}

async function assertPublicUrl(raw) {
  const u = new URL(raw);
  if (u.protocol !== 'https:') throw new Error('blocked protocol');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) throw new Error('blocked host');
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('blocked ip');
    return u.href;
  }
  if (!customFetch) {
    const addrs = await dns.lookup(host, { all: true });
    if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error('blocked ip');
  }
  return u.href;
}

/** Turns the input into a list of { id?, url?, name, animated? }. */
function parse(input, wantedName) {
  const out = [];
  for (const m of String(input).matchAll(/<(a)?:(\w{2,32}):(\d{15,25})>/g)) out.push({ animated: Boolean(m[1]), name: m[2], id: m[3] });
  if (!out.length) {
    const s = String(input).trim();
    if (/^\d{15,25}$/.test(s)) out.push({ id: s, name: null, animated: null });
    else if (/^https:\/\/\S+$/i.test(s)) {
      const id = /\/emojis\/(\d{15,25})/.exec(s)?.[1];
      out.push(id ? { id, name: null, animated: /\.gif|animated=true/i.test(s) ? true : null } : { url: s, name: null });
    }
  }
  if (wantedName && out.length === 1) out[0].name = wantedName;
  return out.slice(0, MAX_AT_ONCE);
}

const cleanName = (n, fallback) => {
  const s = String(n || '').replace(/[^A-Za-z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 32);
  return s.length >= 2 ? s : fallback;
};

async function download(url) {
  let cur = await assertPublicUrl(url);
  let res;
  for (let hops = 0; hops < 4; hops++) {
    res = await fetchImpl(cur, { signal: AbortSignal.timeout(15000), redirect: 'manual' });
    if (res.status >= 300 && res.status < 400 && res.headers?.get('location')) {
      cur = await assertPublicUrl(new URL(res.headers.get('location'), cur).href);
      continue;
    }
    break;
  }
  if (!res.ok) return null;
  const type = res.headers.get('content-type') || '';
  if (!/^image\/(png|jpe?g|gif|webp)/.test(type)) return { error: "that link isn't an image" };
  if (Number(res.headers.get('content-length')) > MAX_BYTES) { await res.body?.cancel(); return { tooBig: true }; }
  const chunks = [];
  let size = 0;
  for await (const c of res.body) {
    size += c.length;
    if (size > MAX_BYTES) return { tooBig: true }; // leaving the loop stops the download
    chunks.push(c);
  }
  return { buf: Buffer.concat(chunks), gif: /gif/.test(type) };
}

/** Gets the image under 256 KB, trying smaller sizes from Discord's CDN if needed. */
async function getImage(e) {
  if (e.url) {
    const d = await download(e.url).catch(() => null);
    if (!d) return { error: "couldn't download that link" };
    if (d.error) return d;
    if (d.tooBig) return { error: 'the image is over the 256 KB limit' };
    return { buf: d.buf, animated: d.gif };
  }
  const kinds = e.animated === true ? ['gif'] : e.animated === false ? ['png'] : ['gif', 'png'];
  for (const ext of kinds) {
    for (const size of [128, 96, 64, 48]) {
      const d = await download(`https://cdn.discordapp.com/emojis/${e.id}.${ext}?size=${size}&quality=lossless`).catch(() => null);
      if (!d || d.error) break; // not this type (eg a static emoji asked for as gif)
      if (!d.tooBig) return { buf: d.buf, animated: ext === 'gif' };
    }
  }
  return { error: "couldn't download it, check the emoji or ID" };
}

function why(err) {
  const code = err?.code;
  if (code === 30008) return 'the server has no free emoji slots';
  if (code === 50013) return "the bot doesn't have the Manage Expressions permission";
  if (code === 50045 || code === 50035) return 'Discord refused the image (too big, or a bad name)';
  if (err?.status === 429) return 'Discord is rate limiting emoji uploads, try again in a bit';
  return err?.message || 'unknown error';
}

async function command(interaction) {
  if (!guild.isStaff(interaction.member)) return interaction.reply(note('Staff only.'));
  const g = interaction.guild;
  if (!g) return interaction.reply(note('Use this in the server.'));
  const me = g.members.me || (await g.members.fetchMe().catch(() => null));
  if (!me?.permissions.has(PermissionFlagsBits.ManageGuildExpressions) && !me?.permissions.has(PermissionFlagsBits.CreateGuildExpressions)) {
    return interaction.reply(note("I can't add emojis here. Give the bot's role the **Manage Expressions** permission (Server Settings > Roles)."));
  }
  const wanted = interaction.options.getString('name');
  const list = parse(interaction.options.getString('emoji'), wanted && cleanName(wanted, null));
  if (!list.length) return interaction.reply(note('Paste a custom emoji (eg `<:name:123…>`), an emoji ID, or an image link.'));
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const have = await g.emojis.fetch().catch(() => g.emojis.cache);
  const limit = SLOTS[g.premiumTier] ?? 50;
  const used = { true: have.filter((e) => e.animated).size, false: have.filter((e) => !e.animated).size };

  const lines = [];
  let added = 0;
  for (const e of list) {
    const img = await getImage(e);
    const name = cleanName(e.name, `emoji_${String(e.id || Date.now()).slice(-6)}`);
    if (img.error) { lines.push(`Failed: \`${name}\`: ${img.error}`); continue; }
    if (used[img.animated] >= limit) { lines.push(`Failed: \`${name}\`: no free ${img.animated ? 'animated' : 'static'} emoji slots (${used[img.animated]}/${limit})`); continue; }
    try {
      const made = await g.emojis.create({ attachment: img.buf, name, reason: `/stealemoji by ${interaction.user.tag}` });
      used[img.animated]++;
      added++;
      lines.push(`Added ${made} \`:${made.name}:\`${img.animated ? ' (animated)' : ''}`);
    } catch (err) {
      lines.push(`Failed: \`${name}\`: ${why(err)}`);
    }
  }
  if (added) await require('../capes').sync(interaction.client).catch(() => {});
  const left = `-# Slots left: ${limit - used.false} static, ${limit - used.true} animated`;
  const body = ansi.enabled()
    ? ansi.block(lines.map((l) => (l.startsWith('Failed:') ? ansi.red(l) : ansi.green(l.replace(/<a?:(\w+):\d+>\s*/g, '')))))
    : lines.join('\n');
  return interaction.editReply(asEdit(new Card().text('### Emojis').text(body).text(left).payload()));
}

module.exports = { command, parse, cleanName, getImage, _test: { setFetch: (f) => { fetchImpl = f; customFetch = true; }, isPrivateIp, assertPublicUrl } };
