// Gift card top-ups: encrypted waiting codes, keyed duplicate hashes, sessions, limits,
// owner claim/redeem/reject/give-back, stolen card clawback, intake cap, and owner dashboard stats.
//
// Security rules:
//   - Codes are encrypted with AES-256-GCM using GIFTCARD_SECRET (fallback CODE_SECRET) while waiting.
//   - code_enc is immediately set to NULL upon credit, rejection, or cancellation.
//   - Only a keyed HMAC-SHA256 hash of the normalized code (stripped of spaces/dashes, uppercased)
//     and the last 4 characters are retained after resolution.
//   - Never log a raw code or include it in any error message.
const crypto = require('node:crypto');
const { db, tx, setting, funds } = require('../db');
const creditConfig = require('./config');
const creditLedger = require('./ledger');
const fx = require('./fx');
const adapters = require('./adapters');

const now = () => Date.now();
const DAY_MS = 86400000;
const MONTH_MS = 30 * DAY_MS;

// ---------- Schema ----------
function addColumn(sql) {
  try { db.exec(sql); } catch (e) {
    if (!/duplicate column name/i.test(e.message)) throw e;
  }
}

db.exec(`
CREATE TABLE IF NOT EXISTS giftcard_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  card_type TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS giftcard_topups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  card_type TEXT NOT NULL,
  mode TEXT NOT NULL,
  claimed_minor INTEGER NOT NULL,
  currency TEXT NOT NULL,
  fx_rate_micros INTEGER NOT NULL,
  fx_rate_at INTEGER NOT NULL,
  credit_cents INTEGER NOT NULL,
  actual_minor INTEGER,
  actual_credit_cents INTEGER,
  code_enc TEXT,
  code_hash TEXT NOT NULL,
  code_last4 TEXT NOT NULL,
  status TEXT NOT NULL,
  reject_reason TEXT,
  claimed_by TEXT,
  claimed_at INTEGER,
  code_viewed_by TEXT,
  code_viewed_at INTEGER,
  escalated_at INTEGER,
  reminded_at INTEGER,
  resolved_by TEXT,
  resolved_at INTEGER,
  stolen_at INTEGER,
  stolen_by TEXT,
  staff_msg TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS gc_topups_user ON giftcard_topups(user_id, created_at);
CREATE INDEX IF NOT EXISTS gc_topups_hash ON giftcard_topups(code_hash);
CREATE INDEX IF NOT EXISTS gc_topups_status ON giftcard_topups(status, created_at);

CREATE TABLE IF NOT EXISTS giftcard_strikes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  topup_id INTEGER,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS gc_strikes_user ON giftcard_strikes(user_id, created_at);

CREATE TABLE IF NOT EXISTS giftcard_code_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  topup_id INTEGER NOT NULL,
  owner_id TEXT NOT NULL,
  viewed_at INTEGER NOT NULL
);
`);
addColumn('ALTER TABLE giftcard_sessions ADD COLUMN topup_id INTEGER');

// ---------- Crypto helpers (never expose raw codes) ----------
function gcKey() {
  const secret = process.env.GIFTCARD_SECRET || process.env.CODE_SECRET;
  if (!secret || secret.length < 16) throw new Error('Set GIFTCARD_SECRET (or CODE_SECRET) in .env.');
  return crypto.createHash('sha256').update(`gc:${secret}`).digest();
}

function encryptCode(raw) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', gcKey(), iv);
  const enc = Buffer.concat([c.update(raw, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}

function decryptCode(blob) {
  if (!blob) return null;
  const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', gcKey(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

/** Strips spaces & dashes and uppercases so variations of the same code always collide. */
const normalizeCode = (raw) => String(raw || '').replace(/[\s-]+/g, '').toUpperCase();
const hashGiftCode = (raw) => crypto.createHmac('sha256', gcKey()).update(normalizeCode(raw)).digest('hex');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---------- Config helpers ----------
const gcConfig = () => creditConfig.settings().giftCards || {};
const cardTypes = () => (gcConfig().types || []).map((c) => {
  const live = setting.get(`credit.gc.sw.${c.id}`);
  return { ...c, enabled: live === '1' ? true : live === '0' ? false : c.enabled === true };
});
const enabledCardTypes = () => cardTypes().filter((c) => c.enabled);
const cardTypeById = (id) => cardTypes().find((c) => c.id === id) || null;
function setCardTypeSwitch(id, on) {
  setting.set(`credit.gc.sw.${id}`, on == null ? null : on ? '1' : '0');
}

function isQuietHours(at = now()) {
  const q = gcConfig().quietHours;
  if (!q || !q.enabled) return false;
  const h = new Date(at).getUTCHours();
  const s = Number(q.startHourUtc ?? 23);
  const e = Number(q.endHourUtc ?? 7);
  return s < e ? h >= s && h < e : h >= s || h < e;
}

// ---------- Intake cap ("Balance used") ----------
const lastBalanceUsedAt = () => Number(setting.get('credit.gc.balance_used_at') || 0);
function intakeSinceLastResetCents() {
  const since = lastBalanceUsedAt();
  return db.prepare(`SELECT COALESCE(SUM(COALESCE(actual_credit_cents, credit_cents)), 0) s
    FROM giftcard_topups
    WHERE status IN ('received', 'checking', 'claimed', 'credited') AND created_at > ?`).get(since).s;
}
function intakeByTypeSinceReset() {
  const since = lastBalanceUsedAt();
  return db.prepare(`SELECT card_type, currency, COUNT(*) n,
      COALESCE(SUM(COALESCE(actual_minor, claimed_minor)), 0) minor_total,
      COALESCE(SUM(COALESCE(actual_credit_cents, credit_cents)), 0) usd_cents
    FROM giftcard_topups
    WHERE status = 'credited' AND created_at > ?
    GROUP BY card_type, currency`).all(since);
}
function markBalanceUsed(ownerId) {
  if (!creditConfig.isOwner(ownerId)) return { ok: false, error: 'not_owner' };
  const t = now();
  setting.set('credit.gc.balance_used_at', String(t));
  setting.set('credit.gc.balance_used_by', ownerId);
  return { ok: true, resetAt: t };
}

// ---------- User locks & limits ----------
function badCodeLockUntil(userId) {
  const limit = Number(gcConfig().badCodeStrikeLimit || 3);
  const lockMs = Number(gcConfig().badCodeLockHours || 24) * 3600000;
  const recent = db.prepare(`SELECT created_at FROM giftcard_strikes WHERE user_id = ? AND created_at > ? ORDER BY created_at DESC`).all(userId, now() - lockMs);
  if (recent.length >= limit) return recent[0].created_at + lockMs;
  return null;
}

function recordBadCodeStrike(userId, topupId, reason) {
  db.prepare(`INSERT INTO giftcard_strikes (user_id, topup_id, reason, created_at) VALUES (?, ?, ?, ?)`).run(userId, topupId, reason, now());
}

function userUsage(userId) {
  const t = now();
  const pending = db.prepare(`SELECT COUNT(*) n FROM giftcard_topups WHERE user_id = ? AND status IN ('received', 'checking', 'claimed')`).get(userId).n;
  const day = db.prepare(`SELECT COALESCE(SUM(COALESCE(actual_credit_cents, credit_cents)), 0) s FROM giftcard_topups
    WHERE user_id = ? AND status IN ('received', 'checking', 'claimed', 'credited') AND created_at > ?`).get(userId, t - DAY_MS).s;
  const month = db.prepare(`SELECT COALESCE(SUM(COALESCE(actual_credit_cents, credit_cents)), 0) s FROM giftcard_topups
    WHERE user_id = ? AND status IN ('received', 'checking', 'claimed', 'credited') AND created_at > ?`).get(userId, t - MONTH_MS).s;
  return { pending, dayCents: day, monthCents: month };
}

// ---------- One-time web top-up sessions (15 minutes, tied to Discord user_id) ----------
function createSession(userId, cardTypeId) {
  const card = cardTypeById(cardTypeId);
  if (!card || !card.enabled) return { ok: false, error: 'card_disabled' };
  if (!creditConfig.canUse(userId, 'giftCards')) return { ok: false, error: 'giftcards_disabled' };
  const w = creditLedger.getWallet(userId);
  if (w.frozen) return { ok: false, error: 'wallet_frozen' };
  const lockUntil = badCodeLockUntil(userId);
  if (lockUntil) return { ok: false, error: 'user_locked', lockUntil };

  const token = crypto.randomBytes(32).toString('base64url');
  const t = now();
  const expMs = Number(gcConfig().sessionExpiryMinutes || 15) * 60000;
  db.prepare(`INSERT INTO giftcard_sessions (token_hash, user_id, card_type, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`)
    .run(sha(token), userId, card.id, t + expMs, t);
  return { ok: true, token, expiresAt: t + expMs, card };
}

function getSessionByToken(token) {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return db.prepare('SELECT * FROM giftcard_sessions WHERE token_hash = ?').get(sha(token)) || null;
}

// ---------- Submission & Pre-checks ----------
async function submitTopup({ token, claimedMajor, rawCode, accepted }) {
  if (accepted !== true) return { ok: false, error: 'must_accept_declaration' };
  const sess = getSessionByToken(token);
  if (!sess) return { ok: false, error: 'invalid_session' };
  if (sess.used_at) return { ok: false, error: 'session_used' };
  if (sess.expires_at < now()) return { ok: false, error: 'session_expired' };

  const userId = sess.user_id;
  if (!creditConfig.canUse(userId, 'giftCards')) return { ok: false, error: 'giftcards_disabled' };
  const card = cardTypeById(sess.card_type);
  if (!card || !card.enabled) return { ok: false, error: 'card_disabled' };

  const w = creditLedger.getWallet(userId);
  if (w.frozen) return { ok: false, error: 'wallet_frozen' };
  const lockUntil = badCodeLockUntil(userId);
  if (lockUntil) return { ok: false, error: 'user_locked', lockUntil };

  // Validate value
  const valNum = Number(claimedMajor);
  if (!Number.isInteger(valNum) || !card.allowedValues.includes(valNum)) {
    return { ok: false, error: 'bad_value' };
  }
  const claimedMinor = valNum * 100;

  // Validate code format (normalized)
  const norm = normalizeCode(rawCode);
  const re = new RegExp(card.codeRegex || '^[A-Z0-9]{8,32}$');
  if (!norm || !re.test(norm)) {
    recordBadCodeStrike(userId, null, 'bad_format');
    return { ok: false, error: 'bad_format' };
  }

  // FX rate lock (outside tx so network doesn't hold write lock)
  const rate = await fx.getUsdRate(card.currency);
  if (!rate) return { ok: false, error: 'fx_unavailable' };
  const creditCents = fx.convertDownToCents(claimedMinor, rate.rateMicros);

  const minCard = Math.round(Number(card.minUsd ?? gcConfig().minCardUsd ?? 5) * 100);
  const maxCard = Math.round(Number(card.maxUsd ?? gcConfig().maxCardUsd ?? 100) * 100);
  if (creditCents < minCard || creditCents > maxCard) {
    return { ok: false, error: 'card_value_out_of_range', minCents: minCard, maxCents: maxCard };
  }

  const codeHash = hashGiftCode(norm);
  const last4 = norm.slice(-4);
  const ref = `GC-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  const created = tx(() => {
    const freshSess = db.prepare('SELECT * FROM giftcard_sessions WHERE token_hash = ?').get(sess.token_hash);
    if (!freshSess || freshSess.used_at || freshSess.expires_at < now()) return { ok: false, error: 'session_used' };

    // Duplicate check across all prior top-ups
    if (db.prepare(`SELECT id FROM giftcard_topups WHERE code_hash = ? AND status != 'cancelled'`).get(codeHash)) {
      recordBadCodeStrike(userId, null, 'duplicate_code');
      return { ok: false, error: 'duplicate_code' };
    }

    // Per-user limits
    const u = userUsage(userId);
    const maxPending = Number(gcConfig().maxPendingPerUser || 2);
    if (u.pending >= maxPending) return { ok: false, error: 'too_many_pending', maxPending };
    const dayCap = Math.round(Number(gcConfig().dailyUserLimitUsd || 100) * 100);
    if (u.dayCents + creditCents > dayCap) return { ok: false, error: 'daily_limit', dayCapCents: dayCap };
    const monthCap = Math.round(Number(gcConfig().monthlyUserLimitUsd || 300) * 100);
    if (u.monthCents + creditCents > monthCap) return { ok: false, error: 'monthly_limit', monthCapCents: monthCap };

    // Wallet $1,000 cap
    const balCap = creditConfig.maxBalanceCents();
    const freshW = creditLedger.getWallet(userId);
    if (freshW.available_cents + freshW.reserved_cents + creditCents > balCap) {
      return { ok: false, error: 'balance_cap', capCents: balCap };
    }

    // Global $200 intake cap since last "Balance used"
    const intakeCap = Math.round(Number(gcConfig().totalIntakeCapUsd || 200) * 100);
    if (intakeSinceLastResetCents() + creditCents > intakeCap) {
      return { ok: false, error: 'intake_cap_reached', intakeCapCents: intakeCap };
    }

    const t = now();
    const id = db.prepare(`INSERT INTO giftcard_topups
      (ref, user_id, card_type, mode, claimed_minor, currency, fx_rate_micros, fx_rate_at, credit_cents, code_enc, code_hash, code_last4, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', ?)`)
      .run(ref, userId, card.id, card.mode || 'assisted', claimedMinor, card.currency, rate.rateMicros, rate.rateAt, creditCents, encryptCode(norm), codeHash, last4, t).lastInsertRowid;
    db.prepare('UPDATE giftcard_sessions SET used_at = ?, topup_id = ? WHERE token_hash = ?').run(t, id, sess.token_hash);

    return { ok: true, topup: getTopup(id) };
  });

  if (!created.ok) return created;

  // If mode === 'auto', try adapter check -> redeem; on error/timeout, lookup() first before falling back to owner queue.
  if (card.mode === 'auto') {
    const adapter = adapters.getAdapter(card.adapter);
    if (adapter) {
      try {
        const res = await adapter.redeem(norm, card, ref);
        if (res.ok && res.redeemed) {
          const actualMinor = res.minorUnits || claimedMinor;
          const actualCents = fx.convertDownToCents(actualMinor, rate.rateMicros);
          const cred = creditTopup({ topupId: created.topup.id, ownerId: 'auto', actualMinor, actualCreditCents: actualCents, allowAuto: true });
          return { ok: true, topup: getTopup(created.topup.id), autoCredited: cred.ok };
        }
      } catch {
        // Lookup first before passing to owner queue so we never redeem twice.
        try {
          const lu = await adapter.lookup(ref, card);
          if (lu.ok && lu.status === 'redeemed') {
            const actualMinor = lu.minorUnits || claimedMinor;
            const actualCents = fx.convertDownToCents(actualMinor, rate.rateMicros);
            creditTopup({ topupId: created.topup.id, ownerId: 'auto', actualMinor, actualCreditCents: actualCents, allowAuto: true });
            return { ok: true, topup: getTopup(created.topup.id), autoCredited: true };
          }
        } catch {}
      }
    }
  }

  return created;
}

const getTopup = (id) => db.prepare('SELECT * FROM giftcard_topups WHERE id = ?').get(id);
const getTopupByRef = (ref) => db.prepare('SELECT * FROM giftcard_topups WHERE ref = ?').get(ref);

// ---------- Atomic state transitions ----------
/** Buyer can cancel ONLY while status is 'received' (before an owner starts on it). */
function cancelByBuyer(topupId, userId) {
  return tx(() => {
    const row = getTopup(topupId);
    if (!row || row.user_id !== userId) return { ok: false, error: 'not_found' };
    if (row.status !== 'received') return { ok: false, error: 'already_started', status: row.status };
    const r = db.prepare(`UPDATE giftcard_topups SET status = 'cancelled', code_enc = NULL, resolved_by = ?, resolved_at = ? WHERE id = ? AND status = 'received'`)
      .run(userId, now(), topupId);
    if (!r.changes) return { ok: false, error: 'already_started' };
    return { ok: true, topup: getTopup(topupId) };
  });
}

/** Owner claims a waiting card ('Start'). Atomic: only one owner can claim, and blocks buyer cancel. */
function claimTopup(topupId, ownerId) {
  if (!creditConfig.isOwner(ownerId)) return { ok: false, error: 'not_owner' };
  return tx(() => {
    const row = getTopup(topupId);
    if (!row) return { ok: false, error: 'not_found' };
    if (row.status !== 'received') return { ok: false, error: 'not_claimable', status: row.status, claimedBy: row.claimed_by };
    const r = db.prepare(`UPDATE giftcard_topups SET status = 'claimed', claimed_by = ?, claimed_at = ? WHERE id = ? AND status = 'received'`)
      .run(ownerId, now(), topupId);
    if (!r.changes) return { ok: false, error: 'not_claimable' };
    return { ok: true, topup: getTopup(topupId) };
  });
}

/** Only the claiming owner can view the decrypted code. Logs every view (never logs the code). */
function showCodeToOwner(topupId, ownerId) {
  if (!creditConfig.isOwner(ownerId)) return { ok: false, error: 'not_owner' };
  return tx(() => {
    const row = getTopup(topupId);
    if (!row) return { ok: false, error: 'not_found' };
    if (row.status !== 'claimed' || row.claimed_by !== ownerId) return { ok: false, error: 'not_claimer' };
    if (!row.code_enc) return { ok: false, error: 'code_wiped' };
    const t = now();
    db.prepare('INSERT INTO giftcard_code_views (topup_id, owner_id, viewed_at) VALUES (?, ?, ?)').run(topupId, ownerId, t);
    db.prepare('UPDATE giftcard_topups SET code_viewed_by = ?, code_viewed_at = ? WHERE id = ?').run(ownerId, t, topupId);
    return { ok: true, code: decryptCode(row.code_enc), topup: getTopup(topupId) };
  });
}

/** Claiming owner gives card back to the queue. */
function giveBackToQueue(topupId, ownerId) {
  if (!creditConfig.isOwner(ownerId)) return { ok: false, error: 'not_owner' };
  return tx(() => {
    const row = getTopup(topupId);
    if (!row || row.status !== 'claimed' || row.claimed_by !== ownerId) return { ok: false, error: 'not_claimer' };
    const r = db.prepare(`UPDATE giftcard_topups SET status = 'received', claimed_by = NULL, claimed_at = NULL WHERE id = ? AND status = 'claimed' AND claimed_by = ?`)
      .run(topupId, ownerId);
    if (!r.changes) return { ok: false, error: 'not_claimer' };
    return { ok: true, topup: getTopup(topupId) };
  });
}

/** Credits the user ONCE (idempotent txKey = gc-credit:<id>) and wipes code_enc immediately. */
function creditTopup({ topupId, ownerId, actualMinor = null, actualCreditCents = null, allowAuto = false }) {
  if (!allowAuto && !creditConfig.isOwner(ownerId)) return { ok: false, error: 'not_owner' };
  return tx(() => {
    const row = getTopup(topupId);
    if (!row) return { ok: false, error: 'not_found' };
    if (row.status === 'credited') return { ok: true, idempotent: true, topup: row };
    if (!allowAuto && (row.status !== 'claimed' || row.claimed_by !== ownerId)) {
      return { ok: false, error: 'not_claimer', status: row.status };
    }
    if (allowAuto && row.status !== 'received') return { ok: false, error: 'bad_status', status: row.status };

    const finalMinor = actualMinor ?? row.claimed_minor;
    const finalCents = actualCreditCents ?? fx.convertDownToCents(finalMinor, row.fx_rate_micros);
    if (!Number.isSafeInteger(finalCents) || finalCents <= 0) return { ok: false, error: 'bad_amount' };

    const txKey = `gc-credit:${topupId}`;
    const minted = creditLedger.mint({
      txKey,
      userId: row.user_id,
      amountCents: finalCents,
      source: 'giftcard',
      giftcardId: topupId,
      refType: 'giftcard',
      refId: row.ref,
      actorId: ownerId,
      note: `Gift card ${row.ref} (${row.card_type})`,
      bypassCap: true, // owner already redeemed the real card; don't lose the buyer's credit
    });
    if (!minted.ok) return minted;

    const updated = db.prepare(`UPDATE giftcard_topups
      SET status = 'credited', actual_minor = ?, actual_credit_cents = ?, code_enc = NULL, resolved_by = ?, resolved_at = ?
      WHERE id = ? AND status = ?`).run(finalMinor, finalCents, ownerId, now(), topupId, row.status);
    if (!updated.changes) throw new Error('giftcard credit race');
    return { ok: true, idempotent: false, topup: getTopup(topupId), amountCents: finalCents, balanceCents: minted.balanceCents };
  });
}

/** Rejects a claimed card ('already_used' | 'invalid'), wipes code_enc, and records a bad-code strike. */
function rejectTopup(topupId, ownerId, reason) {
  if (!creditConfig.isOwner(ownerId)) return { ok: false, error: 'not_owner' };
  return tx(() => {
    const row = getTopup(topupId);
    if (!row || row.status !== 'claimed' || row.claimed_by !== ownerId) return { ok: false, error: 'not_claimer' };
    const r = db.prepare(`UPDATE giftcard_topups
      SET status = 'rejected', reject_reason = ?, code_enc = NULL, resolved_by = ?, resolved_at = ?
      WHERE id = ? AND status = 'claimed' AND claimed_by = ?`).run(reason, ownerId, now(), topupId, ownerId);
    if (!r.changes) return { ok: false, error: 'not_claimer' };
    recordBadCodeStrike(row.user_id, topupId, reason);
    return { ok: true, topup: getTopup(topupId) };
  });
}

/**
 * Marks a credited gift card as stolen/cancelled later.
 * - Freezes whatever credit is left from that card across ANY user (even if /pay'd to someone else), never below 0.
 * - Drops the original buyer's elevated /pay limit back to normal and freezes their wallet.
 * - Freezes any unpaid/held supplier shares on orders funded by that gift card.
 */
function markStolen(topupId, ownerId, reason = 'Gift card cancelled or reported stolen') {
  if (!creditConfig.isOwner(ownerId)) return { ok: false, error: 'not_owner' };
  return tx(() => {
    const row = getTopup(topupId);
    if (!row) return { ok: false, error: 'not_found' };
    if (row.stolen_at) return { ok: true, idempotent: true, topup: row };

    const t = now();
    db.prepare('UPDATE giftcard_topups SET stolen_at = ?, stolen_by = ? WHERE id = ?').run(t, ownerId, topupId);

    // 1. Freeze original buyer's wallet & reset any elevated /pay limit
    creditLedger.freezeWallet(row.user_id, ownerId, `Stolen gift card ${row.ref}: ${reason}`);

    const reserved = db.prepare(`SELECT a.*, l.user_id FROM credit_lot_allocations a
      JOIN credit_lots l ON l.id = a.lot_id
      WHERE l.giftcard_id = ? AND a.ref_type = 'order' AND a.state = 'reserved'`).all(topupId);
    const pendingOrders = new Set();
    for (const a of reserved) {
      db.prepare('UPDATE credit_lots SET reserved_cents = reserved_cents - ?, frozen_cents = frozen_cents + ? WHERE id = ?').run(a.amount_cents, a.amount_cents, a.lot_id);
      db.prepare(`UPDATE credit_lot_allocations SET state = 'frozen' WHERE id = ?`).run(a.id);
      const txKey = `gc-stolen-reserved:${topupId}:alloc:${a.id}`;
      if (!db.prepare('SELECT 1 FROM credit_tx WHERE tx_key = ?').get(txKey)) {
        creditLedger.freezeReserved({ txKey, userId: a.user_id, amountCents: a.amount_cents, ref: row.ref, actorId: ownerId, reason, at: t });
      }
      pendingOrders.add(Number(a.ref_id));
    }
    const { orders } = require('../db');
    for (const oid of pendingOrders) orders.release(oid, 'cancelled');

    // 2. Freeze any remaining credit from this gift card across all lots/holders (never pushing below 0)
    const lots = db.prepare('SELECT * FROM credit_lots WHERE giftcard_id = ? AND remaining_cents > 0').all(topupId);
    let frozenCreditCents = 0;
    const affectedUsers = new Set([row.user_id]);
    for (const lot of lots) {
      const take = lot.remaining_cents;
      if (take <= 0) continue;
      affectedUsers.add(lot.user_id);
      const w = creditLedger.ensureWallet(lot.user_id, t);
      const clamped = Math.min(take, w.available_cents);
      if (clamped > 0) {
        db.prepare('UPDATE credit_lots SET remaining_cents = remaining_cents - ?, frozen_cents = frozen_cents + ? WHERE id = ?').run(clamped, clamped, lot.id);
        // Write opposite ledger entry (append-only!)
        const txKey = `gc-stolen-freeze:${topupId}:lot:${lot.id}`;
        const existing = db.prepare('SELECT 1 FROM credit_tx WHERE tx_key = ?').get(txKey);
        if (!existing) {
          db.prepare(`INSERT INTO credit_ledger (tx_key, leg, account, user_id, amount_cents, kind, source, ref_type, ref_id, actor_id, note, created_at)
            VALUES (?, 'user', ?, ?, ?, 'stolen_freeze', 'giftcard', 'giftcard', ?, ?, ?, ?)`).run(txKey, `user:${lot.user_id}:available`, lot.user_id, -clamped, row.ref, ownerId, reason, t);
          db.prepare(`INSERT INTO credit_ledger (tx_key, leg, account, user_id, amount_cents, kind, source, ref_type, ref_id, actor_id, note, created_at)
            VALUES (?, 'sink', 'sink:stolen_freeze', NULL, ?, 'stolen_freeze', 'giftcard', 'giftcard', ?, ?, ?, ?)`).run(txKey, clamped, row.ref, ownerId, reason, t);
          db.prepare('UPDATE credit_wallets SET available_cents = available_cents - ?, updated_at = ? WHERE user_id = ?').run(clamped, t, lot.user_id);
          db.prepare('INSERT INTO credit_tx (tx_key, kind, result_json, created_at) VALUES (?, ?, ?, ?)').run(txKey, 'stolen_freeze', JSON.stringify({ clamped }), t);
        }
        frozenCreditCents += clamped;
      }
    }

    // 3. Freeze unpaid supplier shares on orders funded by this gift card
    const orderRows = db.prepare(`SELECT DISTINCT a.ref_id AS order_id
      FROM credit_lot_allocations a JOIN credit_lots l ON l.id = a.lot_id
      WHERE l.giftcard_id = ? AND a.ref_type = 'order'`).all(topupId);
    let frozenSupplierCents = 0;
    for (const o of orderRows) {
      const oid = Number(o.order_id);
      const r = funds.holdOrder(oid);
      if (r.frozen) {
        funds.markStaffHold(oid);
        frozenSupplierCents += r.cents;
      }
    }

    return {
      ok: true,
      idempotent: false,
      topup: getTopup(topupId),
      frozenCreditCents,
      frozenSupplierCents,
      affectedUsers: [...affectedUsers],
    };
  });
}

// ---------- Owner Dashboard Metrics ----------
function dashboardStats() {
  const circulation = db.prepare('SELECT COALESCE(SUM(available_cents),0) available, COALESCE(SUM(reserved_cents),0) reserved FROM credit_wallets').get();
  const bySource = db.prepare(`SELECT source, COALESCE(SUM(amount_cents),0) cents FROM credit_ledger
    WHERE kind LIKE 'mint_%' AND amount_cents > 0 GROUP BY source`).all();
  const spentTotal = db.prepare(`SELECT COALESCE(SUM(amount_cents),0) s FROM credit_ledger WHERE kind = 'order_capture' AND amount_cents > 0`).get().s;
  // Awarded credit that has actually been spent (real money cost to Capeify)
  const awardedSpent = db.prepare(`SELECT COALESCE(SUM(a.amount_cents),0) s
    FROM credit_lot_allocations a JOIN credit_lots l ON l.id = a.lot_id
    WHERE a.ref_type = 'order' AND a.state = 'spent' AND l.origin_source = 'award'`).get().s;
  const gcWaiting = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(credit_cents),0) cents FROM giftcard_topups WHERE status IN ('received', 'checking', 'claimed')`).get();
  const gcSinceReset = intakeByTypeSinceReset();
  const intakeUsedCents = intakeSinceLastResetCents();
  const intakeCapCents = Math.round(Number(gcConfig().totalIntakeCapUsd || 200) * 100);
  const supplierOwed = db.prepare(`SELECT
    (SELECT COALESCE(SUM(balance_cents),0) FROM suppliers WHERE balance_cents > 0) available,
    (SELECT COALESCE(SUM(amount_cents),0) FROM ledger WHERE state IN ('held', 'frozen')) held,
    (SELECT COALESCE(SUM(amount_cents),0) FROM payouts WHERE status IN ('requested', 'approved')) requested`).get();
  const totalSupplierCryptoOwed = supplierOwed.available + supplierOwed.held + supplierOwed.requested;
  // How much crypto Capeify may still owe suppliers because of credit currently in circulation + credit orders on hold
  const creditExposureCents = circulation.available + circulation.reserved + supplierOwed.held;
  const recentGiftCards = db.prepare(`SELECT id, ref, user_id, card_type, currency, COALESCE(actual_minor, claimed_minor) minor,
    COALESCE(actual_credit_cents, credit_cents) credit_cents, code_last4, status, stolen_at, created_at
    FROM giftcard_topups ORDER BY id DESC LIMIT 25`).all();

  return {
    circulation,
    bySource,
    spentTotalCents: spentTotal,
    awardedSpentCents: awardedSpent,
    gcWaiting,
    gcSinceReset,
    intakeUsedCents,
    intakeCapCents,
    lastBalanceUsedAt: lastBalanceUsedAt(),
    supplierOwed,
    totalSupplierCryptoOwed,
    creditExposureCents,
    cryptoCoverWarning: intakeUsedCents > 0 && totalSupplierCryptoOwed > 0,
    recentGiftCards,
    switches: creditConfig.switchSummary(),
  };
}

module.exports = {
  normalizeCode,
  hashGiftCode,
  gcConfig,
  cardTypes,
  enabledCardTypes,
  cardTypeById,
  setCardTypeSwitch,
  isQuietHours,
  lastBalanceUsedAt,
  intakeSinceLastResetCents,
  intakeByTypeSinceReset,
  markBalanceUsed,
  badCodeLockUntil,
  userUsage,
  createSession,
  getSessionByToken,
  submitTopup,
  getTopup,
  getTopupByRef,
  cancelByBuyer,
  claimTopup,
  showCodeToOwner,
  giveBackToQueue,
  creditTopup,
  rejectTopup,
  markStolen,
  dashboardStats,
};
