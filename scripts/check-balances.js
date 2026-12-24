// Read-only check: does every supplier's balance equal their released sales minus their payouts?
// Run:  node scripts/check-balances.js [path to capeify.db]
// It opens the database read-only and changes nothing. Exit code 1 if anything doesn't add up.
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const file = process.argv[2] || process.env.DB_PATH || path.join(__dirname, '..', 'data', 'capeify.db');
const db = new DatabaseSync(file, { readOnly: true });
const usd = (c) => `$${(c / 100).toFixed(2)}`;
const one = (sql, ...a) => db.prepare(sql).get(...a);

let problems = 0;
const say = (line) => { problems++; console.log(`MISMATCH  ${line}`); };

for (const s of db.prepare('SELECT user_id, balance_cents FROM suppliers ORDER BY user_id').all()) {
  const released = one(`SELECT COALESCE(SUM(amount_cents), 0) c, COUNT(*) n FROM ledger WHERE supplier_id = ? AND state = 'released'`, s.user_id);
  // A payout holds money out of the balance unless it was refunded or never posted.
  const out = one(`SELECT COALESCE(SUM(amount_cents), 0) c, COUNT(*) n FROM payouts WHERE supplier_id = ?
    AND status != 'failed' AND NOT (status = 'rejected' AND COALESCE(refunded, 0) = 1)`, s.user_id);
  const reversed = one(`SELECT COALESCE(SUM(amount_cents), 0) c, COUNT(*) n FROM ledger WHERE supplier_id = ? AND state = 'reversed'`, s.user_id);
  const expected = released.c - out.c;
  const diff = s.balance_cents - expected;
  const line = `${s.user_id}: balance ${usd(s.balance_cents)}, released sales ${usd(released.c)} (${released.n}), payouts ${usd(out.c)} (${out.n})`;
  if (diff === 0) console.log(`ok        ${line}`);
  // A share taken back after it was released comes out of the balance, and the ledger can't tell that from one taken back while held.
  else if (reversed.n && diff < 0 && -diff <= reversed.c) console.log(`ok*       ${line}; ${usd(-diff)} lower, explained by ${reversed.n} refunded sale(s) worth ${usd(reversed.c)}`);
  else say(`${line}; expected ${usd(expected)}, off by ${usd(diff)}`);
}

const noSale = db.prepare(`SELECT l.id, l.supplier_id, l.code_id FROM ledger l LEFT JOIN sales s ON s.code_id = l.code_id WHERE s.id IS NULL`).all();
for (const r of noSale) say(`ledger row ${r.id} (supplier ${r.supplier_id}, code ${r.code_id}) has no sale record, so its price and cut are unknown`);
const odd = db.prepare(`SELECT s.code_id, s.supplier_id, s.price_cents, s.supplier_cents, s.house_cents, l.amount_cents FROM sales s
  LEFT JOIN ledger l ON l.code_id = s.code_id WHERE s.supplier_id != 'house'
  AND (s.price_cents IS NULL OR s.supplier_cents + s.house_cents != s.price_cents OR l.amount_cents IS NULL OR l.amount_cents != s.supplier_cents)`).all();
for (const r of odd) say(`sale of code ${r.code_id} (supplier ${r.supplier_id}): price ${r.price_cents}, share ${r.supplier_cents}, cut ${r.house_cents}, ledger ${r.amount_cents} don't agree`);

console.log(problems ? `\n${problems} thing(s) don't add up. Nothing was changed.` : '\nEvery balance adds up. Nothing was changed.');
process.exit(problems ? 1 : 0);
