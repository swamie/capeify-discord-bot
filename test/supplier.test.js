// Supplier desk, application tickets and the house stock lock.
// Run: npm test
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
const text = (payload) => JSON.stringify(payload.components.map((c) => c.toJSON()));

test('house stock is a staff-only command, not an option on /supply', () => {
  const supply = defs.find((d) => d.name === 'supply').toJSON();
  const add = supply.options.find((o) => o.name === 'add');
  assert.equal((add.options || []).length, 0);
  const house = defs.find((d) => d.name === 'house').toJSON();
  assert.ok(house.default_member_permissions && house.default_member_permissions !== '0');
});

test('/house add refuses non-staff', async () => {
  const { i, out } = fake('', A);
  await sup.houseCommand(i);
  assert.equal(out.modals.length, 0);
  assert.match(text(out.replies[0]), new RegExp(t('common.no_permission').slice(0, 20)));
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
  db.close();
});
