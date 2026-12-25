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
    own: cents('Capes we sold ourselves: \\*\\*'),
  };
}

test('/wallet with no sales yet shows zero', async () => {
  const w = await wallet();
  assert.equal(w.total, 0);
  assert.match(w.text, /from 0 orders\./);
});

test('/wallet is what buyers paid minus what suppliers get, split by where it came from', async () => {
  const paid = sell('S', 2000).total + sell('S', 49).total + sell('house', 500).total;
  const share = db.prepare('SELECT SUM(amount_cents) s FROM ledger').get().s;
  const w = await wallet();
  assert.equal(w.total, paid - share);
  assert.equal(w.cut, 2049 - share);
  assert.equal(w.fees, paid - 2549);
  assert.equal(w.own, 500);
  assert.equal(w.cut + w.fees + w.own, w.total);
  assert.match(w.text, /from 3 orders\./);
  assert.ok(w.flags & 64, 'only the person who ran it sees it');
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
