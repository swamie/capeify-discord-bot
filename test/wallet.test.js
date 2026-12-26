const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-wallet-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const { products, codes, orders, suppliers, trust, db } = require('../src/db');
const commands = require('../src/commands');

const [pid] = products.all().map((p) => p.id);
const staff = { permissions: { has: () => true }, roles: { cache: new Map() } };
const buyer = { permissions: { has: () => false }, roles: { cache: new Map() } };
let seq = 0;

suppliers.setStatus('S', 'approved');
trust.setTrusted('S', true);

function sell(from, cents) {
  codes.add(pid, from, cents, [`WALLET-${++seq}`]);
  const o = orders.reserve(`buyer${seq}`, pid, 1, 'ltc', 30);
  return { total: o.total_cents, codeId: orders.fulfill(o.id).codes[0].id };
}

async function wallet(member = staff) {
  await new Promise((r) => setTimeout(r, 5)); // the stats count sales from before this millisecond
  const replies = [];
  await commands.run({ commandName: 'wallet', user: { id: '9' }, member, options: { getSubcommand: () => null }, reply: async (p) => replies.push(p) });
  assert.equal(replies.length, 1);
  const text = replies[0].components.map((c) => JSON.stringify(c.toJSON ? c.toJSON() : c)).join();
  const cents = (label) => {
    const m = text.match(new RegExp(`${label}\\$(\\d+\\.\\d\\d)`));
    return m && Math.round(Number(m[1]) * 100);
  };
  return {
    text,
    flags: Number(replies[0].flags),
    total: cents('# '),
    cut: cents('Our cut when suppliers sell a cape: \\*\\*'),
    fees: cents('Service fees buyers paid: \\*\\*'),
  };
}

test('/wallet with no sales yet shows zero', async () => {
  const w = await wallet();
  assert.equal(w.total, 0);
  assert.match(w.text, /Staff sales aren't counted\./);
});

test('/wallet is the cut and the fees on supplier sales, and staff sales add nothing', async () => {
  const paid = sell('S', 2000).total + sell('S', 49).total;
  const share = db.prepare('SELECT SUM(amount_cents) s FROM ledger').get().s;
  suppliers.setStatus('T', 'approved');
  suppliers.setStaff('T', true);
  sell('T', 102500);
  sell('house', 500);
  const w = await wallet();
  assert.equal(w.total, paid - share);
  assert.equal(w.cut, 2049 - share);
  assert.equal(w.fees, paid - 2049);
  assert.equal(w.cut + w.fees, w.total);
  assert.match(w.text, /Staff sales aren't counted: 2 codes for \$1030\.00 so far/);
  assert.ok(w.flags & 64, 'only the person who ran it sees it');
});

test('an order with both kinds of code counts only the supplier part of the fee, and a sale keeps what its seller was that day', async () => {
  const before = await wallet();
  codes.add(pid, 'S', 1000, [`WALLET-${++seq}`]);
  codes.add(pid, 'T', 3000, [`WALLET-${++seq}`]);
  const o = orders.reserve('mixed', pid, 2, 'ltc', 30);
  orders.fulfill(o.id);
  const after = await wallet();
  assert.equal(after.cut, before.cut + 100);
  assert.equal(after.fees, before.fees + o.fee_cents / 4);
  suppliers.setStaff('T', false);
  assert.equal((await wallet()).total, after.total);
  suppliers.setStaff('T', true);
});

test('a refunded cape comes back out of the wallet, except the service fee', async () => {
  const before = await wallet();
  const { codeId, total } = sell('S', 1000);
  assert.equal((await wallet()).cut, before.cut + 100);
  trust.clawBack(codeId);
  const after = await wallet();
  assert.equal(after.cut, before.cut);
  assert.equal(after.total, before.total + (total - 1000));
});

test('/wallet is staff only', async () => {
  const w = await wallet(buyer);
  assert.match(w.text, /Staff only/);
  assert.equal(w.total, null);
  const def = commands.defs.map((d) => (d.toJSON ? d.toJSON() : d)).find((d) => d.name === 'wallet');
  assert.ok(def && def.default_member_permissions && def.default_member_permissions !== '0');
});
