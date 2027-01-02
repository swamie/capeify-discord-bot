// SQLite storage (built into Node 22+, no install needed).
// Hides only Node's "SQLite is experimental" notice. Every other warning still prints.
process.removeAllListeners('warning');
process.on('warning', (w) => { if (!(w.name === 'ExperimentalWarning' && /sqlite/i.test(w.message))) console.warn(w.stack || `${w.name}: ${w.message}`); });
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const config = require('../config.json');
const { buyerFee, supplierShare } = require('./fees');
const cards = require('./payments/cards');
const { forWebsite } = require('./buyertext');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'capeify.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, emoji TEXT DEFAULT '',
  description TEXT DEFAULT '', active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS suppliers (
  user_id TEXT PRIMARY KEY, status TEXT NOT NULL, created_at INTEGER NOT NULL,
  balance_cents INTEGER DEFAULT 0, sold_count INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL REFERENCES products(id),
  supplier_id TEXT NOT NULL, price_cents INTEGER NOT NULL, code_enc TEXT NOT NULL,
  code_hash TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'available',
  order_id INTEGER, created_at INTEGER NOT NULL, sold_at INTEGER);
CREATE INDEX IF NOT EXISTS codes_pick ON codes(product_id, status, price_cents, id);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, product_id INTEGER NOT NULL,
  quantity INTEGER NOT NULL, total_cents INTEGER NOT NULL, coin TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', provider TEXT, payment_id TEXT, pay_address TEXT,
  pay_amount TEXT, pay_url TEXT, channel_id TEXT, message_id TEXT, created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL, paid_at INTEGER, vouched INTEGER DEFAULT 0, last_status TEXT);
CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT, supplier_id TEXT NOT NULL, order_id INTEGER NOT NULL,
  code_id INTEGER NOT NULL, amount_cents INTEGER NOT NULL, release_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'held');
CREATE TABLE IF NOT EXISTS payouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, supplier_id TEXT NOT NULL, amount_cents INTEGER NOT NULL,
  coin TEXT NOT NULL, address TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'requested',
  created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS vouches (
  number INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER, user_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL, comment TEXT, message_id TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS customers (
  user_id TEXT PRIMARY KEY, spent_cents INTEGER DEFAULT 0, orders INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, user_id TEXT NOT NULL,
  channel_id TEXT, data TEXT, status TEXT DEFAULT 'open', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS service_vouches (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, service TEXT NOT NULL,
  channel_id TEXT, ticket_id INTEGER, vouched INTEGER DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS giveaways (
  id INTEGER PRIMARY KEY AUTOINCREMENT, channel_id TEXT, message_id TEXT, prize TEXT NOT NULL,
  winners INTEGER NOT NULL, host_id TEXT, ends_at INTEGER NOT NULL, ended INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS giveaway_entries (
  giveaway_id INTEGER NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (giveaway_id, user_id));
`);

// Seed default products on first run.
if (db.prepare('SELECT COUNT(*) c FROM products').get().c === 0) {
  const ins = db.prepare('INSERT INTO products (name, emoji, description) VALUES (?, ?, ?)');
  for (const p of config.defaultProducts || []) ins.run(p.name, p.emoji || '', p.description || '');
}

const now = () => Date.now();

let txDepth = 0;
/** Runs fn in one transaction. Nested calls join the outer transaction. */
function tx(fn) {
  if (txDepth > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  txDepth++;
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  } finally {
    txDepth--;
  }
}

/** Returns true if the column is new. */
function addColumn(sql) {
  try { db.exec(sql); return true; } catch (e) {
    if (!/duplicate column name/i.test(e.message)) throw e;
    return false;
  }
}

// ---------- code encryption (codes are stored encrypted) ----------
function key() {
  const k = process.env.CODE_SECRET;
  if (!k || k.length < 16) throw new Error('Set CODE_SECRET in .env (any long random string).');
  return crypto.createHash('sha256').update(k).digest();
}
function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}
function decrypt(blob) {
  const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}
const hashCode = (code) => crypto.createHmac('sha256', key()).update(code.trim().toUpperCase()).digest('hex');

// ---------- settings ----------
// Added after v0.1: lets staff freeze one supplier's money.
addColumn('ALTER TABLE suppliers ADD COLUMN frozen INTEGER DEFAULT 0');
// Added for fake listing protection.
for (const sql of ['ALTER TABLE products ADD COLUMN check_name TEXT', 'ALTER TABLE suppliers ADD COLUMN trusted INTEGER DEFAULT 0', 'ALTER TABLE suppliers ADD COLUMN strikes INTEGER DEFAULT 0', 'ALTER TABLE codes ADD COLUMN review_id INTEGER', 'ALTER TABLE orders ADD COLUMN pay_seen_at INTEGER',
  // Website store (src/store): where the order came from, a hash of the buyer's private link, a hash of their IP.
  'ALTER TABLE orders ADD COLUMN fee_cents INTEGER DEFAULT 0', 'ALTER TABLE orders ADD COLUMN fee_discount INTEGER DEFAULT 0', 'ALTER TABLE payouts ADD COLUMN coin_units TEXT', 'ALTER TABLE payouts ADD COLUMN approved_at INTEGER', 'ALTER TABLE payouts ADD COLUMN approved_by TEXT', 'ALTER TABLE payouts ADD COLUMN tx TEXT', 'ALTER TABLE payouts ADD COLUMN msg TEXT', 'ALTER TABLE payouts ADD COLUMN resolved_at INTEGER', "ALTER TABLE orders ADD COLUMN source TEXT DEFAULT 'discord'", 'ALTER TABLE orders ADD COLUMN web_token_hash TEXT', 'ALTER TABLE orders ADD COLUMN web_ip_hash TEXT', 'ALTER TABLE orders ADD COLUMN web_email TEXT', 'ALTER TABLE orders ADD COLUMN web_token_enc TEXT',
  'ALTER TABLE codes ADD COLUMN pull_on_release INTEGER DEFAULT 0',
  'ALTER TABLE codes ADD COLUMN pending_price_cents INTEGER']) {
  addColumn(sql);
}
// told_at: when the buyer got their codes (DM or Reveal button). Orders delivered before this column existed count as told.
if (addColumn('ALTER TABLE orders ADD COLUMN told_at INTEGER')) db.exec(`UPDATE orders SET told_at = COALESCE(paid_at, created_at) WHERE status = 'delivered'`);
const countOldVouchButtonsAsAsked = () => db.exec(`UPDATE orders SET vouch_asked_at = told_at WHERE status = 'delivered' AND told_at IS NOT NULL`);
if (addColumn('ALTER TABLE orders ADD COLUMN vouch_asked_at INTEGER')) countOldVouchButtonsAsAsked();
addColumn('ALTER TABLE orders ADD COLUMN ticket_closed INTEGER DEFAULT 0');
addColumn('ALTER TABLE orders ADD COLUMN items TEXT'); // see orders.items
addColumn('ALTER TABLE orders ADD COLUMN ended_at INTEGER');
// The payment's transaction and when the chain confirmed it, so a slow order can be explained afterwards.
addColumn('ALTER TABLE orders ADD COLUMN pay_tx TEXT');
addColumn('ALTER TABLE orders ADD COLUMN pay_confirmed_at INTEGER');
addColumn('ALTER TABLE giveaways ADD COLUMN tag_only INTEGER DEFAULT 0');
// card_v 2: the posted vouch card no longer shows what the buyer paid.
addColumn('ALTER TABLE vouches ADD COLUMN card_v INTEGER DEFAULT 1');
// Shown on the website, which can't look a Discord name up while someone waits for a page.
addColumn('ALTER TABLE vouches ADD COLUMN name TEXT');
// Typed service/item text (eg from /order vouch), shown on the website instead of deriving from a cape order.
addColumn('ALTER TABLE vouches ADD COLUMN item TEXT');
// Staff-typed service for a cape order's buyer vouch, shown instead of the cape name.
addColumn('ALTER TABLE orders ADD COLUMN vouch_item TEXT');
// When a website buyer last asked staff for help.
addColumn('ALTER TABLE orders ADD COLUMN web_problem_at INTEGER');
// Set when a bad code was refunded instead of replaced.
addColumn('ALTER TABLE codes ADD COLUMN refund_owed INTEGER DEFAULT 0');
// The automatic post for a buyer who never vouched: '' while it is being sent, then its message id.
addColumn('ALTER TABLE orders ADD COLUMN auto_vouch TEXT');
addColumn('ALTER TABLE customers ADD COLUMN role_given INTEGER DEFAULT 0');
// Sales by staff are not Capeify's earnings. staff is kept in step with Discord; each sale remembers what it was that day.
addColumn('ALTER TABLE suppliers ADD COLUMN staff INTEGER DEFAULT 0');
addColumn('ALTER TABLE orders ADD COLUMN staff_fee_cents INTEGER DEFAULT 0');
// Vouches from before this bot (scripts/import-vouches.js).
db.exec('CREATE TABLE IF NOT EXISTS past_vouches (ref TEXT PRIMARY KEY, name TEXT, comment TEXT NOT NULL, created_at INTEGER NOT NULL)');
if (addColumn('ALTER TABLE payouts ADD COLUMN refunded INTEGER DEFAULT 0')) db.exec(`UPDATE payouts SET refunded = 1 WHERE status = 'rejected'`);
db.exec(`
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT, supplier_id TEXT NOT NULL, product_id INTEGER NOT NULL, price_cents INTEGER NOT NULL,
  count INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, code_n INTEGER NOT NULL, code_id INTEGER, supplier_id TEXT,
  user_id TEXT NOT NULL, reason TEXT NOT NULL, note TEXT, status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL);`);
for (const sql of ['ALTER TABLE reviews ADD COLUMN unchecked INTEGER DEFAULT 0', 'ALTER TABLE reviews ADD COLUMN recheck_at INTEGER',
  'ALTER TABLE reviews ADD COLUMN recheck_tries INTEGER DEFAULT 0', 'ALTER TABLE reviews ADD COLUMN card TEXT']) addColumn(sql);
// 0 until the report's card is in Discord. Without its card nobody can settle it and the supplier stays blocked.
addColumn('ALTER TABLE reports ADD COLUMN carded INTEGER DEFAULT 1');
db.exec(`
CREATE TABLE IF NOT EXISTS strike_log (id INTEGER PRIMARY KEY AUTOINCREMENT, supplier_id TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS payout_addresses (supplier_id TEXT NOT NULL, coin TEXT NOT NULL, address TEXT NOT NULL, PRIMARY KEY (supplier_id, coin));`);
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS orders_web_token ON orders(web_token_hash) WHERE web_token_hash IS NOT NULL`);

// One code, one buyer. The website and Discord share this database, and these triggers make the database itself
// refuse a double sale, whatever code path tries it:
//  - a code can only become reserved if it is on the shelf (or already held by that same order)
//  - a code can only be sold to the order that holds it (or straight off the shelf, for staff replacements)
//  - a sold code can never move to another order
db.exec(`
CREATE TRIGGER IF NOT EXISTS codes_guard_reserve BEFORE UPDATE OF status, order_id ON codes
WHEN NEW.status = 'reserved' AND NOT (OLD.status = 'available' OR (OLD.status = 'reserved' AND OLD.order_id IS NEW.order_id))
BEGIN SELECT RAISE(ABORT, 'code is not available'); END;
CREATE TRIGGER IF NOT EXISTS codes_guard_sell BEFORE UPDATE OF status, order_id ON codes
WHEN NEW.status = 'sold' AND NOT (OLD.status = 'available' OR (OLD.status IN ('reserved', 'sold') AND OLD.order_id IS NEW.order_id))
BEGIN SELECT RAISE(ABORT, 'code is held by another order'); END;
CREATE TRIGGER IF NOT EXISTS codes_guard_sold BEFORE UPDATE OF order_id ON codes
WHEN OLD.status IN ('sold', 'bad') AND OLD.order_id IS NOT NULL AND NEW.order_id IS NOT OLD.order_id
BEGIN SELECT RAISE(ABORT, 'sold code cannot move'); END;`);

const setting = {
  get: (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null,
  set: (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v == null ? null : String(v)),
};

// ---------- the shop's own switches (/shop) ----------
const shopSwitch = {
  /** Paused: no new orders, no codes going out, no withdrawals, and suppliers can't change their listings. */
  paused: () => setting.get('shop.paused') === '1',
  setPaused: (on) => setting.set('shop.paused', on ? '1' : null),
  /** When an order that gets its payment details now runs out. The time spent checking its codes before that doesn't count. */
  holdUntil: () => now() + shopSwitch.holdMinutes() * 60000,
  /** How long an unpaid order holds its codes. */
  holdMinutes: () => Number(setting.get('shop.hold_minutes')) || config.shop.reserveMinutes,
  setHoldMinutes: (minutes) => setting.set('shop.hold_minutes', String(minutes)),
};

// ---------- products & stock ----------
const products = {
  all: () => db.prepare('SELECT * FROM products WHERE active = 1 ORDER BY id').all(),
  get: (id) => db.prepare('SELECT * FROM products WHERE id = ?').get(id),
  add: (name, emoji, description) => db.prepare('INSERT INTO products (name, emoji, description) VALUES (?, ?, ?)').run(name, emoji || '', description || '').lastInsertRowid,
  setActive: (id, active) => db.prepare('UPDATE products SET active = ? WHERE id = ?').run(active ? 1 : 0, id),
  /** Products with stock count and cheapest price. */
  stock: () =>
    db.prepare(`SELECT p.*, COUNT(c.id) AS stock, MIN(c.price_cents) AS min_price
      FROM products p LEFT JOIN codes c ON c.product_id = p.id AND c.status = 'available'
      WHERE p.active = 1 GROUP BY p.id ORDER BY p.id`).all(),
  /** The order capes are listed in, in Discord and on the website: most expensive first, then by name, sold out last. */
  shelfOrder: (a, b) => (b.stock > 0) - (a.stock > 0) || b.min_price - a.min_price || a.name.localeCompare(b.name),
  /** The N cheapest available prices (cheapest first, oldest first on ties). */
  cheapest: (productId, n, excludeSupplier = null) =>
    db.prepare(`SELECT id, price_cents, supplier_id FROM codes WHERE product_id = ? AND status = 'available' AND supplier_id != ?
      ORDER BY price_cents ASC, id ASC LIMIT ?`).all(productId, excludeSupplier || '', n),
};

// ---------- codes ----------
const codes = {
  /** Adds codes; returns { added, skipped }. */
  /** status 'review' keeps codes off the shelf until staff approve the listing (reviewId). */
  add(productId, supplierId, priceCents, list, status = 'available', reviewId = null) {
    let added = 0;
    let skipped = 0;
    const ins = db.prepare(`INSERT OR IGNORE INTO codes (product_id, supplier_id, price_cents, code_enc, code_hash, created_at, status, review_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    tx(() => {
      for (const raw of list) {
        const code = raw.trim();
        if (!code) continue;
        const r = ins.run(productId, supplierId, priceCents, encrypt(code), hashCode(code), now(), status, reviewId);
        if (r.changes) added++;
        else skipped++;
      }
    });
    return { added, skipped };
  },
  listingsFor: (supplierId) =>
    db.prepare(`SELECT p.name AS product, c.product_id, c.price_cents, COUNT(*) AS count FROM codes c
      JOIN products p ON p.id = c.product_id WHERE c.supplier_id = ? AND c.status = 'available'
      GROUP BY c.product_id, c.price_cents ORDER BY p.name, c.price_cents`).all(supplierId),
  listedByProduct: (productId) =>
    db.prepare(`SELECT supplier_id, price_cents, COUNT(*) AS count FROM codes
      WHERE product_id = ? AND status IN ('available', 'reserved')
      GROUP BY supplier_id, price_cents ORDER BY price_cents, supplier_id`).all(productId),
  reprice: (supplierId, productId, priceCents) => tx(() => {
    db.prepare(`UPDATE codes SET pending_price_cents = ? WHERE supplier_id = ? AND product_id = ? AND status = 'reserved'`).run(priceCents, supplierId, productId);
    db.prepare(`UPDATE codes SET price_cents = ? WHERE supplier_id = ? AND product_id = ? AND status = 'review'`).run(priceCents, supplierId, productId);
    db.prepare(`UPDATE reviews SET price_cents = ? WHERE supplier_id = ? AND product_id = ? AND status = 'open'`).run(priceCents, supplierId, productId);
    return db.prepare(`UPDATE codes SET price_cents = ?, pending_price_cents = NULL WHERE supplier_id = ? AND product_id = ? AND status = 'available'`).run(priceCents, supplierId, productId).changes;
  }),
  pull: (supplierId, productId) => tx(() => {
    db.prepare(`UPDATE codes SET pull_on_release = 1 WHERE supplier_id = ? AND product_id = ? AND status = 'reserved'`).run(supplierId, productId);
    return db.prepare(`UPDATE codes SET status = 'removed' WHERE supplier_id = ? AND product_id = ? AND status IN ('available', 'review')`).run(supplierId, productId).changes;
  }),
  reservedFor: (supplierId, productId) =>
    db.prepare(`SELECT COUNT(*) n FROM codes WHERE supplier_id = ? AND product_id = ? AND status = 'reserved'`).get(supplierId, productId).n,
  lowestOf: (supplierId, productId) =>
    db.prepare(`SELECT MIN(price_cents) m FROM codes WHERE supplier_id = ? AND product_id = ? AND status = 'available'`).get(supplierId, productId).m ?? null,
  lowestOthers: (supplierId, productId) =>
    db.prepare(`SELECT MIN(price_cents) m FROM codes WHERE supplier_id != ? AND product_id = ? AND status = 'available'`).get(supplierId, productId).m ?? null,
  availableFor: (supplierId, productId, limit = 120) =>
    db.prepare(`SELECT * FROM codes WHERE supplier_id = ? AND product_id = ? AND status = 'available' ORDER BY id LIMIT ?`).all(supplierId, productId, limit),
  pullIds(supplierId, ids) {
    const st = db.prepare(`UPDATE codes SET status = 'removed' WHERE id = ? AND supplier_id = ? AND status = 'available'`);
    return tx(() => ids.reduce((n, id) => n + st.run(id, supplierId).changes, 0));
  },
  /** An order's codes in the order the buyer sees them. A replacement goes last, so the other numbers never move. */
  forOrder: (orderId) => db.prepare('SELECT * FROM codes WHERE order_id = ? ORDER BY sold_at, id').all(orderId),
  reveal: (row) => decrypt(row.code_enc),
  /** A bad code the buyer gets money back for instead of a new code. Their order page says so. */
  oweRefund: (id) => db.prepare('UPDATE codes SET refund_owed = 1 WHERE id = ?').run(id),
  /** The stored row for a code, if it's ever been listed. */
  find: (code) => db.prepare('SELECT * FROM codes WHERE code_hash = ?').get(hashCode(code)),
  /** Deletes a code record so it can be listed again. Never touches a code in an open order or one a buyer was sold. */
  forget: (id) => db.prepare(`DELETE FROM codes WHERE id = ? AND status != 'reserved' AND status != 'sold' AND sold_at IS NULL`).run(id).changes,
};

// ---------- orders ----------
const STALE = Object.freeze({ stale: true });
// House stock counts like a supplier's: its sale value is money Capeify gives up.
const sharesOf = (rows) => rows.reduce((s, c) => s + supplierShare(c.price_cents), 0);
const wouldOverpay = (rows, order) => sharesOf(rows) > order.total_cents;
const reservedOf = (orderId) => db.prepare(`SELECT id, product_id, price_cents, supplier_id FROM codes WHERE order_id = ? AND status = 'reserved'`).all(orderId);
/** The cheapest codes for a list of { productId, quantity }, or null if any cape is short. */
function cheapestOf(items, userId) {
  const picks = [];
  for (const i of items) {
    const some = products.cheapest(i.productId, i.quantity, userId);
    if (some.length < i.quantity) return null;
    picks.push(...some);
  }
  return picks;
}
const orders = {
  /** The capes in an order. A website cart with several capes lists them in the items column; product_id is then only the first one. */
  items: (o) => (o.items ? JSON.parse(o.items) : [{ productId: o.product_id, quantity: o.quantity }]),
  /** What an order is for, to go after its quantity: "Home Cape", or "mixed capes (2x Home Cape, 1x Copper Cape)". field: label (with its emoji) or name. */
  capeName(o, field = 'label', items = orders.items(o)) {
    const name = (i) => products.get(i.productId)?.[field] || 'cape';
    return items.length === 1 ? name(items[0]) : `mixed capes (${items.map((i) => `${i.quantity}x ${name(i)}`).join(', ')})`;
  },
  /** The cheapest codes on the shelf that would fill this order, or null. */
  cheapestFor: (o) => cheapestOf(orders.items(o), o.user_id),
  get: (id) => db.prepare('SELECT * FROM orders WHERE id = ?').get(id),
  byChannel: (channelId) => db.prepare('SELECT * FROM orders WHERE channel_id = ?').get(channelId),
  /** Pending orders that never got a ticket channel, created before `before`. */
  halfOpened: (before) => db.prepare(`SELECT * FROM orders WHERE status = 'pending' AND channel_id IS NULL
    AND COALESCE(source, 'discord') = 'discord' AND created_at < ?`).all(before),
  byWebToken: (hash) => db.prepare('SELECT * FROM orders WHERE web_token_hash = ?').get(hash),
  /**
   * What unpaid website orders take up, from one visitor (their IP hash) or from everyone:
   * orders and codes held right now, and in the last 24 hours the orders that ended unpaid and the ones that messaged staff.
   */
  webUnpaid: (ipHash = null) => db.prepare(`SELECT COALESCE(SUM(held), 0) open, COALESCE(SUM(held * quantity), 0) codes,
      COALESCE(SUM(status IN ('expired', 'cancelled') AND pay_seen_at IS NULL AND created_at > @day), 0) ended,
      COALESCE(SUM(status != 'delivered' AND pay_seen_at IS NULL AND web_problem_at > @day), 0) messages
    FROM (SELECT *, status = 'pending' AND (pay_seen_at IS NULL OR last_status = 'partial') AS held FROM orders
      WHERE source = 'web' AND (@ip IS NULL OR web_ip_hash = @ip))`).get({ '@day': now() - 24 * 3600000, '@ip': ipHash }),
  openFor: (userId) => db.prepare(`SELECT * FROM orders WHERE user_id = ? AND status = 'pending'`).get(userId),
  update: (id, fields) => {
    const keys = Object.keys(fields);
    db.prepare(`UPDATE orders SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), id);
  },
  /** Reserves the cheapest N codes and creates the order. Returns order or null if not enough stock. */
  reserve: (userId, productId, qty, coin, holdMinutes, extra = {}) => orders.reserveItems(userId, [{ productId, quantity: qty }], coin, holdMinutes, extra),
  /** The same for several capes at once ([{ productId, quantity }], each cape once): all of them or none, with one service fee. */
  /** extra: { feeDiscount } (percent off the service fee, unused now), plus { source, webTokenHash, webIpHash, maxTotalCents } for website orders. maxTotalCents: null if the price went up. */
  reserveItems(userId, items, coin, holdMinutes, extra = {}) {
    return tx(() => {
      if (shopSwitch.paused()) return null;
      if (db.prepare(`SELECT 1 FROM orders WHERE user_id = ? AND status = 'pending'`).get(userId)) return null;
      const picks = cheapestOf(items, userId);
      if (!picks) return null;
      const sub = picks.reduce((s, c) => s + c.price_cents, 0);
      const fee = buyerFee(sub, extra.feeDiscount || 0);
      const total = sub + fee;
      if (extra.maxTotalCents != null && total > extra.maxTotalCents) return { priceChanged: true, total_cents: total };
      const t = now();
      const id = db.prepare(`INSERT INTO orders (user_id, product_id, quantity, total_cents, fee_cents, fee_discount, coin, created_at, expires_at, source, web_token_hash, web_ip_hash, items)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(userId, items[0].productId, picks.length, total, fee, extra.feeDiscount || 0, coin, t, t + holdMinutes * 60000,
        extra.source || 'discord', extra.webTokenHash || null, extra.webIpHash || null, items.length > 1 ? JSON.stringify(items) : null).lastInsertRowid;
      const upd = db.prepare(`UPDATE codes SET status = 'reserved', order_id = ? WHERE id = ? AND status = 'available'`);
      for (const p of picks) if (!upd.run(id, p.id).changes) throw new Error('race');
      return orders.get(id);
    });
  },
  /** Reserves codes and credit atomically in one transaction for a full-credit order. */
  reserveCreditOrder(userId, productId, qty, holdMinutes, extra = {}) {
    return tx(() => {
      if (shopSwitch.paused()) return { error: 'paused' };
      if (db.prepare(`SELECT 1 FROM orders WHERE user_id = ? AND status = 'pending'`).get(userId)) return { error: 'open_order' };
      const picks = cheapestOf([{ productId, quantity: qty }], userId);
      if (!picks) return { error: 'no_stock' };
      if (picks.some((c) => c.supplier_id === userId)) return { error: 'self_buy' };
      const sub = picks.reduce((s, c) => s + c.price_cents, 0);
      const fee = buyerFee(sub, extra.feeDiscount || 0);
      const total = sub + fee;
      if (extra.maxTotalCents != null && total > extra.maxTotalCents) return { priceChanged: true, total_cents: total };
      const t = now();
      const id = db.prepare(`INSERT INTO orders (user_id, product_id, quantity, total_cents, fee_cents, fee_discount, coin, created_at, expires_at, source, credit_cents, crypto_cents, credit_state, credit_has_giftcard)
        VALUES (?, ?, ?, ?, ?, ?, 'credit', ?, ?, 'discord', ?, 0, 'reserved', 0)`).run(userId, productId, picks.length, total, fee, extra.feeDiscount || 0, t, t + holdMinutes * 60000, total).lastInsertRowid;
      const upd = db.prepare(`UPDATE codes SET status = 'reserved', order_id = ? WHERE id = ? AND status = 'available'`);
      for (const p of picks) if (!upd.run(id, p.id).changes) throw new Error('race');
      const creditLedger = require('./credit/ledger');
      const res = creditLedger.reserveForOrder({ txKey: `order-reserve:${id}`, userId, orderId: id, amountCents: total });
      if (!res.ok) throw Object.assign(new Error(res.error || 'credit_reserve_failed'), { creditError: res });
      db.prepare('UPDATE orders SET credit_has_giftcard = ? WHERE id = ?').run(res.hasGiftcard ? 1 : 0, id);
      return { order: orders.get(id), hasGiftcard: res.hasGiftcard };
    });
  },
  /** Reserves codes and partial credit atomically for a credit + crypto split order. */
  reserveSplitOrder(userId, productId, qty, coinId, creditCents, holdMinutes, extra = {}) {
    return tx(() => {
      if (shopSwitch.paused()) return { error: 'paused' };
      if (db.prepare(`SELECT 1 FROM orders WHERE user_id = ? AND status = 'pending'`).get(userId)) return { error: 'open_order' };
      const picks = cheapestOf([{ productId, quantity: qty }], userId);
      if (!picks) return { error: 'no_stock' };
      if (picks.some((c) => c.supplier_id === userId)) return { error: 'self_buy' };
      const sub = picks.reduce((s, c) => s + c.price_cents, 0);
      const fee = buyerFee(sub, extra.feeDiscount || 0);
      const total = sub + fee;
      if (extra.maxTotalCents != null && total > extra.maxTotalCents) return { priceChanged: true, total_cents: total };
      if (!Number.isSafeInteger(creditCents) || creditCents <= 0 || creditCents >= total) return { error: 'bad_split' };
      const cryptoCents = total - creditCents;
      const t = now();
      const id = db.prepare(`INSERT INTO orders (user_id, product_id, quantity, total_cents, fee_cents, fee_discount, coin, created_at, expires_at, source, credit_cents, crypto_cents, credit_state, credit_has_giftcard)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'discord', ?, ?, 'reserved', 0)`).run(userId, productId, picks.length, total, fee, extra.feeDiscount || 0, coinId, t, t + holdMinutes * 60000, creditCents, cryptoCents).lastInsertRowid;
      const upd = db.prepare(`UPDATE codes SET status = 'reserved', order_id = ? WHERE id = ? AND status = 'available'`);
      for (const p of picks) if (!upd.run(id, p.id).changes) throw new Error('race');
      const creditLedger = require('./credit/ledger');
      const res = creditLedger.reserveForOrder({ txKey: `order-reserve:${id}`, userId, orderId: id, amountCents: creditCents });
      if (!res.ok) throw Object.assign(new Error(res.error || 'credit_reserve_failed'), { creditError: res });
      db.prepare('UPDATE orders SET credit_has_giftcard = ? WHERE id = ?').run(res.hasGiftcard ? 1 : 0, id);
      return { order: orders.get(id), hasGiftcard: res.hasGiftcard };
    });
  },
  release(id, status, { unpaid = false } = {}) {
    return tx(() => {
      const ended = db.prepare(`UPDATE orders SET status = ? WHERE id = ? AND status = 'pending'
        ${unpaid ? "AND pay_seen_at IS NULL AND COALESCE(last_status, '') != 'check_hold'" : ''}`).run(status, id).changes;
      if (!ended) return false;
      db.prepare('UPDATE orders SET ended_at = ? WHERE id = ?').run(now(), id);
      db.prepare(`UPDATE codes SET order_id = NULL, pull_on_release = 0, price_cents = COALESCE(pending_price_cents, price_cents), pending_price_cents = NULL, status = CASE
          WHEN pull_on_release = 1 THEN 'removed'
          WHEN (SELECT s.status FROM suppliers s WHERE s.user_id = codes.supplier_id) IN ('banned', 'removed') THEN 'removed'
          ELSE 'available' END
        WHERE order_id = ? AND status = 'reserved'`).run(id);
      const rel = orders.get(id);
      if (rel && rel.credit_cents > 0 && rel.credit_state === 'reserved') {
        const creditLedger = require('./credit/ledger');
        creditLedger.releaseOrder({ txKey: `order-release:${id}`, userId: rel.user_id, orderId: id, note: `Order #${id} ${status}` });
        db.prepare(`UPDATE orders SET credit_state = 'released' WHERE id = ?`).run(id);
      }
      return true;
    });
  },
  /** Re-reserve fresh codes for an order whose hold expired but which got paid late. */
  rereserve(id) {
    return tx(() => {
      const o = orders.get(id);
      if (!o || !['expired', 'cancelled', 'paid_no_stock'].includes(o.status) || reservedOf(id).length) return false;
      if ((o.credit_cents || 0) > 0) return false; // never reuse credit that was already released
      const picks = orders.cheapestFor(o);
      if (!picks) return false;
      if (wouldOverpay(picks, o)) return false;
      const upd = db.prepare(`UPDATE codes SET status = 'reserved', order_id = ? WHERE id = ? AND status = 'available'`);
      for (const p of picks) if (!upd.run(id, p.id).changes) throw new Error('race');
      db.prepare(`UPDATE orders SET status = 'pending' WHERE id = ?`).run(id);
      return true;
    });
  },
  /**
   * Takes a reserved code off sale ('bad' or 'removed') and reserves the next cheapest one in its place.
   * reprice: true before payment (order total follows the new code up to maxTotalCents if set), false after (buyer paid what they paid).
   * Returns the replacement code id, { priceChanged, total_cents } if it exceeds maxTotalCents, or null if there's no stock left.
   */
  swapBad(id, codeId, reprice, status = 'bad', maxTotalCents = null) {
    return tx(() => {
      const o = orders.get(id);
      if (!o || o.status !== 'pending') return STALE;
      if (!db.prepare(`UPDATE codes SET status = ? WHERE id = ? AND order_id = ? AND status = 'reserved'`).run(status, codeId, id).changes) return STALE;
      const next = products.cheapest(db.prepare('SELECT product_id FROM codes WHERE id = ?').get(codeId).product_id, 1, o.user_id)[0];
      if (!next) return null;
      if (!reprice && wouldOverpay([...reservedOf(id), next], o)) return null;
      if (reprice && maxTotalCents != null) {
        const sub = reservedOf(id).reduce((s, c) => s + c.price_cents, 0) + next.price_cents;
        const nextTotal = sub + buyerFee(sub, o.fee_discount || 0);
        if (nextTotal > maxTotalCents) return { priceChanged: true, total_cents: nextTotal };
      }
      if (!db.prepare(`UPDATE codes SET status = 'reserved', order_id = ? WHERE id = ? AND status = 'available'`).run(id, next.id).changes) throw new Error('race');
      if (reprice) {
        const sub = db.prepare(`SELECT COALESCE(SUM(price_cents),0) s FROM codes WHERE order_id = ? AND status = 'reserved'`).get(id).s;
        const fee = buyerFee(sub, o.fee_discount || 0);
        const nextTotal = sub + fee;
        db.prepare('UPDATE orders SET total_cents = ?, fee_cents = ? WHERE id = ?').run(nextTotal, fee, id);
        if ((o.credit_cents || 0) > 0 && o.credit_state === 'reserved') {
          const creditLedger = require('./credit/ledger');
          const nextCredit = o.coin === 'credit' || !(o.crypto_cents > 0) ? nextTotal : Math.min(o.credit_cents, nextTotal);
          const nextCrypto = nextTotal - nextCredit;
          if (nextCredit < o.credit_cents) {
            const shrunk = creditLedger.shrinkReservation({ txKey: `order-reprice:${id}:${nextCredit}`, userId: o.user_id, orderId: id, newAmountCents: nextCredit });
            if (!shrunk.ok) throw new Error(shrunk.error || 'credit_reprice_failed');
          } else if (nextCredit > o.credit_cents) {
            const extra = creditLedger.reserveForOrder({ txKey: `order-reprice-more:${id}:${nextCredit}`, userId: o.user_id, orderId: id, amountCents: nextCredit - o.credit_cents });
            if (!extra.ok) throw new Error(extra.error || 'credit_reprice_failed');
          }
          db.prepare('UPDATE orders SET credit_cents = ?, crypto_cents = ? WHERE id = ?').run(nextCredit, nextCrypto, id);
        }
      }
      return next.id;
    });
  },
  topUp(id) {
    return tx(() => {
      const o = orders.get(id);
      if (!o || o.status !== 'pending') return false;
      const have = reservedOf(id);
      const missing = orders.items(o)
        .map((i) => ({ ...i, quantity: i.quantity - have.filter((c) => c.product_id === i.productId).length }))
        .filter((i) => i.quantity > 0);
      if (!missing.length) return true;
      const picks = cheapestOf(missing, o.user_id);
      if (!picks || wouldOverpay([...have, ...picks], o)) return false;
      const upd = db.prepare(`UPDATE codes SET status = 'reserved', order_id = ? WHERE id = ? AND status = 'available'`);
      for (const p of picks) if (!upd.run(id, p.id).changes) throw new Error('race');
      return true;
    });
  },
  /** Marks paid, sells codes, books supplier shares. Returns { order, codes, shares } or null if already done. */
  fulfill(id) {
    return tx(() => {
      const o = orders.get(id);
      if (!o || o.status === 'delivered') return null;
      const rows = db.prepare(`SELECT * FROM codes WHERE order_id = ? AND status = 'reserved' ORDER BY id`).all(id);
      if (orders.items(o).some((i) => rows.filter((c) => c.product_id === i.productId).length < i.quantity)) return { order: o, codes: rows, short: true };
      let hasGiftcardCredit = Boolean(o.credit_has_giftcard);
      if ((o.credit_cents || 0) > 0) {
        if (rows.some((c) => c.supplier_id === o.user_id)) return { order: o, codes: rows, selfBuy: true };
        if (o.credit_state === 'released') return { order: o, codes: rows, creditReleased: true };
        if (o.credit_state !== 'captured') {
          const creditLedger = require('./credit/ledger');
          const cap = creditLedger.captureOrder({ txKey: `order-capture:${id}`, userId: o.user_id, orderId: id, amountCents: o.credit_cents });
          if (!cap.ok) return { order: o, codes: rows, creditFailed: true };
          hasGiftcardCredit = hasGiftcardCredit || Boolean(cap.hasGiftcard);
          db.prepare(`UPDATE orders SET credit_state = 'captured', credit_has_giftcard = ? WHERE id = ?`).run(hasGiftcardCredit ? 1 : 0, id);
        }
      }
      const t = now();
      const shares = [];
      for (const c of rows) {
        db.prepare(`UPDATE codes SET status = 'sold', sold_at = ?, pending_price_cents = NULL WHERE id = ?`).run(t, c.id);
        if (c.supplier_id !== 'house') {
          const share = supplierShare(c.price_cents);
          const hold = trust.saleHoldHours(c.supplier_id, o.coin, hasGiftcardCredit);
          const immediate = hold <= 0 && !funds.blocked(c.supplier_id);
          db.prepare(`INSERT INTO ledger (supplier_id, order_id, code_id, amount_cents, release_at, state) VALUES (?, ?, ?, ?, ?, ?)`).run(c.supplier_id, id, c.id, share, t + hold * 3600000, immediate ? 'released' : cards.isCard(o.coin) && setting.get(`fundshold.${id}`) ? 'frozen' : 'held');
          if (immediate) db.prepare('UPDATE suppliers SET balance_cents = balance_cents + ?, sold_count = sold_count + 1 WHERE user_id = ?').run(share, c.supplier_id);
          else db.prepare('UPDATE suppliers SET sold_count = sold_count + 1 WHERE user_id = ?').run(c.supplier_id);
          shares.push({ supplierId: c.supplier_id, productId: c.product_id, price: c.price_cents, share, hold, immediate, card: cards.isCard(o.coin) || hasGiftcardCredit });
          sales.record({ ...c, sold_at: t }, o, share);
        } else sales.record({ ...c, sold_at: t }, o, 0);
      }
      db.prepare(`UPDATE orders SET status = 'delivered', paid_at = ? WHERE id = ?`).run(t, id);
      sales.splitFee(id);
      db.prepare(`INSERT INTO customers (user_id, spent_cents, orders) VALUES (?, ?, 1)
        ON CONFLICT(user_id) DO UPDATE SET spent_cents = spent_cents + excluded.spent_cents, orders = orders + 1`).run(o.user_id, o.total_cents);
      return { order: orders.get(id), codes: rows, shares };
    });
  },
  watchable: () =>
    db.prepare(`SELECT * FROM orders WHERE payment_id IS NOT NULL AND (status = 'pending'
      OR (status = 'expired' AND created_at > ?)
      OR (status = 'cancelled' AND pay_seen_at IS NULL AND created_at > ?))`).all(now() - 24 * 3600000, now() - 24 * 3600000),
  markTold: (id) => db.prepare('UPDATE orders SET told_at = ? WHERE id = ? AND told_at IS NULL').run(now(), id),
  claimVouchAsk: (id) => db.prepare(`UPDATE orders SET vouch_asked_at = ? WHERE id = ? AND vouch_asked_at IS NULL
    AND status = 'delivered' AND COALESCE(vouched, 0) = 0`).run(now(), id).changes > 0,
  /** Orders with no vouch whose buyer got their codes between the two times, with at least one good code and nothing reported and waiting. */
  unvouched: (from, to) => db.prepare(`SELECT o.*, (SELECT COUNT(*) FROM codes c WHERE c.order_id = o.id AND c.status = 'sold') good FROM orders o
    WHERE o.status = 'delivered' AND COALESCE(o.vouched, 0) = 0 AND o.auto_vouch IS NULL
      AND CASE o.source WHEN 'web' THEN o.paid_at ELSE o.told_at END BETWEEN ? AND ? AND good > 0
      AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.order_id = o.id AND r.status IN ('open', 'handling')) ORDER BY o.id`).all(from, to),
  claimAutoVouch: (id) => db.prepare(`UPDATE orders SET auto_vouch = '' WHERE id = ? AND auto_vouch IS NULL AND COALESCE(vouched, 0) = 0`).run(id).changes > 0,
  setAutoVouch: (id, messageId) => db.prepare('UPDATE orders SET auto_vouch = ? WHERE id = ?').run(messageId, id),
  releaseVouchAsk: (id) => db.prepare('UPDATE orders SET vouch_asked_at = NULL WHERE id = ?').run(id),
  /** Asked staff for help already: once while the order is open, and once more after its codes went out. */
  problemSent: (o) => Boolean(o.web_problem_at) && (o.status !== 'delivered' || o.web_problem_at >= o.paid_at),
  claimProblem: (id) => tx(() => {
    if (orders.problemSent(orders.get(id))) return false;
    db.prepare('UPDATE orders SET web_problem_at = ? WHERE id = ?').run(now(), id);
    return true;
  }),
  releaseProblem: (o) => db.prepare('UPDATE orders SET web_problem_at = ? WHERE id = ?').run(o.web_problem_at ?? null, o.id),
  /** Delivered Discord orders whose buyer never got the codes (the bot stopped, or Discord refused both ways). */
  untold: () => db.prepare(`SELECT * FROM orders WHERE status = 'delivered' AND told_at IS NULL AND COALESCE(source, 'discord') = 'discord' ORDER BY id`).all(),
  /** Orders that ended with no payment seen, whose ticket is still there. */
  deadTickets: (before) => db.prepare(`SELECT * FROM orders WHERE status IN ('expired', 'cancelled') AND pay_seen_at IS NULL
    AND channel_id IS NOT NULL AND COALESCE(ticket_closed, 0) = 0 AND COALESCE(ended_at, expires_at) < ? ORDER BY id`).all(before),
  // Once a payment is seen (or a paid order is held for staff) the timer stops: those never expire on their own.
  expired: () => db.prepare(`SELECT * FROM orders WHERE status = 'pending' AND expires_at < ?
    AND pay_seen_at IS NULL AND COALESCE(last_status, '') != 'check_hold'`).all(now()),
  /** Full-credit orders whose ticket opened but delivery never finished. */
  unfinishedCredit: () => db.prepare(`SELECT * FROM orders WHERE status = 'pending' AND credit_state = 'reserved'
    AND COALESCE(crypto_cents, 0) = 0 AND channel_id IS NOT NULL`).all(),
};

// ---------- suppliers, ledger, payouts ----------
const suppliers = {
  get: (id) => db.prepare('SELECT * FROM suppliers WHERE user_id = ?').get(id),
  /** Listed by a staff member, or on the dashboard as house stock. */
  isStaff: (id) => id === 'house' || Boolean(suppliers.get(id)?.staff),
  setStaff: (id, on) => db.prepare('UPDATE suppliers SET staff = ? WHERE user_id = ?').run(on ? 1 : 0, id),
  /** Everyone who sells or has sold. */
  sellers: () => db.prepare(`SELECT user_id FROM suppliers WHERE status = 'approved' OR user_id IN (SELECT supplier_id FROM sales)`).all().map((r) => r.user_id),
  setStatus: (id, status) =>
    db.prepare(`INSERT INTO suppliers (user_id, status, created_at) VALUES (?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET status = excluded.status`).run(id, status, now()),
  openPayouts: (id) => db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(amount_cents),0) s FROM payouts WHERE supplier_id = ? AND status IN ('requested', 'approved')`).get(id),
  pendingCents: (id) => db.prepare(`SELECT COALESCE(SUM(amount_cents),0) s FROM ledger WHERE supplier_id = ? AND state IN ('held', 'frozen')`).get(id).s,
  releaseMatured() {
    return tx(() => {
      if (funds.paused()) return [];
      const rows = db.prepare(`SELECT l.* FROM ledger l JOIN suppliers s ON s.user_id = l.supplier_id
        WHERE l.state = 'held' AND l.release_at <= ? AND COALESCE(s.frozen, 0) = 0
          AND (@ok OR NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = l.order_id AND o.coin = 'card'))`).all({ '@ok': cards.watched(setting.get('cards.watched')) ? 1 : 0 }, now());
      for (const r of rows) {
        db.prepare(`UPDATE ledger SET state = 'released' WHERE id = ?`).run(r.id);
        db.prepare('UPDATE suppliers SET balance_cents = balance_cents + ? WHERE user_id = ?').run(r.amount_cents, r.supplier_id);
      }
      return [...new Set(rows.map((r) => r.supplier_id))];
    });
  },
  /** Claws back a held share for a bad code. Returns true if it was still held. */
  reverseCode(codeId) {
    return tx(() => {
      db.prepare(`UPDATE codes SET status = 'bad' WHERE id = ?`).run(codeId);
      sales.markBad(codeId);
      const r = db.prepare(`UPDATE ledger SET state = 'reversed' WHERE code_id = ? AND state IN ('held', 'frozen')`).run(codeId);
      return r.changes > 0;
    });
  },
  requestPayout(id, cents, coin, address) {
    return tx(() => {
      const s = suppliers.get(id);
      if (!s || cents <= 0 || s.balance_cents < cents) return null;
      db.prepare('UPDATE suppliers SET balance_cents = balance_cents - ? WHERE user_id = ?').run(cents, id);
      const pid = db.prepare(`INSERT INTO payouts (supplier_id, amount_cents, coin, address, created_at) VALUES (?, ?, ?, ?, ?)`).run(id, cents, coin, address, now()).lastInsertRowid;
      payoutMath.record(pid, payoutMath.quote(id, cents));
      return pid;
    });
  },
  /**
   * Takes creditCents + cryptoCents from available supplier earnings in one BEGIN IMMEDIATE transaction.
   * Mints creditCents straight into the user's Capeify Credit wallet (source: 'supplier_payout')
   * and creates a normal 'requested' crypto payout row for cryptoCents (if > 0).
   */
  requestCreditPayout(id, creditCents, cryptoCents, coin, address, txKey) {
    return tx(() => {
      const creditConfig = require('./credit/config');
      const creditLedger = require('./credit/ledger');
      // Idempotency check via credit_tx before touching supplier earnings
      const existing = db.prepare('SELECT result_json FROM credit_tx WHERE tx_key = ?').get(txKey);
      if (existing) return { ...JSON.parse(existing.result_json || '{}'), ok: true, idempotent: true };
      if (funds.blocked(id)) return { ok: false, error: 'blocked' };
      if (funds.payoutStop(id)) return { ok: false, error: funds.payoutStop(id) };
      const s = suppliers.get(id);
      if (!s) return { ok: false, error: 'not_supplier' };
      const minConv = creditConfig.supplierConversionMinCents();
      const maxConv = creditConfig.supplierConversionMaxCents();
      if (!Number.isSafeInteger(creditCents) || creditCents < minConv || creditCents > maxConv) {
        return { ok: false, error: 'bad_credit_amount', minCents: minConv, maxCents: maxConv };
      }
      if (!Number.isSafeInteger(cryptoCents) || cryptoCents < 0) return { ok: false, error: 'bad_crypto_amount' };
      const minCryptoPayout = Math.round((config.shop.minPayoutUsd || 10) * 100);
      if (cryptoCents > 0 && cryptoCents < minCryptoPayout) {
        return { ok: false, error: 'crypto_below_min', minCents: minCryptoPayout };
      }
      if (cryptoCents > 0 && (!coin || !address)) return { ok: false, error: 'missing_wallet' };
      const totalCents = creditCents + cryptoCents;
      if (s.balance_cents < totalCents) {
        return { ok: false, error: 'insufficient_earnings', availableCents: s.balance_cents };
      }

      const t = now();
      db.prepare('UPDATE suppliers SET balance_cents = balance_cents - ? WHERE user_id = ?').run(totalCents, id);
      const creditPid = db.prepare(`INSERT INTO payouts (supplier_id, amount_cents, coin, address, status, created_at, resolved_at)
        VALUES (?, ?, 'credit', 'capeify-credit', 'paid', ?, ?)`).run(id, creditCents, t, t).lastInsertRowid;
      payoutMath.record(creditPid, payoutMath.quote(id, creditCents));

      const minted = creditLedger.mint({
        txKey,
        userId: id,
        amountCents: creditCents,
        source: 'supplier_payout',
        refType: 'supplier_conversion',
        refId: String(creditPid),
        actorId: id,
        note: `Supplier earnings conversion (payout #${creditPid})`,
      });
      if (!minted.ok) throw Object.assign(new Error(minted.error || 'mint_failed'), { creditError: minted });

      let cryptoPid = null;
      if (cryptoCents > 0) {
        cryptoPid = db.prepare(`INSERT INTO payouts (supplier_id, amount_cents, coin, address, created_at)
          VALUES (?, ?, ?, ?, ?)`).run(id, cryptoCents, coin, address, t).lastInsertRowid;
        payoutMath.record(cryptoPid, payoutMath.quote(id, cryptoCents));
      }
      return {
        ok: true,
        idempotent: false,
        creditPid,
        cryptoPid,
        creditCents,
        cryptoCents,
        earningsLeftCents: s.balance_cents - totalCents,
        creditBalanceCents: minted.balanceCents,
      };
    });
  },
  payout: (pid) => db.prepare('SELECT * FROM payouts WHERE id = ?').get(pid),
  addresses: (id) => db.prepare('SELECT coin, address FROM payout_addresses WHERE supplier_id = ? ORDER BY coin').all(id),
  setAddress: (id, coin, address) => (address
    ? db.prepare(`INSERT INTO payout_addresses (supplier_id, coin, address) VALUES (?, ?, ?)
      ON CONFLICT(supplier_id, coin) DO UPDATE SET address = excluded.address`).run(id, coin, address)
    : db.prepare('DELETE FROM payout_addresses WHERE supplier_id = ? AND coin = ?').run(id, coin)),
  soldTotals: (id) => db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(c.price_cents),0) gross, COALESCE(SUM(l.amount_cents),0) earned
    FROM ledger l JOIN codes c ON c.id = l.code_id WHERE l.supplier_id = ? AND l.state != 'reversed'`).get(id),
  recentSales: (id, n = 10) => db.prepare(`SELECT l.order_id, l.amount_cents, l.state, l.release_at, c.product_id, c.price_cents, c.sold_at
    FROM ledger l JOIN codes c ON c.id = l.code_id WHERE l.supplier_id = ? ORDER BY l.id DESC LIMIT ?`).all(id, n),
  liveCounts: (id) => db.prepare(`SELECT COALESCE(SUM(status = 'available'),0) available, COALESCE(SUM(status = 'review'),0) review,
      COALESCE(SUM(status = 'reserved'),0) reserved
    FROM codes WHERE supplier_id = ? AND status IN ('available', 'review', 'reserved')`).get(id),
  deskSignatures: () => db.prepare(`SELECT s.user_id, s.balance_cents || ':' || COALESCE(SUM(c.status = 'available'),0) || ':' || COALESCE(SUM(c.status = 'review'),0)
      || ':' || COALESCE(SUM(c.status = 'reserved'),0) || ':' || COALESCE(SUM(c.status = 'sold'),0) || ':' || COALESCE(MIN(CASE WHEN c.status = 'available' THEN c.price_cents END),0) sig
    FROM suppliers s LEFT JOIN codes c ON c.supplier_id = s.user_id WHERE s.status = 'approved' GROUP BY s.user_id`).all(),
  /** Suppliers who were selling first and no longer are, because byId now sells at `cents`. Nobody if a cheaper or older equal code still goes first. */
  undercut: (productId, cents, byId) => db.prepare(`SELECT supplier_id, MIN(price_cents) price FROM codes
    WHERE product_id = @pid AND status = 'available' AND supplier_id NOT IN (@by, 'house')
      AND NOT EXISTS (SELECT 1 FROM codes f WHERE f.product_id = @pid AND f.status = 'available' AND (f.price_cents < @cents OR (f.price_cents = @cents AND f.supplier_id != @by)))
    GROUP BY supplier_id HAVING MIN(price_cents) > @cents`).all({ '@pid': productId, '@by': byId, '@cents': cents }),
  market: (id) => db.prepare(`SELECT p.id, p.name,
      (SELECT COUNT(*) FROM codes c WHERE c.product_id = p.id AND c.status = 'available') listed,
      (SELECT MIN(price_cents) FROM codes c WHERE c.product_id = p.id AND c.status = 'available') lowest,
      (SELECT COUNT(*) FROM codes c WHERE c.product_id = p.id AND c.status = 'available' AND c.supplier_id = ?) mine,
      (SELECT MIN(price_cents) FROM codes c WHERE c.product_id = p.id AND c.status = 'available' AND c.supplier_id = ?) my_lowest,
      (SELECT COUNT(*) FROM codes c WHERE c.product_id = p.id AND c.status = 'sold' AND c.sold_at > ?) sold_week
    FROM products p WHERE p.active = 1 ORDER BY p.id`).all(id, id, now() - 7 * 86400000),
  approvePayout(pid, units, by) {
    return db.prepare(`UPDATE payouts SET status = 'approved', coin_units = ?, approved_at = COALESCE(approved_at, ?), approved_by = ? WHERE id = ? AND status IN ('requested', 'approved') AND tx IS NULL`)
      .run(String(units), now(), by, pid).changes > 0;
  },
  setPayoutTx: (pid, txid) => db.prepare(`UPDATE payouts SET tx = ? WHERE id = ? AND status = 'approved'`).run(txid, pid),
  setPayoutMsg: (pid, loc) => db.prepare('UPDATE payouts SET msg = ? WHERE id = ?').run(loc, pid),
  approvedPayouts: () => db.prepare(`SELECT * FROM payouts WHERE status = 'approved' ORDER BY id`).all(),
  resolvePayout(pid, paid, txid = null, { refund = true } = {}) {
    return tx(() => {
      const p = suppliers.payout(pid);
      if (!p || !['requested', 'approved'].includes(p.status)) return null;
      if (!paid && p.tx) return null;
      const shouldRefund = !paid && (refund || p.status === 'requested');
      db.prepare('UPDATE payouts SET status = ?, tx = COALESCE(?, tx), resolved_at = ?, refunded = ? WHERE id = ?').run(paid ? 'paid' : 'rejected', txid, now(), shouldRefund ? 1 : 0, pid);
      if (shouldRefund) db.prepare('UPDATE suppliers SET balance_cents = balance_cents + ? WHERE user_id = ?').run(p.amount_cents, p.supplier_id);
      return suppliers.payout(pid);
    });
  },
  markRejectedPaid(pid, txid = null) {
    return tx(() => {
      const p = suppliers.payout(pid);
      if (!p || p.status !== 'rejected' || p.refunded) return null;
      if (!db.prepare(`UPDATE payouts SET status = 'paid', tx = COALESCE(?, tx), resolved_at = ? WHERE id = ? AND status = 'rejected' AND COALESCE(refunded, 0) = 0`).run(txid, now(), pid).changes) return null;
      return suppliers.payout(pid);
    });
  },
  refundRejectedPayout(pid) {
    return tx(() => {
      const p = suppliers.payout(pid);
      if (!p || p.status !== 'rejected' || p.refunded) return null;
      if (!db.prepare(`UPDATE payouts SET refunded = 1 WHERE id = ? AND status = 'rejected' AND COALESCE(refunded, 0) = 0`).run(pid).changes) return null;
      db.prepare('UPDATE suppliers SET balance_cents = balance_cents + ? WHERE user_id = ?').run(p.amount_cents, p.supplier_id);
      return suppliers.payout(pid);
    });
  },
};

// ---------- staff money controls ----------
const funds = {
  /** Global pause: nothing moves into balances and no payouts can be requested or marked paid. */
  paused: () => shopSwitch.paused() || setting.get('funds.paused') === '1',
  /** What opens payouts again. */
  resumeWith: () => (shopSwitch.paused() ? '/shop resume' : '/funds resume'),
  setPaused: (on) => setting.set('funds.paused', on ? '1' : '0'),
  /** Whether rejecting an approved payout refunds supplier balance automatically ('auto') or requires a separate manual step ('manual'). */
  payoutRefundMode: () => setting.get('funds.payout_refund') || (config.shop.payoutAutoRefund ? 'auto' : 'manual'),
  setPayoutRefundMode: (mode) => setting.set('funds.payout_refund', mode === 'auto' ? 'auto' : 'manual'),
  /** Is this supplier's money blocked, either by the global pause or a freeze on them? */
  blocked: (supplierId) => funds.paused() || Boolean(suppliers.get(supplierId)?.frozen),
  /** Why a supplier can't be paid right now: 'report' (a buyer's report is open), 'owes' (their balance is below zero) or null. */
  payoutStop: (id) => (trust.openReports(id) ? 'report' : (suppliers.get(id)?.balance_cents || 0) < 0 ? 'owes' : null),
  freezeSupplier: (id, on) => db.prepare('UPDATE suppliers SET frozen = ? WHERE user_id = ?').run(on ? 1 : 0, id).changes > 0,
  /** Freezes the supplier money from one order that is still on its 24h hold. Returns { frozen, cents }. */
  holdOrder(orderId) {
    return tx(() => {
      const cents = db.prepare(`SELECT COALESCE(SUM(amount_cents),0) s FROM ledger WHERE order_id = ? AND state = 'held'`).get(orderId).s;
      const n = db.prepare(`UPDATE ledger SET state = 'frozen' WHERE order_id = ? AND state = 'held'`).run(orderId).changes;
      return { frozen: n, cents };
    });
  },
  releaseOrder: (orderId) => {
    setting.set(`fundshold.${orderId}`, null);
    setting.set(`cardgone.${orderId}`, null); // staff say the money of this card order is fine after all
    return db.prepare(`UPDATE ledger SET state = 'held' WHERE order_id = ? AND state = 'frozen'`).run(orderId).changes;
  },
  markStaffHold: (orderId) => setting.set(`fundshold.${orderId}`, '1'),
  releaseAfterReport: (orderId) => {
    if (setting.get(`fundshold.${orderId}`)) return 0;
    return db.prepare(`UPDATE ledger SET state = 'held' WHERE order_id = ? AND state = 'frozen'
      AND code_id NOT IN (SELECT code_id FROM reports WHERE order_id = ? AND status IN ('open', 'handling') AND code_id IS NOT NULL)`).run(orderId, orderId).changes;
  },
  frozenForOrder: (orderId) => db.prepare(`SELECT COUNT(*) n FROM ledger WHERE order_id = ? AND state = 'frozen'`).get(orderId).n,
  releasedForOrder: (orderId) => db.prepare(`SELECT COUNT(*) n FROM ledger WHERE order_id = ? AND state = 'released'`).get(orderId).n,
  summary: () => ({
    paused: funds.paused(),
    heldCents: db.prepare(`SELECT COALESCE(SUM(amount_cents),0) s FROM ledger WHERE state = 'held'`).get().s,
    frozenOrders: db.prepare(`SELECT order_id, SUM(amount_cents) cents FROM ledger WHERE state = 'frozen' GROUP BY order_id ORDER BY order_id`).all(),
    frozenSuppliers: db.prepare(`SELECT user_id, balance_cents FROM suppliers WHERE frozen = 1`).all(),
    openPayouts: db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(amount_cents),0) s FROM payouts WHERE status IN ('requested', 'approved')`).get(),
  }),
};

// ---------- supplier trust, listing reviews, reports ----------
const TR = config.trust || {};
// A sale is clean once the buyer's time to report it is over and nothing is reported.
const CLEAN = `l.state = 'released' AND COALESCE((SELECT c.sold_at FROM codes c WHERE c.id = l.code_id), l.release_at) <= ?`;
const cleanBefore = () => now() - (TR.reportWindowHours || 24) * 3600000;
const trust = {
  openReports: (id) => db.prepare(`SELECT COUNT(*) n FROM reports WHERE supplier_id = ? AND status IN ('open', 'handling')`).get(id).n,
  isTrusted: (id) => id === 'house' || Boolean(suppliers.get(id)?.trusted),
  /** New suppliers' money waits longer, so a buyer has time to find out the cape is wrong. */
  holdHours: (id) => (trust.isTrusted(id) ? config.shop.supplierHoldHours : Math.max(TR.newSupplierHoldHours || 0, config.shop.supplierHoldHours)),
  /** The hold on one sale. Card and gift-card-credit sales wait longer (supplierHoldDays). */
  saleHoldHours: (id, coin, hasGiftcardCredit = false) => Math.max(trust.holdHours(id), cards.isCard(coin) || hasGiftcardCredit ? cards.holdHours() : 0),
  /** Codes a supplier has on the shelf, waiting for review, or in someone's open order. */
  liveCount: (id) => db.prepare(`SELECT COUNT(*) n FROM codes WHERE supplier_id = ? AND status IN ('available', 'review', 'reserved')`).get(id).n,
  cleanSales: (id) => db.prepare(`SELECT COUNT(*) n FROM ledger l WHERE l.supplier_id = ? AND ${CLEAN}`).get(id, cleanBefore()).n,
  strikesSince: (id, ms) => db.prepare('SELECT COUNT(*) n FROM strike_log WHERE supplier_id = ? AND created_at > ?').get(id, now() - ms).n,
  setTrusted: (id, on) => db.prepare('UPDATE suppliers SET trusted = ? WHERE user_id = ?').run(on ? 1 : 0, id).changes > 0,
  lockUntrusted: (id, on) => setting.set(`untrusted.${id}`, on ? '1' : null),
  /** Trusts suppliers with enough clean sales, no strikes and no open report. Returns their ids. */
  promote() {
    const need = TR.trustedAfterSales || 0;
    if (!need) return [];
    const rows = db.prepare(`SELECT s.user_id FROM suppliers s WHERE s.status = 'approved' AND COALESCE(s.trusted, 0) = 0 AND COALESCE(s.strikes, 0) = 0
      AND (SELECT COUNT(*) FROM ledger l WHERE l.supplier_id = s.user_id AND ${CLEAN}) >= ?
      AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.supplier_id = s.user_id AND r.status IN ('open', 'handling'))
      AND NOT EXISTS (SELECT 1 FROM settings x WHERE x.key = 'untrusted.' || s.user_id AND x.value = '1')`).all(cleanBefore(), need);
    for (const r of rows) trust.setTrusted(r.user_id, true);
    return rows.map((r) => r.user_id);
  },
  openReview: (supplierId, productId, priceCents) =>
    db.prepare('INSERT INTO reviews (supplier_id, product_id, price_cents, count, created_at) VALUES (?, ?, ?, 0, ?)').run(supplierId, productId, priceCents, now()).lastInsertRowid,
  review: (id) => db.prepare('SELECT * FROM reviews WHERE id = ?').get(id),
  setReviewCount: (id, n) => db.prepare('UPDATE reviews SET count = ? WHERE id = ?').run(n, id),
  dropReview: (id) => db.prepare('DELETE FROM reviews WHERE id = ?').run(id),
  markUnchecked: (id, at, card) => db.prepare('UPDATE reviews SET unchecked = 1, recheck_at = ?, recheck_tries = 0, card = ? WHERE id = ?').run(at, card, id),
  dueRechecks: (t = now()) => db.prepare(`SELECT * FROM reviews WHERE status = 'open' AND unchecked = 1 AND recheck_at <= ? ORDER BY recheck_at`).all(t),
  setRecheck: (id, fields) => db.prepare(`UPDATE reviews SET ${Object.keys(fields).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(fields), id),
  /** Approve puts the codes on the shelf, reject pulls them. Returns the review, or null if already handled. */
  decideReview(id, ok) {
    return tx(() => {
      const r = trust.review(id);
      if (!r || r.status !== 'open') return null;
      db.prepare('UPDATE reviews SET status = ? WHERE id = ?').run(ok ? 'approved' : 'rejected', id);
      const moved = db.prepare(`UPDATE codes SET status = ? WHERE review_id = ? AND status = 'review'`).run(ok ? 'available' : 'removed', id).changes;
      return { ...r, moved };
    });
  },
  /** Adds a strike. Bans at config.trust.strikesToBan: pulls their codes and freezes their money. Returns { strikes, banned, pulled }. */
  strike(id) {
    return tx(() => {
      db.prepare('UPDATE suppliers SET strikes = COALESCE(strikes, 0) + 1, trusted = 0 WHERE user_id = ?').run(id);
      db.prepare('INSERT INTO strike_log (supplier_id, created_at) VALUES (?, ?)').run(id, now());
      const strikes = suppliers.get(id)?.strikes || 0;
      if (strikes < (TR.strikesToBan || 2)) return { strikes, banned: false, pulled: 0 };
      return { strikes, banned: true, pulled: trust.ban(id) };
    });
  },
  /** After a strike: takes the supplier's live listings off sale and puts them back into staff review. Returns new review ids. */
  requeue(id) {
    return tx(() => {
      const groups = db.prepare(`SELECT product_id, price_cents, COUNT(*) n FROM codes WHERE supplier_id = ? AND status = 'available' GROUP BY product_id, price_cents`).all(id);
      return groups.map((g) => {
        const rid = trust.openReview(id, g.product_id, g.price_cents);
        trust.setReviewCount(rid, g.n);
        db.prepare(`UPDATE codes SET status = 'review', review_id = ? WHERE supplier_id = ? AND product_id = ? AND price_cents = ? AND status = 'available'`).run(rid, id, g.product_id, g.price_cents);
        return rid;
      });
    });
  },
  pullCodes: (id) => tx(() => {
    db.prepare(`UPDATE reviews SET status = 'rejected' WHERE supplier_id = ? AND status = 'open'`).run(id);
    db.prepare(`UPDATE codes SET pull_on_release = 1 WHERE supplier_id = ? AND status = 'reserved'`).run(id);
    return db.prepare(`UPDATE codes SET status = 'removed' WHERE supplier_id = ? AND status IN ('available', 'review')`).run(id).changes;
  }),
  ban(id) {
    db.prepare(`UPDATE suppliers SET status = 'banned', trusted = 0, frozen = 1 WHERE user_id = ?`).run(id);
    db.prepare(`UPDATE codes SET pull_on_release = 1 WHERE supplier_id = ? AND status = 'reserved'`).run(id);
    db.prepare(`UPDATE reviews SET status = 'rejected' WHERE supplier_id = ? AND status = 'open'`).run(id);
    return db.prepare(`UPDATE codes SET status = 'removed' WHERE supplier_id = ? AND status IN ('available', 'review')`).run(id).changes;
  },
  addReport: (r) =>
    db.prepare('INSERT INTO reports (order_id, code_n, code_id, supplier_id, user_id, reason, note, created_at, carded) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)')
      .run(r.orderId, r.codeN, r.codeId, r.supplierId, r.userId, r.reason, r.note || '', now()).lastInsertRowid,
  report: (id) => db.prepare('SELECT * FROM reports WHERE id = ?').get(id),
  reportCarded: (id) => db.prepare('UPDATE reports SET carded = 1 WHERE id = ?').run(id),
  uncarded: (before) => db.prepare(`SELECT * FROM reports WHERE status = 'open' AND carded = 0 AND created_at < ? ORDER BY id`).all(before),
  closeReport: (id, status) => db.prepare(`UPDATE reports SET status = ? WHERE id = ? AND status = 'open'`).run(status, id).changes > 0,
  claimReport: (id) => db.prepare(`UPDATE reports SET status = 'handling' WHERE id = ? AND status = 'open'`).run(id).changes > 0,
  reopenReport: (id) => db.prepare(`UPDATE reports SET status = 'open' WHERE id = ? AND status = 'handling'`).run(id).changes > 0,
  /** Reports the bot was in the middle of when it stopped. */
  halfReports: () => db.prepare(`SELECT * FROM reports WHERE status = 'handling' ORDER BY id`).all(),
  /** Forgets reports nobody was told about. */
  dropReports: (ids) => tx(() => { for (const id of ids) db.prepare(`DELETE FROM reports WHERE id = ? AND status = 'open'`).run(id); }),
  finishReport: (id, status) => db.prepare(`UPDATE reports SET status = ? WHERE id = ? AND status = 'handling'`).run(status, id),
  /** Takes a bad code's supplier share back: from the hold if it's still there, otherwise out of their balance (it can go negative). */
  clawBack(codeId) {
    return tx(() => {
      sales.markBad(codeId);
      const l = db.prepare(`SELECT * FROM ledger WHERE code_id = ? AND state IN ('held', 'frozen', 'released')`).get(codeId);
      if (!l) return { cents: 0, from: 'none' };
      db.prepare(`UPDATE ledger SET state = 'reversed' WHERE id = ?`).run(l.id);
      if (l.state === 'released') db.prepare('UPDATE suppliers SET balance_cents = balance_cents - ? WHERE user_id = ?').run(l.amount_cents, l.supplier_id);
      return { cents: l.amount_cents, from: l.state === 'released' ? 'balance' : 'hold' };
    });
  },
};

db.exec(`CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT, sold_at INTEGER NOT NULL, order_id INTEGER NOT NULL, code_id INTEGER NOT NULL UNIQUE,
  product_id INTEGER, product TEXT, supplier_id TEXT, buyer_id TEXT, price_cents INTEGER NOT NULL, supplier_cents INTEGER NOT NULL,
  house_cents INTEGER NOT NULL, coin TEXT, source TEXT, replacement INTEGER DEFAULT 0, bad INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS sales_time ON sales (sold_at);`);
if (addColumn('ALTER TABLE sales ADD COLUMN staff INTEGER DEFAULT 0')) db.exec(`UPDATE sales SET staff = 1 WHERE supplier_id = 'house'`);
db.exec(`INSERT OR IGNORE INTO sales (sold_at, order_id, code_id, product_id, product, supplier_id, buyer_id, price_cents, supplier_cents, house_cents, coin, source, bad)
  SELECT c.sold_at, c.order_id, c.id, c.product_id, p.name, c.supplier_id, o.user_id, c.price_cents, COALESCE(l.amount_cents, 0),
    c.price_cents - COALESCE(l.amount_cents, 0), o.coin, COALESCE(o.source, 'discord'), CASE WHEN c.status = 'bad' OR l.state = 'reversed' THEN 1 ELSE 0 END
  FROM codes c JOIN orders o ON o.id = c.order_id LEFT JOIN products p ON p.id = c.product_id LEFT JOIN ledger l ON l.code_id = c.id
  WHERE c.sold_at IS NOT NULL AND c.status IN ('sold', 'bad')`);

const sales = {
  record(code, order, supplierCents, replacement = false) {
    const p = db.prepare('SELECT name FROM products WHERE id = ?').get(code.product_id);
    db.prepare(`INSERT OR IGNORE INTO sales (sold_at, order_id, code_id, product_id, product, supplier_id, buyer_id, price_cents, supplier_cents, house_cents, coin, source, replacement, staff)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(code.sold_at || now(), order.id, code.id, code.product_id, p?.name || null, code.supplier_id,
      order.user_id, code.price_cents, supplierCents, code.price_cents - supplierCents, order.coin, order.source || 'discord', replacement ? 1 : 0, suppliers.isStaff(code.supplier_id) ? 1 : 0);
  },
  /** The part of an order's service fee that belongs to staff sales, by price. An order with no good code left keeps what it had. */
  splitFee: (orderId) => db.prepare(`UPDATE orders SET staff_fee_cents = COALESCE((SELECT ROUND(orders.fee_cents * 1.0 * SUM(CASE WHEN staff THEN price_cents ELSE 0 END) / SUM(price_cents))
    FROM sales WHERE order_id = orders.id AND bad = 0), staff_fee_cents) WHERE id = ?`).run(orderId),
  /** Sales from before sellers were marked as staff, sorted by who is staff now. */
  markPastStaff: () => tx(() => {
    db.exec('UPDATE sales SET staff = 1 WHERE supplier_id IN (SELECT user_id FROM suppliers WHERE staff = 1)');
    for (const { id } of db.prepare('SELECT DISTINCT order_id id FROM sales WHERE staff = 1').all()) sales.splitFee(id);
  }),
  markBad(codeId) {
    const s = db.prepare('UPDATE sales SET bad = 1 WHERE code_id = ? RETURNING order_id').get(codeId);
    if (s) sales.splitFee(s.order_id);
  },
  /** codes.house and orders.fees are Capeify's earnings, so they leave staff sales out. Everything else counts every sale. */
  stats(from, to = now()) {
    const w = 'sold_at >= ? AND sold_at < ?';
    const r = [from, to];
    const ow = `status = 'delivered' AND paid_at >= ? AND paid_at < ?`;
    return {
      from, to,
      codes: db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(price_cents),0) gross, COALESCE(SUM(supplier_cents),0) suppliers, COALESCE(SUM(CASE WHEN staff THEN 0 ELSE house_cents END),0) house,
        COUNT(DISTINCT buyer_id) buyers FROM sales WHERE ${w} AND bad = 0`).get(...r),
      staff: db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(price_cents),0) gross, COALESCE(SUM(house_cents),0) + (SELECT COALESCE(SUM(staff_fee_cents),0) FROM orders WHERE ${ow}) kept
        FROM sales WHERE ${w} AND bad = 0 AND staff = 1`).get(...r, ...r),
      bad: db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(price_cents),0) cents FROM sales WHERE ${w} AND bad = 1`).get(...r),
      orders: db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(total_cents),0) paid, COALESCE(SUM(fee_cents - COALESCE(staff_fee_cents,0)),0) fees,
        COALESCE(SUM(source = 'web'),0) web FROM orders WHERE ${ow}`).get(...r),
      coins: db.prepare(`SELECT coin, COUNT(*) n, COALESCE(SUM(total_cents),0) cents FROM orders WHERE ${ow} GROUP BY coin ORDER BY cents DESC`).all(...r),
      products: db.prepare(`SELECT product_id, MAX(product) product, COUNT(*) n, SUM(price_cents) cents, MIN(price_cents) low, MAX(price_cents) high
        FROM sales WHERE ${w} AND bad = 0 GROUP BY product_id ORDER BY n DESC, cents DESC LIMIT 8`).all(...r),
      suppliers: db.prepare(`SELECT supplier_id, COUNT(*) n, SUM(price_cents) cents, SUM(supplier_cents) earned FROM sales
        WHERE ${w} AND bad = 0 GROUP BY supplier_id ORDER BY cents DESC LIMIT 8`).all(...r),
      buyers: db.prepare(`SELECT buyer_id, COUNT(DISTINCT order_id) orders, COUNT(*) n, SUM(price_cents) cents FROM sales
        WHERE ${w} AND bad = 0 GROUP BY buyer_id ORDER BY cents DESC LIMIT 5`).all(...r),
      days: db.prepare(`SELECT date(sold_at / 1000, 'unixepoch') day, COUNT(*) n, SUM(price_cents) cents FROM sales
        WHERE ${w} AND bad = 0 GROUP BY day ORDER BY day DESC LIMIT 14`).all(...r),
      paidOut: db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(amount_cents),0) cents FROM payouts WHERE status = 'paid' AND COALESCE(resolved_at, created_at) >= ? AND COALESCE(resolved_at, created_at) < ?`).get(...r),
      owed: db.prepare(`SELECT (SELECT COALESCE(SUM(balance_cents),0) FROM suppliers) balance,
        (SELECT COALESCE(SUM(amount_cents),0) FROM ledger WHERE state IN ('held', 'frozen')) held,
        (SELECT COALESCE(SUM(amount_cents),0) FROM payouts WHERE status IN ('requested', 'approved')) requested`).get(),
    };
  },
  rows: (from, to = now()) => db.prepare('SELECT * FROM sales WHERE sold_at >= ? AND sold_at < ? ORDER BY sold_at').all(from, to),
};

// ---------- what a payout is made of ----------
// Capeify's cut is taken once, when a code sells: the supplier's share (ledger.amount_cents) is the listed price minus
// the cut, and sales.house_cents is the cut. A payout only moves shares that are already in the balance, so nothing
// is deducted here. This section works out which sales a payout covers and keeps that on the payout for good.
db.exec(`CREATE TABLE IF NOT EXISTS payout_sales (
  payout_id INTEGER NOT NULL, code_id INTEGER NOT NULL, order_id INTEGER, product_id INTEGER, product TEXT, sold_at INTEGER,
  price_cents INTEGER NOT NULL, kept_cents INTEGER NOT NULL, share_cents INTEGER NOT NULL,
  part_cents INTEGER NOT NULL, part_kept_cents INTEGER NOT NULL, PRIMARY KEY (payout_id, code_id));
CREATE INDEX IF NOT EXISTS payout_sales_code ON payout_sales (code_id);`);
for (const c of ['sales_n', 'sold_cents', 'kept_cents', 'other_cents']) addColumn(`ALTER TABLE payouts ADD COLUMN ${c} INTEGER`);
// A payout that was refunded to the balance (or never got posted) no longer covers its sales.
const LIVE_PAYOUT = `p.status != 'failed' AND NOT (p.status = 'rejected' AND COALESCE(p.refunded, 0) = 1)`;
const payoutMath = {
  /** A supplier's released sales that no payout fully covers yet, oldest first. Refunded, frozen and held sales are not here. */
  unpaid(supplierId) {
    return db.prepare(`SELECT l.code_id, l.order_id, l.amount_cents AS share, s.product_id, s.product, s.sold_at, s.price_cents AS price, s.house_cents AS kept,
        COALESCE((SELECT SUM(ps.part_cents) FROM payout_sales ps JOIN payouts p ON p.id = ps.payout_id WHERE ps.code_id = l.code_id AND ${LIVE_PAYOUT}), 0) AS paid,
        COALESCE((SELECT SUM(ps.part_kept_cents) FROM payout_sales ps JOIN payouts p ON p.id = ps.payout_id WHERE ps.code_id = l.code_id AND ${LIVE_PAYOUT}), 0) AS paid_kept
      FROM ledger l LEFT JOIN sales s ON s.code_id = l.code_id
      WHERE l.supplier_id = ? AND l.state = 'released' ORDER BY COALESCE(s.sold_at, l.release_at), l.id`).all(supplierId).filter((r) => r.share - r.paid > 0);
  },
  /**
   * Which sales a payout of `cents` covers: the oldest unpaid ones first, the last one split if it doesn't fit.
   * All in whole cents, with the cut saved on each sale. `other` is money in the payout that no sale explains
   * (0 unless a balance was changed by hand); `unknown` lists sales with no saved price, which are never guessed.
   */
  quote(supplierId, cents) {
    let left = Math.max(0, cents);
    const rows = [];
    const unknown = [];
    for (const u of payoutMath.unpaid(supplierId)) {
      if (left <= 0) break;
      if (u.price == null || u.kept == null || u.share + u.kept !== u.price) { unknown.push(u.code_id); continue; }
      const open = u.share - u.paid;
      const part = Math.min(open, left);
      const partKept = part === open ? u.kept - u.paid_kept : Math.floor((u.kept * part) / u.share);
      rows.push({ ...u, part, partKept });
      left -= part;
    }
    const kept = rows.reduce((s, x) => s + x.partKept, 0);
    const receive = rows.reduce((s, x) => s + x.part, 0);
    return { rows, n: rows.length, sold: receive + kept, kept, receive: cents, other: left, unknown, held: suppliers.pendingCents(supplierId) };
  },
  record(pid, q) {
    const ins = db.prepare(`INSERT INTO payout_sales (payout_id, code_id, order_id, product_id, product, sold_at, price_cents, kept_cents, share_cents, part_cents, part_kept_cents)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const x of q.rows) ins.run(pid, x.code_id, x.order_id, x.product_id, x.product, x.sold_at, x.price, x.kept, x.share, x.part, x.partKept);
    db.prepare('UPDATE payouts SET sales_n = ?, sold_cents = ?, kept_cents = ?, other_cents = ? WHERE id = ?').run(q.n, q.sold, q.kept, q.other, pid);
  },
  rows: (pid) => db.prepare('SELECT * FROM payout_sales WHERE payout_id = ? ORDER BY sold_at, code_id').all(pid),
  /** Payouts from before this table existed get their sales worked out once, oldest payout first. Balances are not touched. */
  backfill() {
    return tx(() => {
      const old = db.prepare(`SELECT p.* FROM payouts p WHERE p.sales_n IS NULL AND ${LIVE_PAYOUT} ORDER BY p.id`).all();
      for (const p of old) payoutMath.record(p.id, payoutMath.quote(p.supplier_id, p.amount_cents));
      return old.length;
    });
  },
  /** For the owner: per supplier and overall, what was sold, what Capeify kept, what was paid out and what is still owed. */
  summary(from = 0, to = now()) {
    const per = db.prepare(`SELECT s.user_id AS supplier_id,
        (SELECT COUNT(*) FROM sales x WHERE x.supplier_id = s.user_id AND x.bad = 0 AND x.sold_at >= ? AND x.sold_at < ?) AS n,
        (SELECT COALESCE(SUM(x.price_cents), 0) FROM sales x WHERE x.supplier_id = s.user_id AND x.bad = 0 AND x.sold_at >= ? AND x.sold_at < ?) AS sold,
        (SELECT COALESCE(SUM(x.house_cents), 0) FROM sales x WHERE x.supplier_id = s.user_id AND x.bad = 0 AND x.sold_at >= ? AND x.sold_at < ?) AS kept,
        (SELECT COALESCE(SUM(p.amount_cents), 0) FROM payouts p WHERE p.supplier_id = s.user_id AND p.status = 'paid'
          AND COALESCE(p.resolved_at, p.created_at) >= ? AND COALESCE(p.resolved_at, p.created_at) < ?) AS paid_out,
        s.balance_cents + (SELECT COALESCE(SUM(l.amount_cents), 0) FROM ledger l WHERE l.supplier_id = s.user_id AND l.state IN ('held', 'frozen'))
          + (SELECT COALESCE(SUM(p.amount_cents), 0) FROM payouts p WHERE p.supplier_id = s.user_id AND p.status IN ('requested', 'approved')) AS owed
      FROM suppliers s`).all(from, to, from, to, from, to, from, to).filter((x) => x.n || x.paid_out || x.owed);
    const sum = (k) => per.reduce((a, x) => a + x[k], 0);
    return {
      from, to, per,
      total: { n: sum('n'), sold: sum('sold'), kept: sum('kept'), paid_out: sum('paid_out'), owed: sum('owed') },
      house: db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(price_cents), 0) sold FROM sales WHERE supplier_id = 'house' AND bad = 0 AND sold_at >= ? AND sold_at < ?`).get(from, to),
      buyerFees: db.prepare(`SELECT COALESCE(SUM(fee_cents), 0) s FROM orders WHERE status = 'delivered' AND paid_at >= ? AND paid_at < ?`).get(from, to).s,
    };
  },
};
payoutMath.backfill();

// ---------- vouches, customers ----------
const HAS_COMMENT = `TRIM(COALESCE(comment, '')) != ''`;
const vouches = {
  add: (orderId, userId, cents, comment, name = null, item = null) =>
    db.prepare('INSERT INTO vouches (order_id, user_id, amount_cents, comment, created_at, name, item) VALUES (?, ?, ?, ?, ?, ?, ?)').run(orderId, userId, cents, comment, now(), name, item).lastInsertRowid,
  /** Uses up an order's one vouch and returns its number, or null if the order already has one. */
  claim: (o, comment, name, item = null) => tx(() => {
    if (!db.prepare('UPDATE orders SET vouched = 1 WHERE id = ? AND COALESCE(vouched, 0) = 0').run(o.id).changes) return null;
    return vouches.add(o.id, o.user_id, o.total_cents, comment, name, item);
  }),
  /** The card never got posted: the order can vouch again. */
  giveBack: (number) => tx(() => {
    db.prepare('UPDATE orders SET vouched = 0 WHERE id = (SELECT order_id FROM vouches WHERE number = ?)').run(number);
    db.prepare('DELETE FROM vouches WHERE number = ?').run(number);
  }),
  setMessage: (n, mid) => db.prepare('UPDATE vouches SET message_id = ?, card_v = 2 WHERE number = ?').run(mid, n),
  /** Posted vouches whose card still shows what the buyer paid. */
  oldCards: () => db.prepare('SELECT * FROM vouches WHERE message_id IS NOT NULL AND COALESCE(card_v, 1) < 2 ORDER BY number').all(),
  markCard: (n) => db.prepare('UPDATE vouches SET card_v = 2 WHERE number = ?').run(n),
  /** Buyers with a vouch from before names were saved. */
  nameless: () => db.prepare('SELECT DISTINCT user_id FROM vouches WHERE name IS NULL').all().map((r) => r.user_id),
  setName: (userId, name) => db.prepare('UPDATE vouches SET name = ? WHERE user_id = ? AND name IS NULL').run(name, userId),
  /** Vouches for the website, newest first, with the ones from before this bot. No user ids, order ids or amounts. */
  public: ({ offset = 0, limit = 30 } = {}) =>
    db.prepare(`SELECT name, comment, at, order_id, item FROM (
        SELECT v.name, v.comment, v.created_at AS at, v.order_id, v.item, 1 AS ours, v.number AS n FROM vouches v
        UNION ALL SELECT name, comment, created_at, NULL, NULL, 0, ref FROM past_vouches)
      WHERE ${HAS_COMMENT} ORDER BY at DESC, ours DESC, n DESC LIMIT ? OFFSET ?`).all(limit, offset)
      .map((v) => {
        const o = v.order_id && orders.get(v.order_id);
        return { name: v.name || 'Capeify buyer', comment: forWebsite(v.comment), at: v.at, item: v.item ? forWebsite(v.item) : (o ? `${o.quantity}x ${orders.capeName(o, 'name')}` : null) };
      }),
  publicCount: () => db.prepare(`SELECT (SELECT COUNT(*) FROM vouches WHERE ${HAS_COMMENT}) + (SELECT COUNT(*) FROM past_vouches WHERE ${HAS_COMMENT}) AS n`).get().n,
};
const customers = {
  get: (id) => db.prepare('SELECT * FROM customers WHERE user_id = ?').get(id) || { user_id: id, spent_cents: 0, orders: 0 },
  /** Discord buyers who haven't been given the customer role yet. */
  withoutRole: () => db.prepare(`SELECT user_id FROM customers WHERE orders > 0 AND COALESCE(role_given, 0) = 0 AND user_id NOT LIKE 'web:%'`).all().map((r) => r.user_id),
  roleGiven: (id) => db.prepare('UPDATE customers SET role_given = 1 WHERE user_id = ?').run(id),
};

// ---------- tickets, giveaways ----------
const tickets = {
  add: (type, userId, data) =>
    db.prepare('INSERT INTO tickets (type, user_id, data, created_at) VALUES (?, ?, ?, ?)').run(type, userId, JSON.stringify(data || {}), now()).lastInsertRowid,
  setChannel: (id, ch) => db.prepare('UPDATE tickets SET channel_id = ? WHERE id = ?').run(ch, id),
  byChannel: (ch) => db.prepare('SELECT * FROM tickets WHERE channel_id = ?').get(ch),
  close: (id) => db.prepare(`UPDATE tickets SET status = 'closed' WHERE id = ?`).run(id),
};
const serviceVouches = {
  add: (userId, service, channelId, ticketId) =>
    db.prepare('INSERT INTO service_vouches (user_id, service, channel_id, ticket_id, created_at) VALUES (?, ?, ?, ?, ?)').run(userId, service, channelId, ticketId, now()).lastInsertRowid,
  get: (id) => db.prepare('SELECT * FROM service_vouches WHERE id = ?').get(id),
  open: (channelId, userId) =>
    db.prepare('SELECT * FROM service_vouches WHERE channel_id = ? AND user_id = ? AND COALESCE(vouched, 0) = 0 ORDER BY id DESC LIMIT 1').get(channelId, userId),
  setService: (id, service) => db.prepare('UPDATE service_vouches SET service = ? WHERE id = ?').run(service, id),
  claim: (id) => db.prepare('UPDATE service_vouches SET vouched = 1 WHERE id = ? AND COALESCE(vouched, 0) = 0').run(id).changes > 0,
  giveBack: (id) => db.prepare('UPDATE service_vouches SET vouched = 0 WHERE id = ?').run(id),
};
const giveaways = {
  add: (prize, winners, hostId, endsAt, tagOnly = false) =>
    db.prepare('INSERT INTO giveaways (prize, winners, host_id, ends_at, tag_only) VALUES (?, ?, ?, ?, ?)').run(prize, winners, hostId, endsAt, tagOnly ? 1 : 0).lastInsertRowid,
  setMessage: (id, ch, mid) => db.prepare('UPDATE giveaways SET channel_id = ?, message_id = ? WHERE id = ?').run(ch, mid, id),
  get: (id) => db.prepare('SELECT * FROM giveaways WHERE id = ?').get(id),
  due: () => db.prepare('SELECT * FROM giveaways WHERE ended = 0 AND ends_at <= ?').all(now()),
  /** Tag-only giveaways still running: entries without the tag are taken out while they run. */
  openTagOnly: () => db.prepare('SELECT * FROM giveaways WHERE ended = 0 AND tag_only = 1 AND message_id IS NOT NULL').all(),
  entered: (id, userId) => Boolean(db.prepare('SELECT 1 FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?').get(id, userId)),
  drop: (id, userId) => db.prepare('DELETE FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?').run(id, userId),
  toggle(id, userId) {
    const has = db.prepare('SELECT 1 FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?').get(id, userId);
    if (has) db.prepare('DELETE FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?').run(id, userId);
    else db.prepare('INSERT INTO giveaway_entries (giveaway_id, user_id) VALUES (?, ?)').run(id, userId);
    return !has;
  },
  entries: (id) => db.prepare('SELECT user_id FROM giveaway_entries WHERE giveaway_id = ?').all(id).map((r) => r.user_id),
  end: (id) => db.prepare('UPDATE giveaways SET ended = 1 WHERE id = ?').run(id),
};

module.exports = { crypt: { encrypt, decrypt }, db, tx, setting, shopSwitch, products, codes, orders, suppliers, funds, trust, sales, payoutMath, vouches, customers, tickets, serviceVouches, giveaways, hashCode };

// Adds server cape emojis to product rows (p.emoji, p.label). Loaded last to avoid a require loop.
require('./capes');
