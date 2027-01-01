// Behavioral regression tests for the PR #28 + launch audit fixes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-audit4-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
process.env.ETHERSCAN_API_KEY = 'test';
delete process.env.STORE_PORT;

const config = require('../config.json');
const { products, codes, orders, suppliers, trust, setting, funds, db } = require('../src/db');
const content = require('../src/content');
const guild = require('../src/guild');
const commands = require('../src/commands');
const shop = require('../src/features/shop');
const sup = require('../src/features/suppliers');
const vet = require('../src/features/trust');
const fundsFeat = require('../src/features/funds');
const transcripts = require('../src/features/transcripts');
const panels = require('../src/features/panels');
const emoji = require('../src/features/emoji');
const ms = require('../src/checkers/microsoft');
const wallet = require('../src/payments/wallet');
const { createStore } = require('../src/store/server');

const PAYER = '9';
const MOD = '8';
guild.PAYERS.clear();
guild.PAYERS.add(PAYER);
for (const [k, v] of Object.entries({ staffLog: 'stafflog', logActions: 'actlog', logOrders: 'ordlog', logSuppliers: 'suplog', staffRole: 'staff' })) guild.set(k, v);

const [pid] = products.all().map((p) => p.id);
const admin = { permissions: { has: () => true }, roles: { cache: new Map() } };
const text = (p) => JSON.stringify((p.components || []).map((c) => (c.toJSON ? c.toJSON() : c)));
const json = (x, status = 200) => new Response(JSON.stringify(x), { status });

function fakeClient() {
  const c = { sent: [], dms: [], edits: [], deleted: [], history: {} };
  c.channels = { fetch: async (id) => ({
    id,
    send: async (p) => { c.sent.push({ ch: id, text: text(p), payload: p }); return { id: `m${c.sent.length}`, channelId: id }; },
    delete: async () => { c.deleted.push(id); },
    messages: { fetch: async (q) => (typeof q === 'object' ? new Map((c.history[id] || [{ author: { bot: true } }]).map((m, i) => [i, m])) : { id: q, edit: async (p) => c.edits.push({ ch: id, id: q, text: text(p) }) }) },
  }) };
  c.users = { fetch: async (id) => ({ id, send: async (p) => { c.dms.push({ to: id, text: text(p) }); return {}; } }) };
  return c;
}

function strictInteraction(client, user, extra = {}) {
  const said = [];
  const i = {
    user: { id: user, username: `u${user}` }, member: admin, client, channelId: 'c', message: { id: 'm' }, channel: { id: 'c', send: async () => ({}) }, said,
    reply: async (p) => { if (i.replied) throw new Error('InteractionAlreadyReplied'); i.replied = true; said.push(text(p)); },
    update: async (p) => { said.push(text(p)); },
    followUp: async (p) => { said.push(text(p)); },
    editReply: async (p) => { said.push(text(p)); },
    deferUpdate: async () => { if (i.deferred || i.replied) throw new Error('InteractionAlreadyReplied'); i.deferred = true; },
    deferReply: async () => { if (i.deferred || i.replied) throw new Error('InteractionAlreadyReplied'); i.deferred = true; },
    ...extra,
  };
  return i;
}

test('pre-payment swapBad refuses to silently raise the order total above maxTotalCents', () => {
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  codes.add(pid, 'house', 500, ['PRICE-00001-11111-22222-33333']);
  codes.add(pid, 'house', 2000, ['PRICE-00002-11111-22222-33333']);
  const o = orders.reserve('buyer-cap', pid, 1, 'ltc', 30);
  const bad = codes.forOrder(o.id)[0];
  const r = orders.swapBad(o.id, bad.id, true, 'bad', o.total_cents);
  assert.equal(r.priceChanged, true);
  assert.ok(r.total_cents > o.total_cents);
  assert.equal(orders.get(o.id).total_cents, o.total_cents, 'order total was not raised silently');
  assert.equal(db.prepare(`SELECT status FROM codes WHERE code_hash = ?`).get(codes.find('PRICE-00002-11111-22222-33333').code_hash).status, 'available');
  orders.release(o.id, 'cancelled');
});

test('0h hold credits supplier balance immediately unless blocked, and non-zero hold waits dynamically', () => {
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  suppliers.setStatus('s-hold', 'approved');
  codes.add(pid, 's-hold', 1000, ['HOLD0-00001-11111-22222-33333', 'HOLD0-00002-11111-22222-33333']);
  const o1 = orders.reserve('b-hold1', pid, 1, 'ltc', 30);
  orders.fulfill(o1.id);
  assert.equal(suppliers.get('s-hold').balance_cents, 900, 'credited right away when hold is 0');
  assert.equal(db.prepare('SELECT state FROM ledger WHERE order_id = ?').get(o1.id).state, 'released');

  const was = [config.shop.supplierHoldHours, config.trust.newSupplierHoldHours];
  [config.shop.supplierHoldHours, config.trust.newSupplierHoldHours] = [12, 24];
  try {
    const o2 = orders.reserve('b-hold2', pid, 1, 'ltc', 30);
    orders.fulfill(o2.id);
    assert.equal(suppliers.get('s-hold').balance_cents, 900, 'held when config is raised above 0');
    assert.equal(db.prepare('SELECT state FROM ledger WHERE order_id = ?').get(o2.id).state, 'held');
  } finally {
    [config.shop.supplierHoldHours, config.trust.newSupplierHoldHours] = was;
  }
});

test('/funds refund toggles manual vs auto mode and only payout owners can change it', async () => {
  const c = fakeClient();
  const cmd = (user, mode) => strictInteraction(c, user, {
    commandName: 'funds',
    options: { getSubcommand: () => 'refund', getString: (k) => (k === 'mode' ? mode : null), getInteger: () => null, getUser: () => null },
  });
  const blocked = cmd(MOD, 'auto');
  await commands.run(blocked);
  assert.match(blocked.said[0], /payout owners/);
  assert.equal(funds.payoutRefundMode(), 'manual');

  const on = cmd(PAYER, 'auto');
  await commands.run(on);
  assert.equal(funds.payoutRefundMode(), 'auto');
  assert.match(text(fundsFeat.statusCard()), /auto/);

  const off = cmd(PAYER, 'manual');
  await commands.run(off);
  assert.equal(funds.payoutRefundMode(), 'manual');
});

test('expired Microsoft token past restUntil refreshes restUntil instead of retry-storming', async () => {
  ms._test.reset();
  ms.addTokens('WLID1.0=expired-token-1234');
  let calls = 0;
  ms._test.setFetch(async () => { calls++; return new Response('', { status: 401 }); });
  const first = await ms.check('AAAAA-BBBBB-CCCCC-DDDDD-EEEEE');
  assert.equal(first.final, true);
  assert.equal(calls, 1);

  // Push restUntil into the past to simulate 10 minutes elapsing, then check again.
  const rows = ms._test.pool();
  rows[0].restUntil = Date.now() - 1000;
  calls = 0;
  const second = await ms.check('AAAAA-BBBBB-CCCCC-DDDDD-EEEEE');
  assert.equal(second.final, true, 'fast-fails instead of returning rate limited');
  assert.equal(calls, 1, 'fires only 1 probe instead of a 6-request loop');
  assert.ok(rows[0].restUntil > Date.now() + 5 * 60000, 'restUntil pushed out again');
});

test('web order page omits pre-delivery swapped codes (sold_at IS NULL)', async () => {
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  codes.add(pid, 'house', 500, ['WEBSW-00001-11111-22222-33333', 'WEBSW-00002-11111-22222-33333']);
  const srv = createStore({ screen: async () => ({ ok: true }), provider: { name: 'wallet', create: async () => ({ paymentId: 'p', address: 'a', amount: '1' }) } });
  await new Promise((res) => srv.listen(0, '127.0.0.1', res));
  try {
    const port = srv.address().port;
    const crypto = require('node:crypto');
    const token = crypto.randomBytes(32).toString('base64url');
    const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
    const o = orders.reserve('web:sw1', pid, 1, 'ltc', 30, { source: 'web', webTokenHash: sha(token), webIpHash: 'ip' });
    const bad = codes.forOrder(o.id)[0];
    orders.swapBad(o.id, bad.id, true, 'bad');
    orders.fulfill(o.id);

    const r = await fetch(`http://127.0.0.1:${port}/api/order`, { headers: { 'x-order-token': token } });
    assert.equal(r.status, 200);
    const view = await r.json();
    assert.equal(view.codes.length, 1);
    assert.equal(view.codes[0].code, 'WEBSW-00002-11111-22222-33333');
  } finally {
    await new Promise((res) => srv.close(res));
  }
});

test('settling a report updates open payout cards on clawback and clears warning on dismiss', async () => {
  const c = fakeClient();
  suppliers.setStatus('s-rep', 'approved');
  db.prepare(`UPDATE suppliers SET balance_cents = 1000 WHERE user_id = 's-rep'`).run();
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  codes.add(pid, 's-rep', 1000, ['REPPY-00001-11111-22222-33333', 'REPPY-00002-11111-22222-33333']);
  const o = orders.reserve('b-rep', pid, 2, 'ltc', 30);
  orders.fulfill(o.id);
  const [c1, c2] = codes.forOrder(o.id);
  const pidOut = suppliers.requestPayout('s-rep', 2800, 'ltc', 'ltc1qtest');
  suppliers.approvePayout(pidOut, '1000', PAYER);
  suppliers.setPayoutMsg(pidOut, 'actlog:m1');

  const r1 = trust.addReport({ orderId: o.id, codeN: 1, codeId: c1.id, supplierId: 's-rep', userId: 'b-rep', reason: 'used' });
  await vet.handle(strictInteraction(c, PAYER, { customId: `rep:refund:${r1}` }));
  assert.ok(suppliers.get('s-rep').balance_cents < 0);
  assert.ok(c.edits.some((e) => e.id === 'm1' && /owes/i.test(e.text)), 'approved payout card updated with owes warning');

  db.prepare(`UPDATE suppliers SET balance_cents = 0 WHERE user_id = 's-rep'`).run();
  const r2 = trust.addReport({ orderId: o.id, codeN: 2, codeId: c2.id, supplierId: 's-rep', userId: 'b-rep', reason: 'used' });
  c.edits.length = 0;
  await vet.handle(strictInteraction(c, PAYER, { customId: `rep:dismiss:${r2}` }));
  assert.ok(c.edits.some((e) => e.id === 'm1' && !/still open|owes/i.test(e.text)), 'dismiss clears stale warning');
});

test('clearDeadTickets does not delete an order manually delivered while fetching messages', async () => {
  const c = fakeClient();
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  codes.add(pid, 'house', 500, ['DEAD1-00001-11111-22222-33333']);
  const o = orders.reserve('b-dead', pid, 1, 'ltc', 30);
  orders.update(o.id, { channel_id: 'ch-dead' });
  orders.release(o.id, 'expired');
  db.prepare('UPDATE orders SET ended_at = ? WHERE id = ?').run(Date.now() - 2 * 3600000, o.id);
  const origFetch = c.channels.fetch;
  c.channels.fetch = async (id) => {
    const ch = await origFetch(id);
    ch.messages.fetch = async () => {
      orders.rereserve(o.id);
      orders.fulfill(o.id);
      return new Map([[0, { author: { bot: true } }]]);
    };
    return ch;
  };
  await shop.clearDeadTickets(c);
  assert.deepEqual(c.deleted, [], 'delivered ticket was not deleted');
});

test('finishDeliveries skips orders already marked told_at', async () => {
  const c = fakeClient();
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  codes.add(pid, 'house', 500, ['TOLD1-00001-11111-22222-33333']);
  const o = orders.reserve('b-told', pid, 1, 'ltc', 30);
  orders.fulfill(o.id);
  const snap = orders.untold().filter((x) => x.id === o.id);
  orders.markTold(o.id);
  await shop.finishDeliveries(c, snap);
  assert.equal(c.dms.length, 0);
});

test('middleman.opened has no leaked Tiers heading and malformed timestamps do not crash transcripts', async () => {
  assert.equal(content.t('middleman.opened', { channel: '#mm-1' }), 'Your deal ticket is open: #mm-1');
  const msg = {
    id: '1', createdAt: new Date(), author: { bot: false, tag: 'user', displayAvatarURL: () => '' },
    content: 'check <t:9999999999999:R> and <t:1700000000:R>', embeds: [], components: [], attachments: new Map(),
  };
  let calls = 0;
  const ch = {
    name: 'ticket-bad-ts',
    messages: { fetch: async () => {
      const m = new Map(calls++ === 0 ? [['1', msg]] : []);
      m.last = () => msg;
      return m;
    } },
  };
  const out = await transcripts.build(ch, { ownerId: '1', ownerName: 'owner', closedBy: 'staff' });
  assert.match(out.html, /&lt;t:9999999999999:R&gt;/);
  assert.match(out.html, /2023-11-14/);
});

test('ensureCapeRole deduplicates concurrent creates and never makes the role mentionable', async () => {
  let created = 0;
  const rolesMap = new Map();
  const added = [];
  const g = {
    members: {
      me: { permissions: { has: () => false } },
      fetch: async (id) => ({ id, roles: { cache: new Map(), add: async (rid) => added.push([id, rid]), remove: async () => {} } }),
    },
    roles: {
      cache: rolesMap,
      fetch: async (id) => rolesMap.get(id) || null,
      create: async (opts) => {
        await new Promise((r) => setTimeout(r, 15));
        created++;
        assert.equal(opts.mentionable, false);
        const role = { id: `role-${created}` };
        rolesMap.set(role.id, role);
        return role;
      },
    },
  };
  const c = fakeClient();
  const click = (u) => strictInteraction(c, u, { customId: `rc:${pid}`, guild: g, inGuild: () => true });
  await Promise.all([panels.handle(click('u1')), panels.handle(click('u2'))]);
  assert.equal(created, 1);
  assert.equal(added.length, 2);
  assert.equal(added[0][1], added[1][1]);
});

test('/stealemoji rejects private/loopback URLs, IPv4-mapped IPv6 literals, and redirects', async () => {
  await assert.rejects(() => emoji._test.assertPublicUrl('http://127.0.0.1/a.png'));
  await assert.rejects(() => emoji._test.assertPublicUrl('https://127.0.0.1/a.png'));
  await assert.rejects(() => emoji._test.assertPublicUrl('https://169.254.169.254/latest/meta-data/'));
  await assert.rejects(() => emoji._test.assertPublicUrl('https://[::ffff:127.0.0.1]/a.png'));
  await assert.rejects(() => emoji._test.assertPublicUrl('https://[::ffff:169.254.169.254]/a.png'));
  await assert.rejects(() => emoji._test.assertPublicUrl('https://[::ffff:10.0.0.1]/a.png'));
  await assert.rejects(() => emoji._test.assertPublicUrl('https://localhost/x.png'));
  emoji._test.setFetch(async () => new Response('', { status: 302, headers: { location: 'http://127.0.0.1:8080/secret.png' } }));
  const res = await emoji.getImage({ url: 'https://example.com/start.png' });
  assert.equal(res.error, "couldn't download that link");
});

test('web state_price_changed_body copy exists and manual-rejected payout can be reconciled via Mark paid', async () => {
  assert.ok(content.t('web.state_price_changed_body').length > 20);
  const c = fakeClient();
  suppliers.setStatus('s-rec', 'approved');
  db.prepare(`UPDATE suppliers SET balance_cents = 1500 WHERE user_id = 's-rec'`).run();
  const pidRec = suppliers.requestPayout('s-rec', 1500, 'ltc', 'ltc1qreconcile');
  suppliers.approvePayout(pidRec, '20000000', PAYER);
  wallet._test.setFetch(async (url) => json(url.endsWith('/blocks') ? [{ timestamp: Date.now() / 1000 }] : []));
  const rej = strictInteraction(c, PAYER, { customId: `sup:reject:${pidRec}` });
  await sup.handle(rej);
  assert.equal(suppliers.payout(pidRec).status, 'rejected');
  assert.equal(suppliers.payout(pidRec).refunded, 0);
  assert.match(rej.said[0], /Credit balance back/);
  assert.match(rej.said[0], /Mark paid/);

  // Coins later appear on chain: Credit balance back refuses and points to Mark paid; Mark paid reconciles to paid.
  wallet._test.setFetch(async (url) => json(url.endsWith('/blocks') ? [{ timestamp: Date.now() / 1000 }] : [{ txid: 'ltc-late-tx', status: { confirmed: true, block_time: Math.floor(Date.now() / 1000) }, vout: [{ scriptpubkey_address: 'ltc1qreconcile', value: 20000000 }] }]));
  const ref = strictInteraction(c, PAYER, { customId: `sup:refund:${pidRec}` });
  await sup.handle(ref);
  assert.match(ref.said[0], /Mark paid/);
  assert.equal(suppliers.payout(pidRec).refunded, 0);

  const paid = strictInteraction(c, PAYER, { customId: `sup:paid:${pidRec}` });
  await sup.handle(paid);
  assert.equal(suppliers.payout(pidRec).status, 'paid');
  assert.equal(suppliers.payout(pidRec).tx, 'ltc-late-tx');
});

test('web email.sendCodes({ force: true }) resends after replacement and replaceById credits immediately at 0h hold', async () => {
  const email = require('../src/store/email');
  process.env.RESEND_API_KEY = 're_test';
  const sent = [];
  email._test.setFetch(async (url, opts) => { sent.push(JSON.parse(opts.body)); return { ok: true }; });
  db.prepare(`UPDATE codes SET status = 'removed' WHERE status = 'available'`).run();
  suppliers.setStatus('s-r1', 'approved');
  suppliers.setStatus('s-r2', 'approved');
  codes.add(pid, 's-r1', 1000, ['REPM1-00001-11111-22222-33333']);
  codes.add(pid, 's-r2', 1000, ['REPM2-00002-11111-22222-33333']);
  const o = orders.reserve('web:em1', pid, 1, 'ltc', 30, { source: 'web', webTokenHash: 'h-em1', webIpHash: 'ip' });
  orders.update(o.id, { web_email: 'buyer@example.com' });
  orders.fulfill(o.id);
  assert.equal(await email.sendCodes(o.id), true);
  assert.equal(await email.sendCodes(o.id), false, 'duplicate suppressed without force');
  const r = shop.replaceCode(o.id, 1);
  assert.equal(r.error, undefined);
  assert.equal(suppliers.get('s-r2').balance_cents, 900, 'replacement supplier credited immediately at 0h hold');
  assert.equal(await email.sendCodes(o.id, { force: true }), true, 'force resends updated codes');
  assert.equal(sent.length, 2);
  delete process.env.RESEND_API_KEY;
});

test('/new debug formatting toggles Discord ANSI colors on and off (off by default, admin only)', async () => {
  const ansi = require('../src/ansi');
  const tokensFeat = require('../src/features/tokens');
  const c = fakeClient();
  const nonAdmin = { permissions: { has: () => false }, roles: { cache: new Map() } };
  const toggleCmd = (enabled, member = admin) => strictInteraction(c, PAYER, {
    commandName: 'new', member, memberPermissions: member.permissions,
    options: { getSubcommandGroup: () => 'debug', getSubcommand: () => 'formatting', getBoolean: (k) => (k === 'enabled' ? enabled : null) },
  });

  assert.equal(ansi.enabled(), false, 'off by default for Discord Phoenix');
  const denied = toggleCmd(true, nonAdmin);
  await commands.run(denied);
  assert.equal(ansi.enabled(), false, 'non-admin cannot toggle');

  const offCard = text(tokensFeat.statusCard([
    { n: 1, masked: '…1111', health: 'working', http: 404 },
    { n: 2, masked: '…2222', health: 'expired', http: 401 },
  ]));
  assert.doesNotMatch(offCard, /```ansi|\u001b\[/);

  const on = toggleCmd(true);
  await commands.run(on);
  assert.equal(ansi.enabled(), true);
  assert.match(on.said[0], /```ansi/);
  assert.match(on.said[0], /\\u001b\[38;2;64;222;64mOK/);
  assert.match(on.said[0], /\\u001b\[38;2;222;64;64mERROR/);

  const onCard = text(tokensFeat.statusCard([
    { n: 1, masked: '…1111', health: 'working', http: 404 },
    { n: 2, masked: '…2222', health: 'expired', http: 401 },
    { n: null, label: 'acct1', health: 'rate limited', masked: '…3333' },
  ]));
  assert.match(onCard, /```ansi/);
  assert.match(onCard, /\\u001b\[38;2;64;222;64mworking/);
  assert.doesNotMatch(onCard, /\\u001b\[38;2;222;64;64m\(404\)/, 'normal 404 probe status stays uncolored');
  assert.match(onCard, /\\u001b\[38;2;222;64;64mexpired/);
  assert.match(onCard, /\\u001b\[38;2;245;208;64mrate limited/);
  assert.match(text(fundsFeat.statusCard()), /```ansi/);

  const backOff = toggleCmd(false);
  await commands.run(backOff);
  assert.equal(ansi.enabled(), false);
  assert.doesNotMatch(text(fundsFeat.statusCard()), /```ansi/);

  await new Promise((res) => setTimeout(res, 3500));
  db.close();
});
