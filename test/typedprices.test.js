const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-typed-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const { products, codes, suppliers, setting, db } = require('../src/db');
const { parseUsd } = require('../src/ui');
const sup = require('../src/features/suppliers');
const shop = require('../src/features/shop');

const [p1, p2, p3] = products.all().map((p) => p.id);
const S = '801';
suppliers.setStatus(S, 'approved');
setting.set(`suprules.${S}`, Date.now());

test('typed prices: a decimal comma is a decimal, unclear ones are refused', () => {
  const ok = { '3.99': 399, '3,99': 399, '$3,99': 399, '3,99$': 399, ' 3.99 ': 399, '3,5': 350, '.5': 50, ',50': 50, 3: 300, 399: 39900, '1,000': 100000, '1,000.50': 100050, '0.01': 1 };
  for (const [typed, cents] of Object.entries(ok)) assert.equal(parseUsd(typed), cents, typed);
  assert.equal(parseUsd(3.99), 399, 'a number from a slash command');
  for (const typed of ['3 99', '3.9.9', '0,500', '1.000,50', '-3', '1e3', '0x10', 'abc', '', '.', ',']) assert.equal(parseUsd(typed), null, typed);
});

test('a supplier who types 3,99 gets $3.99, and 3 99 is refused', async () => {
  codes.add(p1, S, 1000, ['TYPED-1']);
  const type = async (price) => {
    const replies = [];
    await sup.handle({
      customId: `sup:pm:price`, user: { id: S, username: 's' }, member: { permissions: { has: () => false }, roles: { cache: new Map() } },
      client: { channels: { fetch: async () => null }, users: { fetch: async () => null } },
      fields: { getStringSelectValues: () => [String(p1)], getTextInputValue: () => price },
      reply: async (p) => replies.push(p), update: async (p) => replies.push(p),
    });
    return JSON.stringify(replies[0].components.map((c) => c.toJSON()));
  };
  await type('3,99');
  assert.equal(codes.lowestOf(S, p1), 399);
  assert.match(await type('3 99'), /has to be a number/);
  assert.equal(codes.lowestOf(S, p1), 399, 'price left alone');
});

test('the shop lists capes most expensive first, same price by name, in the text and the menu', async () => {
  db.prepare('DELETE FROM codes').run();
  codes.add(p1, S, 900, ['ORDER-1']);
  codes.add(p2, S, 3800, ['ORDER-2']);
  codes.add(p3, S, 900, ['ORDER-3']);
  const byName = [p1, p3].sort((a, b) => products.get(a).name.localeCompare(products.get(b).name));
  const want = [p2, ...byName];
  const all = JSON.stringify(shop.shopPanel().payload().components.map((c) => c.toJSON()));
  const values = [...all.matchAll(/"value":"(\d+)"/g)].map((m) => Number(m[1]));
  assert.deepEqual(values, want, '$38 is above $9: sorted as numbers');
  const at = want.map((id) => all.indexOf(products.get(id).name));
  assert.ok(at[0] >= 0 && at[0] < at[1] && at[1] < at[2], String(at));
  await new Promise((r) => setTimeout(r, 3500));
  db.close();
});
