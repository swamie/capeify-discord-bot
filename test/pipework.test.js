// Pipework: presses every button, menu, form and slash command the bot shows, as a buyer, a supplier and staff, through
// the same router the live bot uses, against a fake Discord that enforces Discord's rules:
//   - every interaction gets exactly one first answer (reply, deferReply, deferUpdate, update or showModal), and never two
//   - editReply / followUp only after that first answer; update / deferUpdate only on buttons, menus and forms
//   - message limits: 40 components, text blocks of 4000, 5 per row, 25 menu options, label lengths, custom ids
//   - no plain `content` on a Components V2 message, and attachment:// images must come with the file
// Anything that throws, breaks a rule, or never answers is a failure. Runs with a temp database, no network.
// Run: npm test   (or node --test test/pipework.test.js to see the report)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Timers the bot sets (ticket deletes, the shop refresh) must not keep the test process alive.
const realSetTimeout = global.setTimeout;
global.setTimeout = (...a) => { const tm = realSetTimeout(...a); tm.unref?.(); return tm; };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-pipe-'));
process.env.DB_PATH = path.join(dir, 'test.db');
// PIPE_DB=<copy of a real database>: run the same crawl over real capes, suppliers and settings (offline, on a copy).
if (process.env.PIPE_DB) fs.copyFileSync(process.env.PIPE_DB, process.env.DB_PATH);
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.ETHERSCAN_API_KEY = 'test';
process.env.ETH_ADDRESS = '0x5h0p000000000000000000000000000000000003';
process.env.SOL_ADDRESS = 'So1Shop1111111111111111111111111111111111111';
delete process.env.STORE_PORT;
delete process.env.RESEND_API_KEY;
{
  const { HDKey } = require('@scure/bip32');
  const key = HDKey.fromMasterSeed(Buffer.alloc(32, 7)).derive("m/84'/0'/0'").publicExtendedKey;
  process.env.LTC_XPUB = key;
  process.env.BTC_XPUB = key;
}
globalThis.fetch = async (url) => { throw new Error(`network blocked in test: ${url}`); };

const { Collection, MessageFlags, ComponentType } = require('discord.js');
const { products, codes, suppliers, setting, db } = require('../src/db');
const wallet = require('../src/payments/wallet');
const codecheck = require('../src/codecheck');
const guildCfg = require('../src/guild');
const commands = require('../src/commands');
const shop = require('../src/features/shop');
const sup = require('../src/features/suppliers');
const panels = require('../src/features/panels');

// ---------- outside world ----------
codecheck.checkListing = async (_pid, raw) => { tick('code check'); return { good: raw, bad: [], unknown: [] }; };
codecheck.checkOrder = async (orderId) => (tick('code check'), { good: db.prepare(`SELECT * FROM codes WHERE order_id = ? AND status = 'reserved'`).all(orderId), bad: [], unknown: [] });
const json = (x) => new Response(JSON.stringify(x), { status: 200 });
wallet._test.setFetch(async (url) => {
  tick(`fetch ${new URL(url).host}`);
  if (url.includes('coingecko')) return json({ litecoin: { usd: 80 }, bitcoin: { usd: 100000 }, ethereum: { usd: 3000 }, solana: { usd: 100 } });
  if (url.includes('etherscan')) return json({ status: '0', message: 'No transactions found', result: [] });
  if (url.includes('/txs')) return json([]);
  if (url.includes('/address/')) return json({ chain_stats: { funded_txo_sum: 0 }, mempool_stats: { funded_txo_sum: 0 } });
  return json({ result: [] });
});

// ---------- rules check on every payload ----------
const problems = [];
const slow = []; // [label, calls before the first answer]
let current = '';
let active = null; // the interaction being run
/** Counts a call that takes real time (Discord API, a blockchain or price lookup, a code check). */
const tick = (what) => { if (active && !active.state.replied && !active.state.deferred) active.state.before.push(what); };
const fail = (msg) => problems.push(`${current}: ${msg}`);
const discovered = new Map(); // key -> { customId, kind, options }

function walk(c, fn) {
  fn(c);
  for (const k of ['components', 'accessory']) {
    const v = c[k];
    if (Array.isArray(v)) v.forEach((x) => walk(x, fn));
    else if (v && typeof v === 'object') walk(v, fn);
  }
  if (c.component) walk(c.component, fn);
}
function toJSON(c) { return c && typeof c.toJSON === 'function' ? c.toJSON() : c; }

/** Validates a message payload and remembers its buttons and menus for the crawl. */
function check(payload, how) {
  if (payload == null) return;
  if (typeof payload === 'string') return;
  let comps;
  try { comps = (payload.components || []).map(toJSON); } catch (e) { return fail(`${how}: invalid component (${e.message.split('\n')[0]})`); }
  const v2 = Boolean((payload.flags ?? 0) & MessageFlags.IsComponentsV2);
  if (v2 && payload.content) fail(`${how}: has content on a Components V2 message`);
  let count = 0;
  const files = new Set((payload.files || []).map((f) => f.name || f.attachment?.name || (typeof f === 'string' ? path.basename(f) : '')));
  for (const top of comps) {
    walk(top, (c) => {
      count++;
      if (c.type === ComponentType.TextDisplay && (c.content || '').length > 4000) fail(`${how}: text block of ${c.content.length} characters`);
      if (c.type === ComponentType.ActionRow && (c.components || []).length > 5) fail(`${how}: action row with ${c.components.length} items`);
      if (c.custom_id && c.custom_id.length > 100) fail(`${how}: custom_id over 100 characters`);
      if (c.type === ComponentType.Button && c.label && c.label.length > 80) fail(`${how}: button label over 80`);
      if (c.type === ComponentType.StringSelect) {
        if ((c.options || []).length > 25 || !(c.options || []).length) fail(`${how}: select with ${(c.options || []).length} options`);
        for (const o of c.options || []) if (o.label.length > 100 || (o.description || '').length > 100) fail(`${how}: select option text over 100`);
      }
      const url = c.media?.url || c.file?.url || (c.items || []).map((i) => i.media?.url).find(Boolean);
      if (url && url.startsWith('attachment://') && how !== 'edit' && !files.has(url.slice(13))) fail(`${how}: ${url} without the file`);
      if (c.type === ComponentType.Button && c.custom_id && !c.disabled) remember(c.custom_id, 'button');
      if ([ComponentType.StringSelect, ComponentType.UserSelect, ComponentType.RoleSelect, ComponentType.ChannelSelect].includes(c.type) && !c.disabled) remember(c.custom_id, c.type === ComponentType.StringSelect ? 'select' : 'userselect', (c.options || []).map((o) => o.value));
    });
  }
  if (v2 && count > 40) fail(`${how}: ${count} components (max 40)`);
}
const keyOf = (id) => id.replace(/\d{3,}/g, '#');
function remember(customId, kind, options = []) {
  const k = `${kind}:${keyOf(customId)}`;
  if (!discovered.has(k)) discovered.set(k, { customId, kind, options });
}

// ---------- fake Discord ----------
const GUILD = 'G1';
const channels = new Collection();
const members = new Map();
let msgSeq = 1000;
function fakeMessage(ch, payload) {
  const m = { id: String(++msgSeq), channelId: ch.id, channel: ch, payload, author: { id: 'BOT', username: 'Capeify', bot: true, displayAvatarURL: () => '' }, member: null,
    content: payload?.content || '', embeds: [], attachments: new Collection(), createdTimestamp: Date.now(), createdAt: new Date(),
    components: (() => { try { return (payload?.components || []).map(toJSON); } catch { return []; } })(),
    edit: async (p) => { tick('message edit'); check(p, 'edit'); m.payload = p; return m; }, delete: async () => { tick('message delete'); }, pin: async () => {} };
  ch.sent.set(m.id, m);
  return m;
}
function fakeChannel(id, extra = {}) {
  if (channels.has(id)) return channels.get(id);
  const ch = {
    id, name: extra.name || `ch-${id}`, type: extra.type ?? 0, parentId: extra.parent || null, guildId: GUILD, rawPosition: 0, position: 0, sent: new Map(),
    isTextBased: () => (extra.type ?? 0) === 0, isThread: () => false,
    send: async (p) => { tick('channel send'); check(p, 'send'); return fakeMessage(ch, p); },
    messages: { fetch: async (q) => tick('message fetch') || (typeof q === 'string' ? ch.sent.get(q) || fakeMessage(ch, {}) : new Collection([...ch.sent.entries()])) },
    permissionOverwrites: { cache: new Collection(), edit: async () => {}, set: async () => {}, delete: async () => {}, create: async () => {} },
    delete: async () => { tick('channel delete'); channels.delete(id); }, edit: async () => { tick('channel edit'); return ch; }, setParent: async () => ch, setPosition: async () => ch, setName: async () => ch,
    lockPermissions: async () => ch, bulkDelete: async () => new Collection(),
    toString: () => `<#${id}>`,
  };
  Object.defineProperty(ch, 'guild', { get: () => guild });
  channels.set(id, ch);
  return ch;
}
function fakeUser(id) {
  return { id, username: `user${id}`, globalName: `User ${id}`, tag: `user${id}#0`, bot: false, toString: () => `<@${id}>`,
    displayAvatarURL: () => 'https://cdn.discordapp.com/embed/avatars/0.png', send: async (p) => { tick('DM'); check(p, 'dm'); return { id: 'dm' }; } };
}
function fakeMember(id, admin = false) {
  if (members.has(id)) return members.get(id);
  const roles = new Collection();
  const m = { id, user: fakeUser(id), guild: null, displayName: `user${id}`, permissions: { has: () => admin },
    roles: { cache: roles, add: async (r) => { tick('role add'); roles.set(r, { id: r }); }, remove: async (r) => { tick('role remove'); roles.delete(r); } }, edit: async () => m, toString: () => `<@${id}>` };
  members.set(id, m);
  return m;
}
const guild = {
  id: GUILD, name: 'Test', ownerId: 'OWNER',
  roles: { everyone: { id: GUILD }, cache: new Collection(), fetch: async () => new Collection() },
  members: { fetch: async (id) => { tick('member fetch'); return typeof id === 'string' ? fakeMember(id) : new Collection([...members.entries()]); }, me: null, fetchMe: async () => fakeMember('BOT', true), cache: new Collection() },
  channels: {
    cache: channels,
    fetch: async (id) => (id ? (channels.get(id) || null) : channels),
    create: async (opts) => tick('channel create') || fakeChannel(String(++msgSeq), { name: opts.name, type: opts.type, parent: opts.parent }),
  },
  emojis: { cache: new Collection(), fetch: async () => new Collection() },
};
guild.members.me = fakeMember('BOT', true);
Object.defineProperty(guild, 'client', { get: () => client });
const client = {
  user: { id: 'BOT', tag: 'Capeify#0001' },
  guilds: { cache: new Collection([[GUILD, guild]]), fetch: async () => guild },
  channels: { fetch: async (id) => { tick('channel fetch'); return id ? fakeChannel(id) : null; }, cache: channels },
  users: { fetch: async (id) => { tick('user fetch'); return fakeUser(id); }, cache: new Collection() },
};

// ---------- people ----------
const BUYER = '100000000000000001';
const SUP = '100000000000000002';
const STAFF = '100000000000000003';
const PEOPLE = { buyer: fakeMember(BUYER), supplier: fakeMember(SUP), staff: fakeMember(STAFF, true) };

// ---------- server setup and stock ----------
for (const [k, id] of Object.entries({ vouches: '900', tickets: '901', staffRole: '902', staffLog: '903', logActions: '904', logOrders: '905', logSuppliers: '906', logSupplierChanges: '907', supplierTickets: '908', transcripts: '909', supplierRole: '910', actionsPingRole: '911' })) guildCfg.set(k, id);
fakeChannel('901', { type: 4 }); fakeChannel('908', { type: 4 });
const [pid, pid2] = products.all().map((p) => p.id);
suppliers.setStatus(SUP, 'approved');
setting.set(`supch.${SUP}`, '950');
setting.set(`suprules.${SUP}`, Date.now());
fakeChannel('950');
suppliers.setAddress(SUP, 'ltc', 'ltc1qsupplierwallet000000000000000000000000');
for (let i = 0; i < 6; i++) codes.add(pid, SUP, 500 + i * 10, [`SUPPL-${i}0000-11111-22222-33333`]);
codes.add(pid2, SUP, 300, ['SUPPL-90000-11111-22222-33333', 'SUPPL-90001-11111-22222-33333']);
db.prepare('UPDATE suppliers SET balance_cents = 2500 WHERE user_id = ?').run(SUP);

// ---------- fake interactions ----------
function interaction({ kind, customId, persona, values = [], fields = {}, command, sub, opts = {} }) {
  const member = PEOPLE[persona];
  const ch = fakeChannel(opts.channelId || '960');
  const message = kind === 'command' ? null : fakeMessage(ch, {});
  const state = { replied: false, deferred: false, modal: null, before: [] };
  const first = (what) => {
    if (state.replied || state.deferred) { fail(`${what} after the interaction was already answered`); throw new Error('InteractionAlreadyReplied'); }
  };
  const after = (what) => { if (!state.replied && !state.deferred) { fail(`${what} before answering`); throw new Error('InteractionNotReplied'); } };
  const component = kind === 'button' || kind === 'select' || kind === 'userselect';
  const i = {
    id: 'I', kind, customId, commandName: command, user: member.user, member, guild, guildId: GUILD, channel: ch, channelId: ch.id, message, client,
    values, state, memberPermissions: member.permissions,
    get replied() { return state.replied; }, get deferred() { return state.deferred; },
    isAutocomplete: () => kind === 'autocomplete', isChatInputCommand: () => kind === 'command', isButton: () => kind === 'button',
    isStringSelectMenu: () => kind === 'select', isUserSelectMenu: () => kind === 'userselect', isAnySelectMenu: () => kind === 'select' || kind === 'userselect',
    isMessageComponent: () => component, isModalSubmit: () => kind === 'modal', isRepliable: () => kind !== 'autocomplete', inGuild: () => true,
    reply: async (p) => { first('reply'); check(p, 'reply'); state.replied = true; return message || fakeMessage(ch, p); },
    deferReply: async () => { first('deferReply'); state.deferred = true; },
    deferUpdate: async () => { if (!component && kind !== 'modal') fail('deferUpdate on a slash command'); first('deferUpdate'); state.deferred = true; },
    update: async (p) => { if (!component && kind !== 'modal') fail('update on a slash command'); first('update'); check(p, 'edit'); state.replied = true; },
    editReply: async (p) => { after('editReply'); check(p, 'edit'); return message || fakeMessage(ch, p); },
    followUp: async (p) => { after('followUp'); check(p, 'followUp'); return fakeMessage(ch, p); },
    showModal: async (m) => {
      if (kind === 'modal') fail('showModal from a form submit');
      first('showModal');
      let j;
      try { j = toJSON(m); } catch (e) { fail(`invalid modal (${e.message.split('\n')[0]})`); throw e; }
      if ((j.title || '').length > 45) fail('modal title over 45');
      state.replied = true; state.modal = j;
    },
    respond: async () => { state.replied = true; },
    fields: {
      getTextInputValue: (k) => fields[k] ?? '', getStringSelectValues: (k) => fields[k] ?? [], getSelectedUsers: (k) => new Collection((fields[k] || []).map((u) => [u, fakeUser(u)])),
      getField: (k) => ({ value: fields[k] }), fields: new Collection(Object.entries(fields).map(([k, v]) => [k, { customId: k, value: v }])),
    },
    options: {
      getSubcommand: () => sub || null, getSubcommandGroup: () => null, getFocused: () => '',
      getString: (k) => opts.options?.[k] ?? null, getInteger: (k) => opts.options?.[k] ?? null, getNumber: (k) => opts.options?.[k] ?? null,
      getBoolean: (k) => opts.options?.[k] ?? null, getUser: (k) => (opts.options?.[k] ? fakeUser(opts.options[k]) : null),
      getMember: (k) => (opts.options?.[k] ? fakeMember(opts.options[k]) : null), getRole: (k) => (opts.options?.[k] ? { id: opts.options[k], name: 'role' } : null),
      getChannel: (k) => (opts.options?.[k] ? fakeChannel(opts.options[k], { type: /tickets/.test(k) ? 4 : 0 }) : null), getAttachment: () => null,
    },
  };
  return i;
}

// The live router (src/index.js) for buttons, menus and forms.
const ROUTES = [['shop:', shop.handle], ['order:', shop.handle], ['vouch:', shop.handle], ['sup:', sup.handle], ['tiers:', require('../src/features/tiers').handle],
  ['mm:', panels.handle], ['tk:', panels.handle], ['gw:', panels.handle], ['rr:', panels.handle], ['support:', panels.handle], ['funds:', require('../src/features/funds').handle],
  ['rep:', require('../src/features/trust').handle], ['vet:', require('../src/features/trust').handle], ['tokens:', require('../src/features/tokens').handle]];
{
  // Keep this list in step with src/index.js.
  const live = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8').match(/\['([a-z]+:)'/g).map((x) => x.slice(2, -1));
  const mine = ROUTES.map(([p]) => p);
  if (live.join() !== mine.join()) throw new Error(`pipework ROUTES out of date: index.js has ${live.join(' ')}`);
}

/** Runs one interaction like src/index.js does, and records anything that goes wrong. */
async function run(i, label) {
  current = label;
  active = i;
  try {
    if (i.kind === 'command') await commands.run(i);
    else if (i.kind === 'autocomplete') await commands.autocomplete(i);
    else {
      const route = ROUTES.find(([p]) => i.customId.startsWith(p));
      if (!route) { fail('no route for this custom id'); return i; }
      await route[1](i);
    }
  } catch (e) {
    if (!/InteractionAlreadyReplied|InteractionNotReplied/.test(e.message)) fail(`threw ${e.stack.split('\n').slice(0, 3).join(' | ')}`);
    return i;
  }
  await new Promise((r) => realSetTimeout(r, 5));
  active = null;
  if (i.kind !== 'autocomplete' && !i.state.replied && !i.state.deferred) fail('never answered (Discord shows "This interaction failed")');
  // Discord gives 3 seconds for the first answer. A chain/price lookup or code check before it, or more than two
  // Discord API calls, can run past that under load and the buyer, supplier or staff member sees "interaction failed".
  const b = i.state.before;
  if (b.some((x) => /^fetch|code check/.test(x)) || b.length > 2) slow.push(`${label}: ${b.length} slow calls before answering (${b.join(', ')})`);
  return i;
}

// Plausible answers for any form the bot shows.
function fillModal(m) {
  const fields = {};
  walk({ components: m.components }, (c) => {
    if (c.type === ComponentType.TextInput) {
      const id = c.custom_id;
      const v = /price|amount/.test(id) ? '5' : /qty|quantity|count/.test(id) ? '1' : /codes?$/.test(id) ? `NEWCD-${Math.floor(Math.random() * 1e5)}-11111-22222-33333`
        : /address/.test(id) ? 'ltc1qsupplierwallet000000000000000000000000' : /email/.test(id) ? 'a@example.com' : 'testing the form';
      fields[id] = c.value ?? v;
      if (id === 'codes' && c.value) fields[id] = c.value.split('\n').slice(1).join('\n'); // pull form: delete the first line
    }
    if (c.type === ComponentType.StringSelect) fields[c.custom_id] = [(c.options || [])[0]?.value].filter(Boolean);
    if (c.type === ComponentType.UserSelect) fields[c.custom_id] = [BUYER];
  });
  return fields;
}

async function press(entry, persona) {
  const label = `${persona} ${entry.kind} ${entry.customId}`;
  const values = entry.kind === 'select' ? [entry.options[0]].filter(Boolean) : entry.kind === 'userselect' ? [BUYER] : [];
  const i = await run(interaction({ kind: entry.kind, customId: entry.customId, persona, values }), label);
  if (i.state.modal) {
    const m = i.state.modal;
    await run(interaction({ kind: 'modal', customId: m.custom_id, persona, fields: fillModal(m) }), `${label} -> form ${m.custom_id}`);
  }
}

// Every slash command and subcommand, with plausible options.
const SKIP_COMMANDS = new Set(['maintenance', 'layout', 'stealemoji', 'tokens']); // whole-server rebuilds, outside downloads, Microsoft logins
function commandRuns() {
  const out = [];
  for (const def of commands.defs.map((d) => d.toJSON())) {
    if (SKIP_COMMANDS.has(def.name)) continue;
    const subs = (def.options || []).filter((o) => o.type === 1);
    const list = subs.length ? subs : [{ name: null, options: def.options || [] }];
    for (const s of list) {
      const options = {};
      for (const o of s.options || []) {
        if (o.choices?.length) { options[o.name] = o.choices[0].value; continue; }
        if (o.type === 3) options[o.name] = o.autocomplete || /cape/.test(o.name) ? String(pid) : o.name === 'coin' ? 'ltc' : /address/.test(o.name) ? 'ltc1qsupplierwallet000000000000000000000000' : o.name === 'code' ? 'SUPPL-00000-11111-22222-33333' : o.name === 'duration' ? '1h' : 'test';
        else if (o.type === 4) options[o.name] = o.name === 'id' ? 1 : 1;
        else if (o.type === 10) options[o.name] = 5;
        else if (o.type === 5) options[o.name] = false;
        else if (o.type === 6) options[o.name] = /buyer/.test(o.name) ? BUYER : SUP;
        else if (o.type === 8) options[o.name] = '902';
        else if (o.type === 7) options[o.name] = /tickets/.test(o.name) ? '901' : '903';
      }
      out.push({ name: def.name, sub: s.name, options });
    }
  }
  // Destructive ones last, so the rest run against a normal shop.
  const last = /^(vet (ban|remove|strike)|product (remove|hide)|setup)/;
  return [...out.filter((c) => !last.test(`${c.name} ${c.sub}`)), ...out.filter((c) => last.test(`${c.name} ${c.sub}`))];
}

test('pipework: every panel, button, menu, form and command answers properly for buyers, suppliers and staff', async () => {
  // 1. Every panel staff can post, and the supplier desk.
  for (const [name, fn] of Object.entries(commands.PANELS)) {
    current = `panel ${name}`;
    try { check((await fn()).payload(), 'send'); } catch (e) { fail(`threw ${e.message}`); }
  }
  current = 'supplier desk';
  check((await sup._test.panelCard(SUP)).payload(), 'send');
  current = 'payout card';
  const po = suppliers.requestPayout(SUP, 1000, 'ltc', 'ltc1qsupplierwallet000000000000000000000000');
  check(sup.payoutCard(suppliers.payout(po)).payload(), 'send');

  // A delivered order (Reveal, Vouch, Report a problem) and a buyer report waiting on staff.
  const { orders, trust } = require('../src/db');
  const done = orders.reserve(BUYER, pid2, 1, 'ltc', 30);
  orders.update(done.id, { channel_id: '970', message_id: 'card', provider: 'wallet', payment_id: 'ltc:0:1' });
  fakeChannel('970');
  current = 'deliver an order';
  assert.equal(await shop.deliver(client, done.id, { force: true }), 'delivered');
  check(shop.deliveredCard(orders.get(done.id)).payload(), 'send');
  const code = codes.forOrder(done.id)[0];
  const rep = trust.addReport({ orderId: done.id, codeN: 1, codeId: code.id, supplierId: SUP, userId: BUYER, reason: 'used' });
  current = 'report card';
  check(require('../src/features/trust').reportCard(trust.report(rep)), 'send');

  // 2. Crawl: press everything found, as each person, until nothing new turns up.
  const pressed = new Set();
  let rounds = 0;
  while (rounds++ < 8) {
    const fresh = [...discovered.entries()].filter(([k]) => !pressed.has(k));
    if (!fresh.length) break;
    for (const [k, entry] of fresh) {
      pressed.add(k);
      for (const persona of ['buyer', 'supplier', 'staff']) await press(entry, persona);
    }
  }

  // 3. Every slash command, as staff, and /supply as the supplier.
  for (const c of [...commandRuns().map((x) => ({ ...x, as: x.name === 'supply' ? 'supplier' : 'staff' })), ...commandRuns().map((x) => ({ ...x, as: 'buyer' }))]) {
    const persona = c.as;
    const label = `${persona} /${c.name}${c.sub ? ` ${c.sub}` : ''}`;
    const i = await run(interaction({ kind: 'command', command: c.name, sub: c.sub, persona, opts: { options: c.options } }), label);
    if (i.state.modal) await run(interaction({ kind: 'modal', customId: i.state.modal.custom_id, persona, fields: fillModal(i.state.modal) }), `${label} -> form`);
    await run(interaction({ kind: 'autocomplete', command: c.name, sub: c.sub, persona }), `${label} (autocomplete)`);
  }
  // Anything new the commands showed gets pressed too.
  for (const [k, entry] of [...discovered.entries()].filter(([k]) => !pressed.has(k))) {
    pressed.add(k);
    for (const persona of ['buyer', 'supplier', 'staff']) await press(entry, persona);
  }

  if (process.env.PIPE_VERBOSE) console.log([...pressed].sort().join('\n'));
  console.log(`pipework: ${pressed.size} buttons/menus pressed x3 people, ${commandRuns().length} commands x2 people, ${problems.length} problems, ${slow.length} slow first answers`);
  if (slow.length) console.log(slow.map((p) => `  ~ ${p}`).join('\n'));
  if (problems.length) console.log(problems.map((p) => `  - ${p}`).join('\n'));
  assert.deepEqual(problems, []);
  assert.deepEqual(slow, []);
});

test('pipework, empty state: no stock, no wallets, no balance, payouts paused, a cape removed', async () => {
  const { funds } = require('../src/db');
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status IN ('available', 'review')`).run();
  db.prepare('DELETE FROM payout_addresses').run();
  db.prepare('UPDATE suppliers SET balance_cents = 0').run();
  funds.setPaused(true);
  products.setActive(pid2, false);
  const before = problems.length;
  for (const entry of discovered.values()) for (const persona of ['buyer', 'supplier', 'staff']) await press(entry, persona);
  for (const c of commandRuns()) await run(interaction({ kind: 'command', command: c.name, sub: c.sub, persona: c.name === 'supply' ? 'supplier' : 'staff', opts: { options: c.options } }), `empty /${c.name} ${c.sub || ''}`);
  const found = problems.slice(before);
  if (found.length) console.log(found.map((p) => `  - ${p}`).join('\n'));
  assert.deepEqual(found, []);
  funds.setPaused(false);
});

test('the harness itself catches a double answer, no answer, a thrown error and an oversized message', async () => {
  const { Card } = require('../src/ui');
  const before = problems.length;
  ROUTES.push(['bad:', async (i) => {
    if (i.customId === 'bad:twice') { await i.reply({ content: 'a' }); return i.reply({ content: 'b' }); }
    if (i.customId === 'bad:throws') throw new Error('boom');
    if (i.customId === 'bad:big') { const c = new Card(); for (let n = 0; n < 45; n++) c.text(`line ${n}`); return i.reply(c.payload()); }
    if (i.customId === 'bad:edit') return i.editReply({ content: 'x' });
    // bad:silent answers nothing
  }]);
  for (const id of ['bad:twice', 'bad:throws', 'bad:big', 'bad:edit', 'bad:silent']) await run(interaction({ kind: 'button', customId: id, persona: 'buyer' }), id);
  const caught = problems.slice(before);
  problems.length = before;
  ROUTES.pop();
  for (const [id, what] of [['bad:twice', /already answered/], ['bad:throws', /threw Error: boom/], ['bad:big', /components \(max 40\)/], ['bad:edit', /before answering/], ['bad:silent', /never answered/]]) {
    assert.ok(caught.some((p) => p.startsWith(id) && what.test(p)), `${id} not caught: ${caught.join(' / ')}`);
  }
});
