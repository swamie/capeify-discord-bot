const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-who-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const { products, codes, suppliers, setting, db } = require('../src/db');
const guild = require('../src/guild');
const commands = require('../src/commands');
const sup = require('../src/features/suppliers');

const PAYER = '9';
guild.PAYERS.clear();
guild.PAYERS.add(PAYER);

const pid = products.all()[0].id;
const other = products.all()[1].id;
const text = (payload) => JSON.stringify(payload.components.map((c) => (c.toJSON ? c.toJSON() : c)));

suppliers.setStatus('111', 'approved');
suppliers.setStatus('222', 'approved');
setting.set('supch.111', 'ticket-111');
codes.add(pid, '111', 1, ['WHO-11111-AAAAA-BBBBB-CCCC1']);
codes.add(pid, '222', 250, ['WHO-22222-AAAAA-BBBBB-CCCC2', 'WHO-22223-AAAAA-BBBBB-CCCC3']);
codes.add(other, '111', 100, ['WHO-11112-AAAAA-BBBBB-CCCC4']);

async function run(user, cape) {
  const replies = [];
  await commands.run({
    commandName: 'who',
    user: { id: user },
    member: { permissions: { has: () => true }, roles: { cache: new Map() } },
    options: { getSubcommand: () => null, getString: () => String(cape) },
    reply: async (p) => replies.push(p),
  });
  return text(replies[0]);
}

test('/who is a cape lookup for the two payout owners', () => {
  const def = commands.defs.map((d) => d.toJSON()).find((d) => d.name === 'who');
  assert.ok(def);
  assert.equal(def.options[0].name, 'cape');
  assert.equal(def.options[0].required, true);
  assert.equal(def.options[0].autocomplete, true);
});

test('/who lists each supplier of that cape with their ticket', async () => {
  const s = await run(PAYER, pid);
  assert.match(s, /Who supplies/);
  assert.match(s, /<@111> <#ticket-111>/);
  assert.match(s, /1 code/);
  assert.match(s, /\$0\.01/);
  assert.match(s, /<@222> · 2 codes · \$2\.50/);
  assert.doesNotMatch(s, /WHO-/);
});

test('/who hides the list from anyone who is not a payout owner', async () => {
  const s = await run('111', pid);
  assert.match(s, /Only the two payout owners/);
  assert.doesNotMatch(s, /<@111>/);
});

test('/who still names the supplier while their only code is in an open order', async () => {
  const { orders } = require('../src/db');
  const o = orders.reserve('buyer-who', pid, 1, 'ltc', 30);
  const s = await run(PAYER, pid);
  orders.release(o.id, 'cancelled');
  assert.match(s, /<@111> <#ticket-111>/);
});

test('/who says so when nobody is listing that cape', async () => {
  const empty = products.all().find((p) => p.id !== pid && p.id !== other).id;
  const s = await run(PAYER, empty);
  assert.match(s, /Nobody is listing this cape/);
});

test('a payout card links the supplier ticket next to their name', () => {
  suppliers.setStatus('111', 'approved');
  db.prepare('UPDATE suppliers SET balance_cents = 2223 WHERE user_id = ?').run('111');
  const payoutId = suppliers.requestPayout('111', 2223, 'usdc', '0xabc');
  const s = text(sup.payoutCard(suppliers.payout(payoutId)).payload());
  assert.match(s, /<@111> <#ticket-111> wants/);
  suppliers.resolvePayout(payoutId, false);
});
