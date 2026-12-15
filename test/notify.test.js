// Supplier notices in their desk, undercut alerts after a staff review, staff read-only desk buttons,
// picking which codes to pull, and the sales history behind /stats.
// Run: npm test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-note-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const { products, codes, orders, suppliers, trust, sales, setting, db } = require('../src/db');
const sup = require('../src/features/suppliers');
const vet = require('../src/features/trust');
const shop = require('../src/features/shop');
const stats = require('../src/features/stats');
const guild = require('../src/guild');

const [pid, pid2] = products.all().map((p) => p.id);
const A = '501';
const B = '502';
const text = (payload) => JSON.stringify(payload.components.map((c) => (c.toJSON ? c.toJSON() : c)));
for (const [u, desk] of [[A, 'deskA'], [B, 'deskB']]) {
  suppliers.setStatus(u, 'approved');
  setting.set(`supch.${u}`, desk);
  setting.set(`suprules.${u}`, Date.now());
}
guild.set('logSuppliers', 'suplog');
guild.set('logOrders', 'ordlog');

function fakeClient() {
  const sent = [];
  const dms = [];
  return {
    sent, dms,
    in: (ch) => sent.filter((m) => m.ch === ch).map((m) => text(m.payload)),
    channels: { fetch: async (id) => ({ id, send: async (payload) => { sent.push({ ch: id, payload }); return { id: 'm', channelId: id }; }, messages: { fetch: async () => null } }) },
    users: { fetch: async (id) => ({ id, send: async (payload) => dms.push({ to: id, payload }) }) },
  };
}
const admin = { permissions: { has: () => true }, roles: { cache: new Map() } };
const member = { permissions: { has: () => false }, roles: { cache: new Map() } };
function press(customId, user, opts = {}) {
  const out = { replies: [], modals: [], updates: [] };
  const i = {
    customId, user: { id: user }, member: opts.member || member, client: opts.client || fakeClient(), channelId: 'c', message: { id: 'm' },
    values: opts.values || [], fields: opts.fields,
    reply: async (p) => out.replies.push(p), showModal: async (m) => out.modals.push(m), update: async (p) => out.updates.push(p),
    deferUpdate: async () => {}, editReply: async (p) => out.updates.push(p), followUp: async (p) => out.replies.push(p),
  };
  return { i, out };
}

test('staff approving a listing pings the supplier and alerts anyone it undercuts', async () => {
  codes.add(pid, B, 3000, ['BBBBB-11111-22222-33333-44444']);
  const rid = trust.openReview(A, pid, 2500);
  codes.add(pid, A, 2500, ['AAAAA-11111-22222-33333-44444'], 'review', rid);
  trust.setReviewCount(rid, 1);
  const client = fakeClient();
  const r = press(`vet:ok:${rid}`, '9', { member: admin, client });
  await vet.handle(r.i);
  await new Promise((res) => setTimeout(res, 50));
  assert.match(client.in('deskA').join(), /<@501>.*Staff approved your listing.*on sale now/);
  const b = client.sent.find((m) => m.ch === 'deskB');
  assert.ok(b, 'B was told about the undercut');
  assert.match(text(b.payload), /<@502>.*under your \*\*\$30\*\*/);
  assert.deepEqual(b.payload.allowedMentions, { users: [B] });
});

test('a sale pings the supplier in their desk with the order number, and goes in the sales history', async () => {
  const o = orders.reserve('buyer9', pid, 1, 'ltc', 30); // A's $25 code is the cheapest
  const done = orders.fulfill(o.id);
  const client = fakeClient();
  await shop.tellSupplierSold(client, done.shares[0], products.get(pid), o.id);
  assert.match(client.in('deskA').join(), new RegExp(`<@501>.*just sold for \\*\\*\\$25\\*\\*.*order #${o.id}`));
  const s = sales.stats(0);
  assert.equal(s.codes.n, 1);
  assert.equal(s.codes.gross, 2500);
  assert.equal(s.codes.suppliers, done.shares[0].share);
  assert.equal(s.orders.fees, o.fee_cents);
  assert.equal(s.suppliers[0].supplier_id, A);
  // a bad code comes out of the numbers
  trust.clawBack(done.codes[0].id);
  assert.equal(sales.stats(0).codes.n, 0);
  assert.equal(sales.stats(0).bad.n, 1);
  assert.match(stats._test.csv(sales.rows(0)), /^sold_at_utc,order,cape[\s\S]*,25\.00,/);
  assert.match(stats._test.summaryText(sales.stats(0), 'Test'), /Bad codes\*\* 1/);
});

test('staff can open Market, Pricing guide and Sales on any desk, but not the money or stock buttons', async () => {
  for (const b of ['market', 'guide', 'sales']) {
    const r = press(`sup:p:${b}:${A}`, '9', { member: admin });
    await sup.handle(r.i);
    assert.doesNotMatch(text(r.out.replies[0]), /isn't for you/, b);
  }
  for (const b of ['add', 'pull', 'cashout']) {
    const r = press(`sup:p:${b}:${A}`, '9', { member: admin });
    await sup.handle(r.i);
    assert.match(text(r.out.replies[0]), /isn't for you/, b);
  }
});

test('Pull codes: delete lines to pull those codes, typos keep the code, new lines are ignored, and it is logged', async () => {
  const list = ['PULL1-AAAAA-BBBBB-CCCCC-DDDDD', 'PULL2-AAAAA-BBBBB-CCCCC-DDDDD', 'PULL3-AAAAA-BBBBB-CCCCC-DDDDD', 'PULL4-AAAAA-BBBBB-CCCCC-DDDDD'];
  db.prepare(`UPDATE codes SET status = 'removed' WHERE supplier_id = ? AND status = 'available'`).run(A);
  codes.add(pid2, A, 500, list);
  let r = press(`sup:p:pull:${A}`, A);
  await sup.handle(r.i);
  assert.equal(r.out.modals.length, 1, 'one cape listed: the code box opens straight away');
  const shown = JSON.stringify(r.out.modals[0].toJSON());
  for (const c of list) assert.ok(shown.includes(c));

  // line 1 deleted, line 2 has a letter missing, line 4 kept, plus a pasted line that isn't one of theirs
  const edited = [list[1].replace('BBBBB', 'BBBB'), list[2], list[3], 'NEW00-CODE0-NOT00-MINE0-00000'].join('\n');
  const client = fakeClient();
  r = press(`sup:pm:pick:${pid2}`, A, { client, fields: { getTextInputValue: () => edited } });
  await sup.handle(r.i);
  const reply = text(r.out.replies[0]);
  assert.match(reply, /Pulled \*\*1\*\* .*…DDDDD/);
  assert.match(reply, /1 line\(s\) looked like one of your codes with a typo/);
  assert.match(reply, /1 line\(s\) didn't match/);
  const state = Object.fromEntries(list.map((c) => [c, codes.find(c).status]));
  assert.deepEqual(Object.values(state), ['removed', 'available', 'available', 'available']);
  assert.match(client.in('suplog').join(), /<@501> pulled \*\*1x .*\. 3 left on sale/);

  // the same submit again: the list is spent, nothing more is pulled
  r = press(`sup:pm:pick:${pid2}`, A, { client, fields: { getTextInputValue: () => '' } });
  await sup.handle(r.i);
  assert.match(text(r.out.replies[0]), /out of date/);
  assert.equal(codes.find(list[1]).status, 'available');
});

test('daily recap: nothing on the first run, then yesterday in order logs once a day', async () => {
  const client = fakeClient();
  setting.set('stats.daily', null);
  await stats.dailyRecap(client);
  assert.equal(client.in('ordlog').length, 0);
  const dayStr = (ms) => new Date(ms).toISOString().slice(0, 10);
  const today = Math.floor(Date.now() / 86400000) * 86400000;
  setting.set('stats.daily', dayStr(today - 86400000)); // yesterday's recap not posted yet
  await stats.dailyRecap(client);
  await stats.dailyRecap(client);
  assert.equal(client.in('ordlog').length, 1);
  assert.match(client.in('ordlog')[0], new RegExp(`Daily recap · ${dayStr(today - 86400000)}`));
  assert.equal(setting.get('stats.daily'), dayStr(today));
  // the bot was down for two days: both missing days are posted, oldest first
  setting.set('stats.daily', dayStr(today - 2 * 86400000));
  await stats.dailyRecap(client);
  assert.equal(client.in('ordlog').length, 3);
  assert.match(client.in('ordlog')[1], new RegExp(dayStr(today - 2 * 86400000)));
  // the post fails (no log channel): the day stays unposted and is tried again next time
  setting.set('stats.daily', dayStr(today - 86400000));
  const broken = { ...client, channels: { fetch: async () => null } };
  await stats.dailyRecap(broken);
  assert.equal(setting.get('stats.daily'), dayStr(today - 86400000));
  await new Promise((res) => setTimeout(res, 3500)); // let the debounced shop refresh finish before closing
  db.close();
});
