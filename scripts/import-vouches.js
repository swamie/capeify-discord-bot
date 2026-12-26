// Copies the old capeify.com site's vouches into the bot's database, so the website can show them. Safe to run again.
//   node scripts/import-vouches.js <old-site.db>          copy the ones that aren't there yet
//   node scripts/import-vouches.js <old-site.db> --dry    only say what would be copied
// The old database is opened read only. Prints counts, never names or comments.
require('dotenv').config({ quiet: true });
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { forWebsite } = require('../src/buyertext');

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const file = args.find((a) => !a.startsWith('--'));
if (!file || !fs.existsSync(file)) {
  console.log('Usage: node scripts/import-vouches.js <old-site.db> [--dry]');
  process.exit(1);
}

const from = new DatabaseSync(file, { readOnly: true });
const rows = from.prepare('SELECT order_id, username, text, created_at FROM reviews ORDER BY created_at, order_id').all();
from.close();

const usable = [];
for (const r of rows) {
  const at = Date.parse(`${String(r.created_at).replace(' ', 'T')}Z`);
  const comment = forWebsite(r.text || '');
  if (r.order_id && comment && at) usable.push({ ref: String(r.order_id), name: String(r.username || '').trim() || null, comment, at });
}

/** What the bot's database already has. A dry run only looks, so it can't be the one to create the table. */
function refsWithoutWriting() {
  const target = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'capeify.db');
  if (!fs.existsSync(target)) return [];
  const db = new DatabaseSync(target, { readOnly: true });
  const has = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'past_vouches'`).get();
  const refs = has ? db.prepare('SELECT ref FROM past_vouches').all().map((r) => r.ref) : [];
  db.close();
  return refs;
}

let added = 0;
if (dry) {
  const have = new Set(refsWithoutWriting());
  added = usable.filter((v) => !have.has(v.ref)).length;
} else {
  const { db, tx } = require('../src/db');
  const ins = db.prepare('INSERT OR IGNORE INTO past_vouches (ref, name, comment, created_at) VALUES (?, ?, ?, ?)');
  added = tx(() => usable.reduce((n, v) => n + Number(ins.run(v.ref, v.name, v.comment, v.at).changes), 0));
}
console.log(`${rows.length} vouches in the old database. ${dry ? 'Would copy' : 'Copied'} ${added}. ${usable.length - added} already here. ${rows.length - usable.length} skipped (no text or no date).`);
