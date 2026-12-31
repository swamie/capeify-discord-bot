// Live FX rate lookup with 24-hour cached fallback (integer micros, rounded down to the cent).
// Never uses floating-point arithmetic for final cent amounts.
const { setting } = require('../db');
const { httpFetch, discard } = require('../net');
const creditConfig = require('./config');

const ONE_MILLION = 1_000_000;
const CACHE_TTL_MS = 10 * 60000; // refresh live rate at most every 10 minutes
let fetchImpl = (...a) => httpFetch(...a);

function gcSettings() {
  return creditConfig.settings().giftCards || {};
}

/** Converts minor currency units (e.g. pence) to USD cents using rateMicros, rounded DOWN to the cent. */
function convertDownToCents(minorUnits, rateMicros) {
  if (!Number.isSafeInteger(minorUnits) || minorUnits <= 0) return 0;
  if (!Number.isSafeInteger(rateMicros) || rateMicros <= 0) return 0;
  return Math.floor((minorUnits * rateMicros) / ONE_MILLION);
}

/** Returns { rateMicros, rateAt, stale } or null if no live rate and cached rate is older than 24h. */
async function getUsdRate(currency) {
  const cur = String(currency || 'USD').toUpperCase();
  if (cur === 'USD') return { rateMicros: ONE_MILLION, rateAt: Date.now(), stale: false };

  const key = `credit.fx.${cur}.USD`;
  const savedRaw = setting.get(key);
  let saved = null;
  try { saved = savedRaw ? JSON.parse(savedRaw) : null; } catch {}

  const now = Date.now();
  if (saved && now - saved.at < CACHE_TTL_MS && saved.rateMicros > 0) {
    return { rateMicros: saved.rateMicros, rateAt: saved.at, stale: false };
  }

  try {
    const res = await fetchImpl(`https://api.frankfurter.app/latest?from=${encodeURIComponent(cur)}&to=USD`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) { await discard(res); throw new Error(`FX HTTP ${res.status}`); }
    const data = await res.json();
    const num = Number(data?.rates?.USD);
    if (!Number.isFinite(num) || num <= 0) throw new Error('FX missing USD rate');
    const rateMicros = Math.floor(num * ONE_MILLION);
    setting.set(key, JSON.stringify({ rateMicros, at: now }));
    return { rateMicros, rateAt: now, stale: false };
  } catch (e) {
    const maxAgeMs = Number(gcSettings().fxFallbackMaxHours || 24) * 3600000;
    if (saved && saved.rateMicros > 0 && now - saved.at < maxAgeMs) {
      return { rateMicros: saved.rateMicros, rateAt: saved.at, stale: true };
    }
    return null;
  }
}

module.exports = {
  ONE_MILLION,
  convertDownToCents,
  getUsdRate,
  _test: { setFetch: (fn) => { fetchImpl = fn; } },
};
