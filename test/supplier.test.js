const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-sup-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const { products, codes, suppliers, trust, setting, db } = require('../src/db');
const sup = require('../src/features/suppliers');
const { defs } = require('../src/commands');
const { t } = require('../src/content');

const A = '111';
const B = '222';
const pid = products.all()[0].id;

function fake(customId, user, extra = {}) {
  const out = { replies: [], modals: [], updates: [] };
  const i = {
    customId, user: { id: user, username: `u${user}` }, member: { permissions: { has: () => false }, roles: { cache: new Map() } },
    client: { channels: { fetch: async () => null }, users: { fetch: async () => null } },
    reply: async (p) => out.replies.push(p), showModal: async (m) => out.modals.push(m), update: async (p) => out.updates.push(p),
    ...extra,
  };
  return { i, out };
}
const text = (payload) => JSON.stringify(payload.components.map((c) => c.toJSON())).replaceAll('\u200e', '');

test('house stock is a staff-only command, not an option on /supply', () => {
  const supply = defs.find((d) => d.name === 'supply').toJSON();
  const add = supply.options.find((o) => o.name === 'add');
  assert.equal((add.options || []).length, 0);
  assert.equal(defs.find((d) => d.name === 'house'), undefined, '/house is gone');
});

test('db helpers: strikes in 30 days, wallets, undercut, market', () => {
  suppliers.setStatus(A, 'approved');
  suppliers.setStatus(B, 'approved');
  trust.strike(B);
  assert.equal(trust.strikesSince(B, 30 * 86400000), 1);
  assert.equal(trust.strikesSince(A, 30 * 86400000), 0);
  suppliers.setAddress(A, 'ltc', 'ltc1qabc');
  assert.equal(suppliers.addresses(A)[0].address, 'ltc1qabc');
  suppliers.setAddress(A, 'ltc', '');
  assert.equal(suppliers.addresses(A).length, 0);
  codes.add(pid, B, 500, ['CODE-B-1', 'CODE-B-2']);
  codes.add(pid, A, 400, ['CODE-A-1']);
  assert.deepEqual(suppliers.undercut(pid, 400, A).map((r) => r.supplier_id), [B]);
  assert.equal(suppliers.undercut(pid, 600, A).length, 0);
  const m = suppliers.market(A).find((r) => r.id === pid);
  assert.equal(m.listed, 3);
  assert.equal(m.lowest, 400);
  assert.equal(m.mine, 1);
  assert.equal(suppliers.liveCounts(A).available, 1);
});

test('cards build valid Components V2 payloads', () => {
  for (const card of [sup._test.panelCard(A), sup._test.applicationCard(A, { q1: 'Menace', q2: '20 a week', q3: '-', at: Date.now() }), sup._test.rulesCard(A), sup._test.rulesCard(A, Date.now())]) {
    const s = text(card.payload());
    assert.ok(!s.includes('[apply.') && !s.includes('[desk.'), `missing content key in ${s.slice(0, 200)}`);
  }
  assert.match(text(sup._test.rulesCard(A).payload()), /\$10/);
  assert.match(text(sup._test.rulesCard(A).payload()), /I agree to the rules/);
  assert.ok(sup._test.marketText(A).length > 0);
  assert.ok(sup._test.salesText(A).length > 0);
});

test('desk buttons need the rules agreement and only work for their owner', async () => {
  let r = fake(`sup:p:add:${A}`, B);
  await sup.handle(r.i);
  assert.match(text(r.out.replies[0]), /isn't for you/);

  r = fake(`sup:p:add:${A}`, A);
  await sup.handle(r.i);
  assert.equal(r.out.modals.length, 0);
  assert.match(text(r.out.replies[0]), /agree to the supplier rules/);

  setting.set(`suprules.${A}`, Date.now());
  r = fake(`sup:p:add:${A}`, A);
  await sup.handle(r.i);
  assert.equal(r.out.modals.length, 1);
});

test('staff can open any supplier\'s Sales, others still cannot', async () => {
  let r = fake(`sup:p:sales:${A}`, B);
  await sup.handle(r.i);
  assert.match(text(r.out.replies[0]), /isn't for you/);

  const admin = { permissions: { has: () => true }, roles: { cache: new Map() } };
  r = fake(`sup:p:sales:${A}`, B, { member: admin });
  await sup.handle(r.i);
  assert.match(text(r.out.replies[0]), new RegExp(`<@${A}>`));
  assert.doesNotMatch(text(r.out.replies[0]), /isn't for you|\[desk\./);

  r = fake(`sup:p:add:${A}`, B, { member: admin });
  await sup.handle(r.i);
  assert.match(text(r.out.replies[0]), /isn't for you/);
  assert.match(text(sup._test.panelCard(A).payload()), /"Sales"/);
});

test('only staff can accept or decline an application', async () => {
  suppliers.setStatus('333', 'pending');
  const r = fake('sup:t:accept:333', A);
  await sup.handle(r.i);
  assert.equal(suppliers.get('333').status, 'pending');
  assert.match(text(r.out.replies[0]), new RegExp(t('common.no_permission').slice(0, 20)));
});

test('undercut alerts toggle', async () => {
  const r = fake(`sup:p:pings:${A}`, A);
  await sup.handle(r.i);
  assert.equal(setting.get(`undercut.${A}`), '0');
  assert.match(text(r.out.updates[0]), /Undercut alerts: off/);
});

test('staff close a supplier ticket only after a confirm that shows their stock and money', async () => {
  const admin = { permissions: { has: () => true }, roles: { cache: new Map() } };
  const S = '333';
  suppliers.setStatus(S, 'approved');
  setting.set(`supch.${S}`, 'desk-333');
  const desk = JSON.stringify(sup._test.panelCard(S).payload().components.map((c) => c.toJSON()));
  assert.match(desk, new RegExp(`sup:t:close:${S}`), 'the desk has the staff close button');

  const asSupplier = fake(`sup:t:close:${S}`, S);
  await sup.handle(asSupplier.i);
  assert.match(text(asSupplier.out.replies[0]), /Only staff/);

  const ask = fake(`sup:t:close:${S}`, '9', { member: admin });
  await sup.handle(ask.i);
  const confirm = text(ask.out.replies[0]);
  assert.match(confirm, /Close <@333>'s supplier ticket\?/);
  assert.match(confirm, /Ready to cash out \*\*\$0\*\*/);
  assert.match(confirm, /codes stay on sale/);
  assert.match(confirm, new RegExp(`sup:t:closeok:${S}`));

  const elsewhere = fake(`sup:t:closeok:${S}`, '9', { member: admin, channel: { id: 'other' } });
  await sup.handle(elsewhere.i);
  assert.match(text(elsewhere.out.updates[0]), /supplier's own ticket channel/);
  assert.equal(setting.get(`supch.${S}`), 'desk-333', 'nothing closed from the wrong channel');

  const no = fake(`sup:t:closeno:${S}`, '9', { member: admin });
  await sup.handle(no.i);
  assert.match(text(no.out.updates[0]), /Not closed/);

  suppliers.setStatus(S, 'pending');
  const pending = fake(`sup:t:close:${S}`, '9', { member: admin });
  await sup.handle(pending.i);
  assert.match(text(pending.out.replies[0]), /Accept or decline it first/);
});

test('/vet remove takes a pending or approved supplier off the list, codes pulled, can apply again', async () => {
  const C = '333';
  const P = '444';
  suppliers.setStatus(C, 'approved');
  setting.set(`suprules.${C}`, Date.now());
  const ins = db.prepare(`INSERT INTO codes (product_id, supplier_id, price_cents, code_enc, code_hash, status, created_at) VALUES (?, ?, 500, 'x', ?, ?, ?)`);
  ins.run(pid, C, 'rm-h1', 'available', Date.now());
  ins.run(pid, C, 'rm-h2', 'review', Date.now());
  ins.run(pid, C, 'rm-h3', 'sold', Date.now());
  const client = { channels: { fetch: async () => null }, users: { fetch: async () => null } };

  const r = await sup.removeSupplier(client, null, C, A);
  assert.deepEqual({ was: r.was, pulled: r.pulled }, { was: 'approved', pulled: 2 });
  assert.equal(suppliers.get(C).status, 'removed');
  assert.equal(sup.agreedAt(C), null);
  const left = db.prepare(`SELECT status, COUNT(*) n FROM codes WHERE supplier_id = ? GROUP BY status ORDER BY status`).all(C).map((x) => `${x.status}:${x.n}`);
  assert.deepEqual(left, ['removed:2', 'sold:1']);
  assert.equal(await sup.removeSupplier(client, null, C, A), null, 'removing twice does nothing');

  suppliers.setStatus(P, 'pending');
  assert.equal((await sup.removeSupplier(client, null, P, A)).was, 'pending');

  const { i, out } = fake('sup:apply', C);
  await sup.handle(i);
  assert.equal(out.modals.length, 1);

  const vet = defs.find((d) => d.name === 'vet').toJSON();
  assert.ok(vet.options.some((o) => o.name === 'remove'));
  await new Promise((r) => setTimeout(r, 3500));
  db.close();
});
