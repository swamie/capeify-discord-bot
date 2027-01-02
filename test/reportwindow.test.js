// Reports close 24 hours after delivery, on Discord and on the website.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-reportwindow-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const { products, codes, orders, suppliers, db } = require('../src/db');
const codecheck = require('../src/codecheck');
const shop = require('../src/features/shop');
const vet = require('../src/features/trust');

codecheck.checkOrder = async (id) => ({ good: db.prepare(`SELECT * FROM codes WHERE order_id = ? AND status = 'reserved'`).all(id), bad: [], unknown: [] });
suppliers.setStatus('rw1', 'approved');
const pid = products.all()[0].id;
const client = {
  channels: { fetch: async () => ({ send: async () => ({ id: 'm' }) }) },
  users: { fetch: async () => ({ send: async () => ({}) }) },
};

async function delivered(buyer) {
  codes.add(pid, 'rw1', 1000, [`RW-${buyer}-AAAAA-BBBBB-CCCCC`]);
  const o = orders.reserve(buyer, pid, 1, 'ltc', 30);
  await shop.deliver(client, o.id, { force: true });
  return orders.get(o.id);
}

function press(user, orderId) {
  const said = [];
  const i = {
    user: { id: user },
    customId: `order:problem:${orderId}`,
    reply: async (p) => said.push(JSON.stringify(p.components || p)),
    showModal: async () => said.push('modal'),
  };
  return { i, said };
}

test('a Discord report inside 24 hours still opens the form', async () => {
  const o = await delivered('buyer-fresh');
  const { i, said } = press(o.user_id, o.id);
  await vet.openReport(i, o);
  assert.deepEqual(said, ['modal']);
});

test('a Discord report after 24 hours is refused', async () => {
  const o = await delivered('buyer-late');
  db.prepare('UPDATE orders SET paid_at = ? WHERE id = ?').run(Date.now() - 25 * 3600000, o.id);
  const { i, said } = press(o.user_id, o.id);
  await vet.openReport(i, orders.get(o.id));
  assert.match(said[0], /Reports are only open for 24 hours after delivery/);
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM reports WHERE order_id = ?`).get(o.id).n, 0);
});
