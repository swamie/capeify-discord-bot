// Capeify Credit configuration, feature switches, and strict owner ID checks.
// Owner IDs live ONLY in .env (CREDIT_OWNER_IDS) or live config, never in the public repo.
// If CREDIT_OWNER_IDS is missing or empty, nobody passes isOwner().
const config = require('../../config.json');
const { setting } = require('../db');

const DEFAULTS = {
  enabled: false,
  testers: [],
  buyingEnabled: true,
  splitEnabled: false,
  payEnabled: true,
  conversionEnabled: false,
  giftCardsEnabled: false,
  maxBalanceUsd: 1000,
  payMinUsd: 0.1,
  payDailyLimitUsd: 25,
  payTierLimitsUsd: [50, 100, 250],
  payLimitDeclineCooldownDays: 7,
  payMinAccountAgeDays: 30,
  payMinServerAgeDays: 7,
  giftCardTransferHoldHours: 24,
  ownerAwardWarnUsd: 100,
  ownerAwardDailyCapUsd: 500,
  minCryptoRemainderUsd: 1,
  supplierConversionMinUsd: 5,
  supplierConversionMaxUsd: 1000,
};

const SNOWFLAKE_RE = /^\d{15,25}$/;
const parseIdList = (raw) => new Set(
  String(raw || '')
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter((s) => SNOWFLAKE_RE.test(s)),
);

const settings = () => ({ ...DEFAULTS, ...(config.credit || {}) });

/** Discord user IDs of the owners who can award/remove credit, unfreeze wallets, approve limits/giveaways, and confirm gift cards. */
function ownerIds() {
  const fromEnv = parseIdList(process.env.CREDIT_OWNER_IDS);
  if (fromEnv.size) return fromEnv;
  // Support live-only config.json override if present (never committed to public repo).
  const live = config.credit?.ownerIds;
  if (Array.isArray(live) && live.length) return parseIdList(live.join(','));
  return new Set();
}

/** Strict ID-only check. Never checks Discord roles or Administrator permission. */
function isOwner(userOrId) {
  const id = typeof userOrId === 'string' ? userOrId : userOrId?.id;
  if (!id || !SNOWFLAKE_RE.test(id)) return false;
  return ownerIds().has(id);
}

function testers() {
  const fromEnv = parseIdList(process.env.CREDIT_TESTERS);
  if (fromEnv.size) return fromEnv;
  const arr = settings().testers;
  return Array.isArray(arr) && arr.length ? parseIdList(arr.join(',')) : new Set();
}

// ---------- Feature switches (config defaults + live DB overrides) ----------
const SWITCH_MAP = {
  master: 'enabled',
  buying: 'buyingEnabled',
  split: 'splitEnabled',
  pay: 'payEnabled',
  conversion: 'conversionEnabled',
  giftCards: 'giftCardsEnabled',
};

function switchOn(name) {
  const cfgKey = SWITCH_MAP[name];
  if (!cfgKey) return false;
  const live = setting.get(`credit.sw.${name}`);
  if (live === '1') return true;
  if (live === '0') return false;
  return settings()[cfgKey] === true;
}

function setSwitch(name, on) {
  if (!SWITCH_MAP[name]) throw new Error(`Unknown credit switch: ${name}`);
  setting.set(`credit.sw.${name}`, on == null ? null : on ? '1' : '0');
}

const globalFrozen = () => setting.get('credit.global_frozen') === '1';
const globalFrozenReason = () => setting.get('credit.global_frozen_reason') || '';
function setGlobalFrozen(on, reason = '') {
  setting.set('credit.global_frozen', on ? '1' : null);
  setting.set('credit.global_frozen_reason', on ? String(reason || 'Manual freeze') : null);
}

const enabled = () => switchOn('master');

/** True if this user may use the given credit feature right now. */
function canUse(userId, feature = 'buying') {
  if (!enabled() || globalFrozen()) return false;
  if (feature && !switchOn(feature)) return false;
  const t = testers();
  if (t.size && !t.has(String(userId || ''))) return false;
  return true;
}

function switchSummary() {
  return {
    master: switchOn('master'),
    buying: switchOn('buying'),
    split: switchOn('split'),
    pay: switchOn('pay'),
    conversion: switchOn('conversion'),
    giftCards: switchOn('giftCards'),
    globalFrozen: globalFrozen(),
    globalFrozenReason: globalFrozenReason(),
    ownersConfigured: ownerIds().size,
    testersCount: testers().size,
  };
}

// ---------- Limits (all whole cents or milliseconds) ----------
const toCents = (usd) => Math.round(Number(usd) * 100);
const maxBalanceCents = () => toCents(settings().maxBalanceUsd);
const payMinCents = () => toCents(settings().payMinUsd);
const payDailyLimitCents = () => toCents(settings().payDailyLimitUsd);
const payTierLimitsCents = () => (settings().payTierLimitsUsd || [50, 100, 250]).map(toCents);
const payLimitDeclineCooldownMs = () => Number(settings().payLimitDeclineCooldownDays || 7) * 86400000;
const payMinAccountAgeMs = () => Number(settings().payMinAccountAgeDays || 30) * 86400000;
const payMinServerAgeMs = () => Number(settings().payMinServerAgeDays || 7) * 86400000;
const giftCardTransferHoldMs = () => Number(settings().giftCardTransferHoldHours || 24) * 3600000;
const ownerAwardWarnCents = () => toCents(settings().ownerAwardWarnUsd);
const ownerAwardDailyCapCents = () => toCents(settings().ownerAwardDailyCapUsd);
const minCryptoRemainderCents = () => toCents(settings().minCryptoRemainderUsd);
const supplierConversionMinCents = () => toCents(settings().supplierConversionMinUsd);
const supplierConversionMaxCents = () => toCents(settings().supplierConversionMaxUsd);

/**
 * Parses a positive USD dollar string into exact integer cents without float drift.
 * Rejects negatives, zero, NaN, scientific notation, >2 decimal places, and huge values.
 */
function parseStrictCents(raw) {
  if (raw == null) return null;
  const s = String(raw).trim().replace(/^\$\s*/, '');
  if (!/^\d+(?:\.\d{1,2})?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  if (whole.length > 7) return null; // cap well below MAX_SAFE_INTEGER ($9,999,999.99)
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents <= 0) return null;
  return cents;
}

module.exports = {
  DEFAULTS,
  SWITCH_MAP,
  settings,
  ownerIds,
  isOwner,
  testers,
  enabled,
  switchOn,
  setSwitch,
  globalFrozen,
  globalFrozenReason,
  setGlobalFrozen,
  canUse,
  switchSummary,
  maxBalanceCents,
  payMinCents,
  payDailyLimitCents,
  payTierLimitsCents,
  payLimitDeclineCooldownMs,
  payMinAccountAgeMs,
  payMinServerAgeMs,
  giftCardTransferHoldMs,
  ownerAwardWarnCents,
  ownerAwardDailyCapCents,
  minCryptoRemainderCents,
  supplierConversionMinCents,
  supplierConversionMaxCents,
  parseStrictCents,
};
