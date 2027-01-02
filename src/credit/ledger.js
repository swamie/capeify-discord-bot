// Append-only double-entry Capeify Credit ledger with FIFO lot provenance.
//
// Invariants enforced in SQLite (BEGIN IMMEDIATE + CHECK + UNIQUE + triggers):
//   - credit_ledger is strictly append-only (UPDATE and DELETE abort via triggers).
//   - Every transaction (tx_key) has 2+ legs summing to exactly 0 cents.
//   - Every action is idempotent by tx_key (UNIQUE(tx_key, leg) + credit_tx PRIMARY KEY).
//   - Wallet available_cents and reserved_cents can never go below 0 (checked in tx + SQLite CHECK).
//   - Credit can only be minted by: 'giftcard', 'award', or 'supplier_payout'.
//   - Credit can never be converted into supplier earnings or crypto.
//   - Oldest credit lots are spent first (FIFO); provenance (including giftcard_id) is preserved across /pay.
const { db, tx, setting } = require('../db');
const creditConfig = require('./config');

const now = () => Date.now();
const DAY_MS = 86400000;

function addColumn(sql) {
  try { db.exec(sql); return true; } catch (e) {
    if (!/duplicate column name/i.test(e.message)) throw e;
    return false;
  }
}

// ---------- Schema ----------
db.exec(`
CREATE TABLE IF NOT EXISTS credit_tx (
  tx_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  result_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS credit_wallets (
  user_id TEXT PRIMARY KEY,
  available_cents INTEGER NOT NULL DEFAULT 0 CHECK (available_cents >= 0),
  reserved_cents INTEGER NOT NULL DEFAULT 0 CHECK (reserved_cents >= 0),
  frozen INTEGER NOT NULL DEFAULT 0,
  frozen_reason TEXT,
  frozen_by TEXT,
  frozen_at INTEGER,
  pay_limit_cents INTEGER,
  pay_limit_by TEXT,
  pay_limit_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS credit_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tx_key TEXT NOT NULL,
  leg TEXT NOT NULL,
  account TEXT NOT NULL,
  user_id TEXT,
  amount_cents INTEGER NOT NULL,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  ref_type TEXT,
  ref_id TEXT,
  actor_id TEXT,
  note TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(tx_key, leg)
);
CREATE INDEX IF NOT EXISTS credit_ledger_user ON credit_ledger(user_id, id);
CREATE INDEX IF NOT EXISTS credit_ledger_account ON credit_ledger(account);
CREATE INDEX IF NOT EXISTS credit_ledger_ref ON credit_ledger(ref_type, ref_id);

CREATE TRIGGER IF NOT EXISTS credit_ledger_no_update BEFORE UPDATE ON credit_ledger
BEGIN SELECT RAISE(ABORT, 'credit_ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS credit_ledger_no_delete BEFORE DELETE ON credit_ledger
BEGIN SELECT RAISE(ABORT, 'credit_ledger is append-only'); END;

CREATE TABLE IF NOT EXISTS credit_lots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  origin_lot_id INTEGER,
  source TEXT NOT NULL,
  origin_source TEXT NOT NULL,
  giftcard_id INTEGER,
  original_cents INTEGER NOT NULL CHECK (original_cents > 0),
  remaining_cents INTEGER NOT NULL CHECK (remaining_cents >= 0),
  reserved_cents INTEGER NOT NULL DEFAULT 0 CHECK (reserved_cents >= 0),
  frozen_cents INTEGER NOT NULL DEFAULT 0 CHECK (frozen_cents >= 0),
  transferable_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS credit_lots_fifo ON credit_lots(user_id, created_at, id);
CREATE INDEX IF NOT EXISTS credit_lots_gc ON credit_lots(giftcard_id) WHERE giftcard_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS credit_lot_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lot_id INTEGER NOT NULL REFERENCES credit_lots(id),
  tx_key TEXT NOT NULL,
  ref_type TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  state TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS credit_alloc_ref ON credit_lot_allocations(ref_type, ref_id, state);
CREATE INDEX IF NOT EXISTS credit_alloc_lot ON credit_lot_allocations(lot_id);

CREATE TABLE IF NOT EXISTS credit_pay_limit_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  requested_cents INTEGER NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  decided_by TEXT,
  decided_at INTEGER,
  decision_note TEXT,
  message_loc TEXT,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS credit_pay_limit_open ON credit_pay_limit_requests(user_id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS giveaway_winners (
  giveaway_id INTEGER NOT NULL,
  slot INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  paid_tx_key TEXT,
  rerolled_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (giveaway_id, slot, user_id)
);

CREATE TABLE IF NOT EXISTS credit_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tx_key TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  original_minor INTEGER NOT NULL CHECK (original_minor > 0),
  currency TEXT NOT NULL,
  rate_micros INTEGER NOT NULL CHECK (rate_micros > 0),
  usd_cents INTEGER NOT NULL CHECK (usd_cents > 0),
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS credit_allocations_user ON credit_allocations(user_id, created_at);
`);

// Additive columns on existing orders and giveaways tables.
for (const sql of [
  'ALTER TABLE orders ADD COLUMN credit_cents INTEGER DEFAULT 0',
  'ALTER TABLE orders ADD COLUMN crypto_cents INTEGER DEFAULT 0',
  "ALTER TABLE orders ADD COLUMN credit_state TEXT DEFAULT 'none'",
  'ALTER TABLE orders ADD COLUMN credit_has_giftcard INTEGER DEFAULT 0',
  'ALTER TABLE giveaways ADD COLUMN credit_cents INTEGER DEFAULT 0',
  'ALTER TABLE giveaways ADD COLUMN credit_approved_by TEXT',
  'ALTER TABLE giveaways ADD COLUMN credit_approved_at INTEGER',
  'ALTER TABLE giveaways ADD COLUMN credit_status TEXT',
]) {
  addColumn(sql);
}

const ALLOWED_MINT_SOURCES = new Set(['giftcard', 'award', 'supplier_payout']);

function assertPositiveInt(cents, label = 'amount') {
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    throw Object.assign(new Error(`Invalid ${label}: must be a positive integer in cents`), { code: 'BAD_AMOUNT' });
  }
}

function assertTxKey(txKey) {
  if (!txKey || typeof txKey !== 'string' || !txKey.trim()) {
    throw Object.assign(new Error('txKey is required'), { code: 'BAD_TX_KEY' });
  }
}

function ensureWallet(userId, t = now()) {
  db.prepare(`INSERT OR IGNORE INTO credit_wallets (user_id, available_cents, reserved_cents, frozen, updated_at)
    VALUES (?, 0, 0, 0, ?)`).run(userId, t);
  return db.prepare('SELECT * FROM credit_wallets WHERE user_id = ?').get(userId);
}

function getWallet(userId) {
  return db.prepare('SELECT * FROM credit_wallets WHERE user_id = ?').get(userId) || {
    user_id: userId,
    available_cents: 0,
    reserved_cents: 0,
    frozen: 0,
    frozen_reason: null,
    frozen_by: null,
    frozen_at: null,
    pay_limit_cents: null,
    pay_limit_by: null,
    pay_limit_at: null,
    updated_at: 0,
  };
}

function checkIdempotent(txKey) {
  const existing = db.prepare('SELECT result_json FROM credit_tx WHERE tx_key = ?').get(txKey);
  if (!existing) return null;
  const parsed = existing.result_json ? JSON.parse(existing.result_json) : {};
  return { ...parsed, ok: true, idempotent: true };
}

/**
 * Writes a balanced double-entry transaction to credit_ledger and updates credit_wallets.
 * Must be called inside tx() (BEGIN IMMEDIATE).
 */
function postEntry({ txKey, kind, source, refType = null, refId = null, actorId = null, note = null, legs, result = {} }) {
  assertTxKey(txKey);
  if (!Array.isArray(legs) || legs.length < 2) throw new Error('Double-entry requires at least 2 legs');
  let sum = 0;
  for (const leg of legs) {
    if (!Number.isSafeInteger(leg.amountCents) || leg.amountCents === 0) {
      throw new Error(`Invalid leg amount: ${leg.amountCents}`);
    }
    sum += leg.amountCents;
  }
  if (sum !== 0) throw new Error(`Unbalanced credit_ledger entry ${txKey}: sum=${sum}`);

  const t = now();
  const ins = db.prepare(`INSERT INTO credit_ledger
    (tx_key, leg, account, user_id, amount_cents, kind, source, ref_type, ref_id, actor_id, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  for (const leg of legs) {
    ins.run(txKey, leg.leg, leg.account, leg.userId || null, leg.amountCents, kind, source, refType, refId != null ? String(refId) : null, actorId, note, t);
    const m = /^user:([^:]+):(available|reserved)$/.exec(leg.account);
    if (m) {
      const [, uid, bucket] = m;
      const w = ensureWallet(uid, t);
      const col = bucket === 'available' ? 'available_cents' : 'reserved_cents';
      const next = w[col] + leg.amountCents;
      if (next < 0) throw Object.assign(new Error(`Insufficient ${bucket} credit for ${uid}`), { code: 'INSUFFICIENT_BALANCE' });
      db.prepare(`UPDATE credit_wallets SET ${col} = ?, updated_at = ? WHERE user_id = ?`).run(next, t, uid);
    }
  }
  const out = { ok: true, idempotent: false, txKey, ...result };
  db.prepare('INSERT INTO credit_tx (tx_key, kind, result_json, created_at) VALUES (?, ?, ?, ?)').run(txKey, kind, JSON.stringify(out), t);
  return out;
}

/**
 * Mints new credit into a user's wallet from an allowed source: giftcard, award, or supplier_payout.
 */
function mint({ txKey, userId, amountCents, source, giftcardId = null, refType = null, refId = null, actorId = null, note = null, transferableAt = null, bypassCap = false }) {
  assertTxKey(txKey);
  assertPositiveInt(amountCents);
  if (!ALLOWED_MINT_SOURCES.has(source)) {
    throw Object.assign(new Error(`Disallowed credit mint source: ${source}`), { code: 'BAD_SOURCE' });
  }
  return tx(() => {
    const dup = checkIdempotent(txKey);
    if (dup) return dup;
    if (creditConfig.globalFrozen()) return { ok: false, error: 'global_frozen' };
    const w = ensureWallet(userId);
    if (w.frozen) return { ok: false, error: 'wallet_frozen' };
    const cap = creditConfig.maxBalanceCents();
    if (!bypassCap && w.available_cents + w.reserved_cents + amountCents > cap) {
      return { ok: false, error: 'balance_cap', capCents: cap, currentCents: w.available_cents + w.reserved_cents };
    }
    const t = now();
    const xferAt = transferableAt ?? (source === 'giftcard' ? t + creditConfig.giftCardTransferHoldMs() : t);
    const lotId = db.prepare(`INSERT INTO credit_lots
      (user_id, origin_lot_id, source, origin_source, giftcard_id, original_cents, remaining_cents, reserved_cents, frozen_cents, transferable_at, created_at)
      VALUES (?, NULL, ?, ?, ?, ?, ?, 0, 0, ?, ?)`).run(userId, source, source, giftcardId, amountCents, amountCents, xferAt, t).lastInsertRowid;

    return postEntry({
      txKey,
      kind: `mint_${source}`,
      source,
      refType: refType || source,
      refId: refId ?? (giftcardId != null ? String(giftcardId) : txKey),
      actorId,
      note,
      legs: [
        { leg: 'mint', account: `mint:${source}`, userId: null, amountCents: -amountCents },
        { leg: 'user', account: `user:${userId}:available`, userId, amountCents },
      ],
      result: { lotId, amountCents, balanceCents: w.available_cents + amountCents },
    });
  });
}

function ownerAwardedLast24h(ownerId) {
  return db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) s FROM credit_ledger
    WHERE kind = 'mint_award' AND actor_id = ? AND amount_cents > 0 AND created_at > ?`).get(ownerId, now() - DAY_MS).s;
}

/** Manual owner award (/credit give). Strictly checks owner ID and daily $500 cap. */
function ownerAward({ txKey, ownerId, userId, amountCents, reason }) {
  if (!creditConfig.isOwner(ownerId)) return { ok: false, error: 'not_owner' };
  assertTxKey(txKey);
  assertPositiveInt(amountCents);
  return tx(() => {
    const dup = checkIdempotent(txKey);
    if (dup) return dup;
    if (creditConfig.globalFrozen()) return { ok: false, error: 'global_frozen' };
    const dailyCap = creditConfig.ownerAwardDailyCapCents();
    const used = ownerAwardedLast24h(ownerId);
    if (used + amountCents > dailyCap) {
      return { ok: false, error: 'owner_daily_cap', usedCents: used, capCents: dailyCap };
    }
    return mint({
      txKey,
      userId,
      amountCents,
      source: 'award',
      refType: 'award',
      refId: txKey,
      actorId: ownerId,
      note: reason || 'Manual owner award',
    });
  });
}

/** Manual owner removal (/credit remove). Fixes mistakes with an opposite entry; never goes below 0. */
function ownerRemove({ txKey, ownerId, userId, amountCents, reason }) {
  if (!creditConfig.isOwner(ownerId)) return { ok: false, error: 'not_owner' };
  assertTxKey(txKey);
  assertPositiveInt(amountCents);
  return tx(() => {
    const dup = checkIdempotent(txKey);
    if (dup) return dup;
    if (creditConfig.globalFrozen()) return { ok: false, error: 'global_frozen' };
    const w = ensureWallet(userId);
    if (w.available_cents < amountCents) {
      return { ok: false, error: 'insufficient_balance', availableCents: w.available_cents };
    }
    const t = now();
    const lots = db.prepare(`SELECT * FROM credit_lots WHERE user_id = ? AND remaining_cents > 0 ORDER BY created_at ASC, id ASC`).all(userId);
    let left = amountCents;
    for (const lot of lots) {
      if (left <= 0) break;
      const take = Math.min(lot.remaining_cents, left);
      db.prepare('UPDATE credit_lots SET remaining_cents = remaining_cents - ? WHERE id = ?').run(take, lot.id);
      db.prepare(`INSERT INTO credit_lot_allocations (lot_id, tx_key, ref_type, ref_id, amount_cents, state, created_at)
        VALUES (?, ?, 'removal', ?, ?, 'spent', ?)`).run(lot.id, txKey, txKey, take, t);
      left -= take;
    }
    if (left !== 0) return { ok: false, error: 'insufficient_balance', availableCents: w.available_cents };

    return postEntry({
      txKey,
      kind: 'owner_remove',
      source: 'adjustment',
      refType: 'removal',
      refId: txKey,
      actorId: ownerId,
      note: reason || 'Manual owner removal',
      legs: [
        { leg: 'user', account: `user:${userId}:available`, userId, amountCents: -amountCents },
        { leg: 'sink', account: 'sink:removal', userId: null, amountCents },
      ],
      result: { amountCents, balanceCents: w.available_cents - amountCents },
    });
  });
}

/** Rolling 24-hour /pay amount sent by userId. */
function sentLast24h(userId) {
  return db.prepare(`SELECT COALESCE(SUM(-amount_cents), 0) s FROM credit_ledger
    WHERE kind = 'transfer' AND user_id = ? AND amount_cents < 0 AND created_at > ?`).get(userId, now() - DAY_MS).s;
}

function effectivePayLimitCents(userId) {
  const w = getWallet(userId);
  return w.pay_limit_cents != null ? w.pay_limit_cents : creditConfig.payDailyLimitCents();
}

function transferableCents(userId, at = now()) {
  return db.prepare(`SELECT COALESCE(SUM(remaining_cents), 0) s FROM credit_lots
    WHERE user_id = ? AND remaining_cents > 0 AND transferable_at <= ?`).get(userId, at).s;
}

/**
 * Peer-to-peer gift transfer (/pay).
 * Enforces: FIFO spending, 24h gift card transfer lock, daily rolling limit, recipient $1,000 cap,
 * wallet freezes, and provenance preservation on recipient's new lots.
 */
function transfer({ txKey, fromUserId, toUserId, amountCents, note = null }) {
  assertTxKey(txKey);
  assertPositiveInt(amountCents);
  if (fromUserId === toUserId) return { ok: false, error: 'self_transfer' };
  if (amountCents < creditConfig.payMinCents()) return { ok: false, error: 'below_min', minCents: creditConfig.payMinCents() };

  return tx(() => {
    const dup = checkIdempotent(txKey);
    if (dup) return dup;
    if (creditConfig.globalFrozen()) return { ok: false, error: 'global_frozen' };
    const fromW = ensureWallet(fromUserId);
    const toW = ensureWallet(toUserId);
    if (fromW.frozen) return { ok: false, error: 'sender_frozen' };
    if (toW.frozen) return { ok: false, error: 'recipient_frozen' };
    if (fromW.available_cents < amountCents) {
      return { ok: false, error: 'insufficient_balance', availableCents: fromW.available_cents };
    }
    const dailyLimit = effectivePayLimitCents(fromUserId);
    const usedToday = sentLast24h(fromUserId);
    if (usedToday + amountCents > dailyLimit) {
      return { ok: false, error: 'daily_limit', usedCents: usedToday, limitCents: dailyLimit, remainingCents: Math.max(0, dailyLimit - usedToday) };
    }
    const cap = creditConfig.maxBalanceCents();
    if (toW.available_cents + toW.reserved_cents + amountCents > cap) {
      return { ok: false, error: 'recipient_cap', capCents: cap };
    }

    const t = now();
    const lots = db.prepare(`SELECT * FROM credit_lots
      WHERE user_id = ? AND remaining_cents > 0 AND transferable_at <= ?
      ORDER BY created_at ASC, id ASC`).all(fromUserId, t);
    const availTransfer = lots.reduce((s, l) => s + l.remaining_cents, 0);
    if (availTransfer < amountCents) {
      const nextUnlock = db.prepare(`SELECT MIN(transferable_at) m FROM credit_lots
        WHERE user_id = ? AND remaining_cents > 0 AND transferable_at > ?`).get(fromUserId, t).m;
      return { ok: false, error: 'giftcard_transfer_hold', transferableCents: availTransfer, nextUnlockAt: nextUnlock };
    }

    let left = amountCents;
    for (const lot of lots) {
      if (left <= 0) break;
      const take = Math.min(lot.remaining_cents, left);
      db.prepare('UPDATE credit_lots SET remaining_cents = remaining_cents - ? WHERE id = ?').run(take, lot.id);
      db.prepare(`INSERT INTO credit_lot_allocations (lot_id, tx_key, ref_type, ref_id, amount_cents, state, created_at)
        VALUES (?, ?, 'transfer', ?, ?, 'spent', ?)`).run(lot.id, txKey, txKey, take, t);
      // Preserve origin_source, origin_lot_id, and giftcard_id on recipient's lot.
      db.prepare(`INSERT INTO credit_lots
        (user_id, origin_lot_id, source, origin_source, giftcard_id, original_cents, remaining_cents, reserved_cents, frozen_cents, transferable_at, created_at)
        VALUES (?, ?, 'gift', ?, ?, ?, ?, 0, 0, ?, ?)`).run(
        toUserId, lot.origin_lot_id || lot.id, lot.origin_source, lot.giftcard_id, take, take, t, t,
      );
      left -= take;
    }

    return postEntry({
      txKey,
      kind: 'transfer',
      source: 'gift',
      refType: 'transfer',
      refId: txKey,
      actorId: fromUserId,
      note: note || `Gift to ${toUserId}`,
      legs: [
        { leg: 'from', account: `user:${fromUserId}:available`, userId: fromUserId, amountCents: -amountCents },
        { leg: 'to', account: `user:${toUserId}:available`, userId: toUserId, amountCents },
      ],
      result: {
        amountCents,
        fromBalanceCents: fromW.available_cents - amountCents,
        toBalanceCents: toW.available_cents + amountCents,
      },
    });
  });
}

/**
 * Reserves credit from available -> reserved for an order (FIFO).
 * Returns { ok, hasGiftcard, amountCents, availableCents, reservedCents }.
 */
function reserveForOrder({ txKey, userId, orderId, amountCents }) {
  assertTxKey(txKey);
  assertPositiveInt(amountCents);
  return tx(() => {
    const dup = checkIdempotent(txKey);
    if (dup) return dup;
    if (creditConfig.globalFrozen()) return { ok: false, error: 'global_frozen' };
    const w = ensureWallet(userId);
    if (w.frozen) return { ok: false, error: 'wallet_frozen' };
    if (w.available_cents < amountCents) {
      return { ok: false, error: 'insufficient_balance', availableCents: w.available_cents };
    }
    const t = now();
    const lots = db.prepare(`SELECT * FROM credit_lots WHERE user_id = ? AND remaining_cents > 0 ORDER BY created_at ASC, id ASC`).all(userId);
    let left = amountCents;
    let hasGiftcard = false;
    for (const lot of lots) {
      if (left <= 0) break;
      const take = Math.min(lot.remaining_cents, left);
      if (lot.origin_source === 'giftcard' || lot.giftcard_id != null) hasGiftcard = true;
      db.prepare('UPDATE credit_lots SET remaining_cents = remaining_cents - ?, reserved_cents = reserved_cents + ? WHERE id = ?').run(take, take, lot.id);
      db.prepare(`INSERT INTO credit_lot_allocations (lot_id, tx_key, ref_type, ref_id, amount_cents, state, created_at)
        VALUES (?, ?, 'order', ?, ?, 'reserved', ?)`).run(lot.id, txKey, String(orderId), take, t);
      left -= take;
    }
    if (left !== 0) return { ok: false, error: 'insufficient_balance', availableCents: w.available_cents };

    return postEntry({
      txKey,
      kind: 'order_reserve',
      source: hasGiftcard ? 'giftcard' : 'credit',
      refType: 'order',
      refId: String(orderId),
      actorId: userId,
      note: `Reserve for order #${orderId}`,
      legs: [
        { leg: 'avail', account: `user:${userId}:available`, userId, amountCents: -amountCents },
        { leg: 'res', account: `user:${userId}:reserved`, userId, amountCents },
      ],
      result: {
        amountCents,
        hasGiftcard,
        availableCents: w.available_cents - amountCents,
        reservedCents: w.reserved_cents + amountCents,
      },
    });
  });
}

/**
 * Captures reserved credit for an order (reserved -> order:<id>).
 * Intended to be called inside the same tx() as orders.fulfill().
 */
function captureOrder({ txKey, userId, orderId, amountCents }) {
  assertTxKey(txKey);
  assertPositiveInt(amountCents);
  return tx(() => {
    const dup = checkIdempotent(txKey);
    if (dup) return dup;
    const w = ensureWallet(userId);
    if (w.frozen) return { ok: false, error: 'wallet_frozen' };
    const allocs = db.prepare(`SELECT a.*, l.origin_source, l.giftcard_id FROM credit_lot_allocations a
      JOIN credit_lots l ON l.id = a.lot_id
      WHERE a.ref_type = 'order' AND a.ref_id = ? AND a.state = 'reserved' ORDER BY a.id ASC`).all(String(orderId));
    const held = allocs.reduce((s, a) => s + a.amount_cents, 0);
    if (held !== amountCents || w.reserved_cents < amountCents) {
      return { ok: false, error: 'not_reserved', heldCents: held, reservedCents: w.reserved_cents };
    }
    if (allocs.some((a) => a.giftcard_id && db.prepare('SELECT stolen_at FROM giftcard_topups WHERE id = ?').get(a.giftcard_id)?.stolen_at)) {
      return { ok: false, error: 'giftcard_stolen' };
    }
    let hasGiftcard = false;
    for (const a of allocs) {
      if (a.origin_source === 'giftcard' || a.giftcard_id != null) hasGiftcard = true;
      db.prepare('UPDATE credit_lots SET reserved_cents = reserved_cents - ? WHERE id = ?').run(a.amount_cents, a.lot_id);
      db.prepare(`UPDATE credit_lot_allocations SET state = 'spent' WHERE id = ?`).run(a.id);
    }
    return postEntry({
      txKey,
      kind: 'order_capture',
      source: hasGiftcard ? 'giftcard' : 'credit',
      refType: 'order',
      refId: String(orderId),
      actorId: userId,
      note: `Payment for order #${orderId}`,
      legs: [
        { leg: 'res', account: `user:${userId}:reserved`, userId, amountCents: -amountCents },
        { leg: 'ord', account: `order:${orderId}`, userId: null, amountCents },
      ],
      result: { amountCents, hasGiftcard },
    });
  });
}

/**
 * Releases all reserved credit for a cancelled/expired/failed order back to available.
 * Works even when feature switches are turned off so credit is never stuck reserved.
 */
function releaseOrder({ txKey, userId, orderId, note = null }) {
  assertTxKey(txKey);
  return tx(() => {
    const dup = checkIdempotent(txKey);
    if (dup) return dup;
    const allocs = db.prepare(`SELECT * FROM credit_lot_allocations
      WHERE ref_type = 'order' AND ref_id = ? AND state = 'reserved' ORDER BY id ASC`).all(String(orderId));
    if (!allocs.length) return { ok: true, idempotent: true, amountCents: 0 };
    const total = allocs.reduce((s, a) => s + a.amount_cents, 0);
    for (const a of allocs) {
      db.prepare('UPDATE credit_lots SET reserved_cents = reserved_cents - ?, remaining_cents = remaining_cents + ? WHERE id = ?').run(a.amount_cents, a.amount_cents, a.lot_id);
      db.prepare(`UPDATE credit_lot_allocations SET state = 'released' WHERE id = ?`).run(a.id);
    }
    return postEntry({
      txKey,
      kind: 'order_release',
      source: 'release',
      refType: 'order',
      refId: String(orderId),
      actorId: userId,
      note: note || `Release reserved credit for order #${orderId}`,
      legs: [
        { leg: 'res', account: `user:${userId}:reserved`, userId, amountCents: -total },
        { leg: 'avail', account: `user:${userId}:available`, userId, amountCents: total },
      ],
      result: { amountCents: total },
    });
  });
}

/** Moves reserved credit out of the wallet and into the stolen-card sink. */
function freezeReserved({ txKey, userId, amountCents, ref, actorId, reason }) {
  assertTxKey(txKey);
  assertPositiveInt(amountCents);
  return tx(() => {
    const dup = checkIdempotent(txKey);
    if (dup) return dup;
    return postEntry({
      txKey,
      kind: 'stolen_freeze',
      source: 'giftcard',
      refType: 'giftcard',
      refId: ref,
      actorId,
      note: reason,
      legs: [
        { leg: 'res', account: `user:${userId}:reserved`, userId, amountCents: -amountCents },
        { leg: 'sink', account: 'sink:stolen_freeze', userId: null, amountCents },
      ],
      result: { amountCents },
    });
  });
}

/** Drops a reserved order down to newAmountCents and returns the rest to available. */
function shrinkReservation({ txKey, userId, orderId, newAmountCents }) {
  assertTxKey(txKey);
  if (!Number.isSafeInteger(newAmountCents) || newAmountCents < 0) throw new Error('bad reservation');
  return tx(() => {
    const dup = checkIdempotent(txKey);
    if (dup) return dup;
    const allocs = db.prepare(`SELECT * FROM credit_lot_allocations
      WHERE ref_type = 'order' AND ref_id = ? AND state = 'reserved' ORDER BY id DESC`).all(String(orderId));
    const held = allocs.reduce((s, a) => s + a.amount_cents, 0);
    if (newAmountCents > held) return { ok: false, error: 'not_reserved', heldCents: held };
    let drop = held - newAmountCents;
    if (!drop) return { ok: true, amountCents: 0 };
    for (const a of allocs) {
      if (drop <= 0) break;
      const take = Math.min(a.amount_cents, drop);
      db.prepare('UPDATE credit_lots SET reserved_cents = reserved_cents - ?, remaining_cents = remaining_cents + ? WHERE id = ?').run(take, take, a.lot_id);
      if (take === a.amount_cents) db.prepare(`UPDATE credit_lot_allocations SET state = 'released' WHERE id = ?`).run(a.id);
      else db.prepare('UPDATE credit_lot_allocations SET amount_cents = amount_cents - ? WHERE id = ?').run(take, a.id);
      drop -= take;
    }
    const released = held - newAmountCents;
    return postEntry({
      txKey,
      kind: 'order_release',
      source: 'release',
      refType: 'order',
      refId: String(orderId),
      actorId: userId,
      note: `Lower reserved credit for order #${orderId}`,
      legs: [
        { leg: 'res', account: `user:${userId}:reserved`, userId, amountCents: -released },
        { leg: 'avail', account: `user:${userId}:available`, userId, amountCents: released },
      ],
      result: { amountCents: released },
    });
  });
}

/**
 * Refunds captured order credit back to the buyer's credit wallet.
 * Never refunds more credit than was captured for that order.
 */
function refundOrder({ txKey, userId, orderId, amountCents, actorId = null, note = null }) {
  assertTxKey(txKey);
  assertPositiveInt(amountCents);
  return tx(() => {
    const dup = checkIdempotent(txKey);
    if (dup) return dup;
    const orderBal = db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) s FROM credit_ledger WHERE account = ?`).get(`order:${orderId}`).s;
    if (amountCents > orderBal) {
      return { ok: false, error: 'exceeds_captured', remainingOrderCreditCents: orderBal };
    }
    const spentGc = db.prepare(`SELECT l.giftcard_id FROM credit_lot_allocations a
      JOIN credit_lots l ON l.id = a.lot_id
      WHERE a.ref_type = 'order' AND a.ref_id = ? AND a.state = 'spent' AND (l.origin_source = 'giftcard' OR l.giftcard_id IS NOT NULL)
      LIMIT 1`).get(String(orderId));
    const t = now();
    const holdUntil = db.prepare(`SELECT COALESCE(MAX(l.transferable_at), 0) m FROM credit_lot_allocations a
      JOIN credit_lots l ON l.id = a.lot_id
      WHERE a.ref_type = 'order' AND a.ref_id = ? AND a.state = 'spent'`).get(String(orderId)).m;
    const w = ensureWallet(userId, t);
    db.prepare(`INSERT INTO credit_lots
      (user_id, origin_lot_id, source, origin_source, giftcard_id, original_cents, remaining_cents, reserved_cents, frozen_cents, transferable_at, created_at)
      VALUES (?, NULL, 'refund', ?, ?, ?, ?, 0, 0, ?, ?)`).run(
      userId, spentGc ? 'giftcard' : 'refund', spentGc?.giftcard_id ?? null, amountCents, amountCents, Math.max(t, holdUntil), t,
    );
    return postEntry({
      txKey,
      kind: 'order_refund',
      source: 'refund',
      refType: 'order',
      refId: String(orderId),
      actorId,
      note: note || `Refund for order #${orderId}`,
      legs: [
        { leg: 'ord', account: `order:${orderId}`, userId: null, amountCents: -amountCents },
        { leg: 'user', account: `user:${userId}:available`, userId, amountCents },
      ],
      result: { amountCents, balanceCents: w.available_cents + amountCents },
    });
  });
}

// ---------- Giveaway credit pool ----------
function fundGiveaway({ txKey, giveawayId, ownerId, totalCents, note = null }) {
  if (!creditConfig.isOwner(ownerId)) return { ok: false, error: 'not_owner' };
  assertTxKey(txKey);
  assertPositiveInt(totalCents);
  return tx(() => {
    const dup = checkIdempotent(txKey);
    if (dup) return dup;
    if (creditConfig.globalFrozen()) return { ok: false, error: 'global_frozen' };
    return postEntry({
      txKey,
      kind: 'giveaway_fund',
      source: 'award',
      refType: 'giveaway',
      refId: String(giveawayId),
      actorId: ownerId,
      note: note || `Fund giveaway #${giveawayId}`,
      legs: [
        { leg: 'mint', account: 'mint:award', userId: null, amountCents: -totalCents },
        { leg: 'pool', account: `giveaway:${giveawayId}`, userId: null, amountCents: totalCents },
      ],
      result: { totalCents },
    });
  });
}

function payGiveawayWinner({ txKey, giveawayId, userId, amountCents, actorId = 'bot' }) {
  assertTxKey(txKey);
  assertPositiveInt(amountCents);
  return tx(() => {
    const dup = checkIdempotent(txKey);
    if (dup) return dup;
    if (creditConfig.globalFrozen()) return { ok: false, error: 'global_frozen' };
    const pool = db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) s FROM credit_ledger WHERE account = ?`).get(`giveaway:${giveawayId}`).s;
    if (pool < amountCents) return { ok: false, error: 'pool_empty', poolCents: pool };
    const t = now();
    const w = ensureWallet(userId, t);
    if (w.frozen) return { ok: false, error: 'wallet_frozen' };
    const cap = creditConfig.maxBalanceCents();
    if (w.available_cents + w.reserved_cents + amountCents > cap) {
      return { ok: false, error: 'balance_cap', capCents: cap };
    }
    db.prepare(`INSERT INTO credit_lots
      (user_id, origin_lot_id, source, origin_source, giftcard_id, original_cents, remaining_cents, reserved_cents, frozen_cents, transferable_at, created_at)
      VALUES (?, NULL, 'award', 'award', NULL, ?, ?, 0, 0, ?, ?)`).run(userId, amountCents, amountCents, t, t);
    return postEntry({
      txKey,
      kind: 'giveaway_win',
      source: 'award',
      refType: 'giveaway',
      refId: String(giveawayId),
      actorId,
      note: `Giveaway #${giveawayId} prize`,
      legs: [
        { leg: 'pool', account: `giveaway:${giveawayId}`, userId: null, amountCents: -amountCents },
        { leg: 'user', account: `user:${userId}:available`, userId, amountCents },
      ],
      result: { amountCents, balanceCents: w.available_cents + amountCents },
    });
  });
}

function cancelGiveawayPool({ txKey, giveawayId, actorId, note = null }) {
  assertTxKey(txKey);
  return tx(() => {
    const dup = checkIdempotent(txKey);
    if (dup) return dup;
    const pool = db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) s FROM credit_ledger WHERE account = ?`).get(`giveaway:${giveawayId}`).s;
    if (pool <= 0) return { ok: true, idempotent: true, returnedCents: 0 };
    return postEntry({
      txKey,
      kind: 'giveaway_cancel',
      source: 'award',
      refType: 'giveaway',
      refId: String(giveawayId),
      actorId,
      note: note || `Cancel giveaway #${giveawayId}`,
      legs: [
        { leg: 'pool', account: `giveaway:${giveawayId}`, userId: null, amountCents: -pool },
        { leg: 'sink', account: 'sink:giveaway_cancel', userId: null, amountCents: pool },
      ],
      result: { returnedCents: pool },
    });
  });
}

// ---------- Wallet freeze / unfreeze & /pay limit management ----------
function freezeWallet(userId, byId, reason = '') {
  return tx(() => {
    const t = now();
    ensureWallet(userId, t);
    // Freezing automatically drops any elevated /pay limit back to normal.
    db.prepare(`UPDATE credit_wallets SET frozen = 1, frozen_reason = ?, frozen_by = ?, frozen_at = ?,
      pay_limit_cents = NULL, pay_limit_by = NULL, pay_limit_at = NULL, updated_at = ? WHERE user_id = ?`)
      .run(reason || 'Frozen by staff', byId, t, t, userId);
    return getWallet(userId);
  });
}

function unfreezeWallet(userId, ownerId) {
  if (!creditConfig.isOwner(ownerId)) return { ok: false, error: 'not_owner' };
  return tx(() => {
    const t = now();
    ensureWallet(userId, t);
    db.prepare(`UPDATE credit_wallets SET frozen = 0, frozen_reason = NULL, frozen_by = NULL, frozen_at = NULL, updated_at = ? WHERE user_id = ?`)
      .run(t, userId);
    return { ok: true, wallet: getWallet(userId) };
  });
}

function setPayLimit(userId, limitCents, ownerId) {
  if (!creditConfig.isOwner(ownerId)) return { ok: false, error: 'not_owner' };
  return tx(() => {
    const t = now();
    ensureWallet(userId, t);
    db.prepare(`UPDATE credit_wallets SET pay_limit_cents = ?, pay_limit_by = ?, pay_limit_at = ?, updated_at = ? WHERE user_id = ?`)
      .run(limitCents == null ? null : limitCents, limitCents == null ? null : ownerId, limitCents == null ? null : t, t, userId);
    return { ok: true, wallet: getWallet(userId) };
  });
}

// ---------- Higher /pay limit requests ----------
const payLimitRequests = {
  get: (id) => db.prepare('SELECT * FROM credit_pay_limit_requests WHERE id = ?').get(id),
  openFor: (userId) => db.prepare(`SELECT * FROM credit_pay_limit_requests WHERE user_id = ? AND status = 'open'`).get(userId),
  lastDeclined: (userId) => db.prepare(`SELECT * FROM credit_pay_limit_requests WHERE user_id = ? AND status = 'declined' ORDER BY decided_at DESC LIMIT 1`).get(userId),
  historyFor: (userId) => db.prepare('SELECT * FROM credit_pay_limit_requests WHERE user_id = ? ORDER BY id DESC LIMIT 10').all(userId),
  create(userId, requestedCents, reason) {
    return tx(() => {
      if (payLimitRequests.openFor(userId)) return { ok: false, error: 'already_open' };
      const lastNo = payLimitRequests.lastDeclined(userId);
      const cooldown = creditConfig.payLimitDeclineCooldownMs();
      if (lastNo && lastNo.decided_at && now() - lastNo.decided_at < cooldown) {
        return { ok: false, error: 'cooldown', retryAt: lastNo.decided_at + cooldown };
      }
      const id = db.prepare(`INSERT INTO credit_pay_limit_requests (user_id, requested_cents, reason, status, created_at)
        VALUES (?, ?, ?, 'open', ?)`).run(userId, requestedCents, reason, now()).lastInsertRowid;
      return { ok: true, request: payLimitRequests.get(id) };
    });
  },
  setMessageLoc: (id, loc) => db.prepare('UPDATE credit_pay_limit_requests SET message_loc = ? WHERE id = ?').run(loc, id),
  decide(id, approve, ownerId, note = '') {
    if (!creditConfig.isOwner(ownerId)) return { ok: false, error: 'not_owner' };
    return tx(() => {
      const req = payLimitRequests.get(id);
      if (!req || req.status !== 'open') return { ok: false, error: 'already_decided' };
      const t = now();
      db.prepare(`UPDATE credit_pay_limit_requests SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ? AND status = 'open'`)
        .run(approve ? 'approved' : 'declined', ownerId, t, note || null, id);
      if (approve) {
        ensureWallet(req.user_id, t);
        db.prepare(`UPDATE credit_wallets SET pay_limit_cents = ?, pay_limit_by = ?, pay_limit_at = ?, updated_at = ? WHERE user_id = ?`)
          .run(req.requested_cents, ownerId, t, t, req.user_id);
      }
      return { ok: true, request: payLimitRequests.get(id) };
    });
  },
};

// ---------- Queries & Hourly Reconciliation ----------
function recentHistory(userId, limit = 10) {
  return db.prepare(`SELECT id, tx_key, account, amount_cents, kind, source, ref_type, ref_id, note, created_at
    FROM credit_ledger WHERE user_id = ? ORDER BY id DESC LIMIT ?`).all(userId, limit);
}

function topPayRecipients(userId, limit = 5) {
  return db.prepare(`SELECT l2.user_id AS recipient_id, COUNT(*) AS count, SUM(l2.amount_cents) AS total_cents
    FROM credit_ledger l1
    JOIN credit_ledger l2 ON l2.tx_key = l1.tx_key AND l2.leg = 'to'
    WHERE l1.kind = 'transfer' AND l1.leg = 'from' AND l1.user_id = ?
    GROUP BY l2.user_id ORDER BY total_cents DESC LIMIT ?`).all(userId, limit);
}

/**
 * Recounts every wallet balance from credit_ledger, verifies double-entry zero-sum per tx_key,
 * and checks credit_lots totals match credit_wallets.
 */
function reconcile() {
  const discrepancies = [];

  // 1. Every tx_key must sum to 0.
  const unbalanced = db.prepare(`SELECT tx_key, SUM(amount_cents) AS s FROM credit_ledger GROUP BY tx_key HAVING s != 0`).all();
  for (const r of unbalanced) discrepancies.push(`Unbalanced tx_key ${r.tx_key}: sum=${r.s}`);

  // 2. Compare every wallet's available_cents and reserved_cents against credit_ledger.
  const ledgerByAcct = new Map(
    db.prepare(`SELECT account, SUM(amount_cents) AS s FROM credit_ledger WHERE account LIKE 'user:%' GROUP BY account`).all()
      .map((r) => [r.account, r.s]),
  );
  const allUsers = new Set([
    ...db.prepare('SELECT user_id FROM credit_wallets').all().map((r) => r.user_id),
    ...[...ledgerByAcct.keys()].map((a) => a.split(':')[1]),
  ]);

  for (const uid of allUsers) {
    const w = getWallet(uid);
    const ledgerAvail = ledgerByAcct.get(`user:${uid}:available`) || 0;
    const ledgerRes = ledgerByAcct.get(`user:${uid}:reserved`) || 0;
    if (w.available_cents !== ledgerAvail) {
      discrepancies.push(`User ${uid} available mismatch: wallet=${w.available_cents}, ledger=${ledgerAvail}`);
    }
    if (w.reserved_cents !== ledgerRes) {
      discrepancies.push(`User ${uid} reserved mismatch: wallet=${w.reserved_cents}, ledger=${ledgerRes}`);
    }
    if (w.available_cents < 0 || w.reserved_cents < 0) {
      discrepancies.push(`User ${uid} negative balance: avail=${w.available_cents}, res=${w.reserved_cents}`);
    }
    const lotSum = db.prepare(`SELECT COALESCE(SUM(remaining_cents), 0) AS rem, COALESCE(SUM(reserved_cents), 0) AS res
      FROM credit_lots WHERE user_id = ?`).get(uid);
    if (lotSum.rem !== w.available_cents) {
      discrepancies.push(`User ${uid} lot remaining mismatch: lots=${lotSum.rem}, wallet=${w.available_cents}`);
    }
    if (lotSum.res !== w.reserved_cents) {
      discrepancies.push(`User ${uid} lot reserved mismatch: lots=${lotSum.res}, wallet=${w.reserved_cents}`);
    }
  }

  return { ok: discrepancies.length === 0, checkedUsers: allUsers.size, discrepancies };
}

/** Hourly job: if anything is off by even 1 cent, freeze all credit actions and alert both owners. */
async function hourlyReconcile(client) {
  const res = reconcile();
  setting.set('credit.last_reconcile_at', String(now()));
  if (res.ok) return res;
  const reason = `Reconciliation mismatch: ${res.discrepancies.slice(0, 3).join('; ')}`;
  creditConfig.setGlobalFrozen(true, reason);
  console.error('CREDIT RECONCILIATION FAILED — ALL CREDIT ACTIONS FROZEN:', res.discrepancies);
  if (client) {
    const guild = require('../guild');
    const { Card } = require('../ui');
    const owners = [...creditConfig.ownerIds()];
    const text = [
      '### Capeify Credit FROZEN',
      'Ledger mismatch. Credit actions frozen.',
      ...res.discrepancies.slice(0, 10).map((d) => `- ${d}`),
    ].join('\n');
    await guild.log(client, new Card().text(text).payload({ allowedMentions: { users: owners } }), 'actions').catch(() => {});
    for (const oid of owners) {
      const u = await client.users.fetch(oid).catch(() => null);
      if (u) await u.send(new Card().text(text).payload()).catch(() => {});
    }
  }
  return res;
}

/**
 * Owners only: allocates Capeify Credit to a buyer (backed by main profit / manual gift card).
 * Deducts from Capeify's available profit (/wallet) via credit_allocations and mints giftcard-sourced credit atomically.
 */
function allocateFromProfit({ txKey, userId, ownerId, originalMinor, currency, rateMicros, usdCents, reason = 'Manual gift card allocation' }) {
  assertTxKey(txKey);
  assertPositiveInt(usdCents, 'usdCents');
  assertPositiveInt(originalMinor, 'originalMinor');
  assertPositiveInt(rateMicros, 'rateMicros');
  if (!creditConfig.isOwner(ownerId)) return { ok: false, error: 'not_owner' };
  const cur = String(currency || 'USD').toUpperCase();
  const cleanReason = String(reason || 'Manual gift card allocation').trim().slice(0, 300) || 'Manual gift card allocation';

  return tx(() => {
    const dup = checkIdempotent(txKey);
    if (dup) return dup;
    if (creditConfig.globalFrozen()) return { ok: false, error: 'global_frozen' };
    const w = ensureWallet(userId);
    if (w.frozen) return { ok: false, error: 'wallet_frozen' };
    const cap = creditConfig.maxBalanceCents();
    if (w.available_cents + w.reserved_cents + usdCents > cap) {
      return { ok: false, error: 'balance_cap', capCents: cap, currentCents: w.available_cents + w.reserved_cents };
    }
    const t = now();
    const allocationId = db.prepare(`INSERT INTO credit_allocations
      (tx_key, user_id, owner_id, original_minor, currency, rate_micros, usd_cents, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(txKey, userId, ownerId, originalMinor, cur, rateMicros, usdCents, cleanReason, t).lastInsertRowid;

    const xferAt = t + creditConfig.giftCardTransferHoldMs();
    const lotId = db.prepare(`INSERT INTO credit_lots
      (user_id, origin_lot_id, source, origin_source, giftcard_id, original_cents, remaining_cents, reserved_cents, frozen_cents, transferable_at, created_at)
      VALUES (?, NULL, 'giftcard', 'giftcard', NULL, ?, ?, 0, 0, ?, ?)`).run(userId, usdCents, usdCents, xferAt, t).lastInsertRowid;

    return postEntry({
      txKey,
      kind: 'mint_giftcard',
      source: 'giftcard',
      refType: 'allocation',
      refId: String(allocationId),
      actorId: ownerId,
      note: cleanReason,
      legs: [
        { leg: 'mint', account: 'mint:giftcard', userId: null, amountCents: -usdCents },
        { leg: 'user', account: `user:${userId}:available`, userId, amountCents: usdCents },
      ],
      result: { allocationId, lotId, amountCents: usdCents, balanceCents: w.available_cents + usdCents },
    });
  });
}

function totalAllocatedCents() {
  return db.prepare('SELECT COALESCE(SUM(usd_cents), 0) s FROM credit_allocations').get().s;
}

module.exports = {
  getWallet,
  ensureWallet,
  mint,
  allocateFromProfit,
  totalAllocatedCents,
  ownerAward,
  ownerRemove,
  ownerAwardedLast24h,
  transfer,
  sentLast24h,
  effectivePayLimitCents,
  transferableCents,
  reserveForOrder,
  captureOrder,
  releaseOrder,
  shrinkReservation,
  freezeReserved,
  refundOrder,
  fundGiveaway,
  payGiveawayWinner,
  cancelGiveawayPool,
  freezeWallet,
  unfreezeWallet,
  setPayLimit,
  payLimitRequests,
  recentHistory,
  topPayRecipients,
  reconcile,
  hourlyReconcile,
};
