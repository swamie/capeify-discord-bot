// Server-only lookup of the exact codes an order received, for disputes.
// Codes are never shown in Discord to anyone but the buyer, so this is the audit trail.
//   cd /opt/capeify-discord-bot && sudo node scripts/order-codes.js 1042
// Prints to this terminal only. Don't paste the output anywhere public.
require('dotenv').config({ quiet: true });

const id = Number(process.argv[2]);
if (!id) {
  console.log('Usage: node scripts/order-codes.js <order number>');
  process.exit(1);
}
const { db, orders, products, codes } = require('../src/db');

const o = orders.get(id);
if (!o) {
  console.log(`No order #${id}.`);
  process.exit(1);
}
const when = (ms) => (ms ? `${new Date(ms).toISOString().replace('T', ' ').slice(0, 19)} UTC` : '-');
console.log(`Order #${o.id} · ${o.status} · buyer ${o.user_id} · ${o.quantity}x ${orders.capeName(o, 'name')} · $${(o.total_cents / 100).toFixed(2)} ${o.coin}`);
console.log(`Created ${when(o.created_at)} · payment seen ${when(o.pay_seen_at)} · delivered ${when(o.paid_at)}`);
const rows = db.prepare('SELECT * FROM codes WHERE order_id = ? ORDER BY sold_at, id').all(id);
if (!rows.length) console.log('No codes are linked to this order.');
rows.forEach((c, i) => console.log(`${i + 1}. ${codes.reveal(c)}  [${c.status}] ${products.get(c.product_id)?.name || 'cape'} · code #${c.id} · supplier ${c.supplier_id} · sold ${when(c.sold_at)}`));
