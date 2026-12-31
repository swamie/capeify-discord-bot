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

// Common currency names, plurals, slang, and symbols -> ISO 4217 3-letter code.
const CURRENCY_ALIASES = {
  // USD
  $: 'USD', us$: 'USD', usd: 'USD', dollar: 'USD', dollars: 'USD', 'us dollar': 'USD', 'us dollars': 'USD', 'united states dollar': 'USD', 'united states dollars': 'USD', bucks: 'USD', buck: 'USD',
  // GBP
  '£': 'GBP', gbp: 'GBP', pound: 'GBP', pounds: 'GBP', quid: 'GBP', sterling: 'GBP', 'pound sterling': 'GBP', 'pounds sterling': 'GBP', 'british pound': 'GBP', 'british pounds': 'GBP', 'great british pound': 'GBP', 'great british pounds': 'GBP', 'uk pound': 'GBP', 'uk pounds': 'GBP',
  // EUR
  '€': 'EUR', eur: 'EUR', euro: 'EUR', euros: 'EUR',
  // AED
  aed: 'AED', dirham: 'AED', dirhams: 'AED', 'uae dirham': 'AED', 'uae dirhams': 'AED', 'emirati dirham': 'AED', 'emirati dirhams': 'AED', dhs: 'AED', dh: 'AED',
  // CAD
  c$: 'CAD', ca$: 'CAD', cad: 'CAD', 'canadian dollar': 'CAD', 'canadian dollars': 'CAD', loonie: 'CAD', loonies: 'CAD',
  // AUD
  a$: 'AUD', au$: 'AUD', aud: 'AUD', 'australian dollar': 'AUD', 'australian dollars': 'AUD', 'aussie dollar': 'AUD', 'aussie dollars': 'AUD',
  // NZD
  nz$: 'NZD', nzd: 'NZD', 'new zealand dollar': 'NZD', 'new zealand dollars': 'NZD', 'kiwi dollar': 'NZD', 'kiwi dollars': 'NZD',
  // CHF
  chf: 'CHF', franc: 'CHF', francs: 'CHF', 'swiss franc': 'CHF', 'swiss francs': 'CHF',
  // JPY
  '¥': 'JPY', 'jp¥': 'JPY', jpy: 'JPY', yen: 'JPY', 'japanese yen': 'JPY',
  // CNY
  'cn¥': 'CNY', cny: 'CNY', rmb: 'CNY', yuan: 'CNY', 'chinese yuan': 'CNY', renminbi: 'CNY',
  // KRW
  '₩': 'KRW', krw: 'KRW', won: 'KRW', 'korean won': 'KRW', 'south korean won': 'KRW',
  // INR
  '₹': 'INR', inr: 'INR', rupee: 'INR', rupees: 'INR', 'indian rupee': 'INR', 'indian rupees': 'INR',
  // SAR / QAR / KWD / BHD / OMR
  sar: 'SAR', riyal: 'SAR', riyals: 'SAR', 'saudi riyal': 'SAR', 'saudi riyals': 'SAR',
  qar: 'QAR', 'qatari riyal': 'QAR', 'qatari riyals': 'QAR',
  kwd: 'KWD', 'kuwaiti dinar': 'KWD', 'kuwaiti dinars': 'KWD',
  bhd: 'BHD', 'bahraini dinar': 'BHD', 'bahraini dinars': 'BHD',
  omr: 'OMR', 'omani rial': 'OMR', 'omani rials': 'OMR',
  // European non-EUR
  pln: 'PLN', zloty: 'PLN', zlotys: 'PLN', 'polish zloty': 'PLN', 'zł': 'PLN',
  sek: 'SEK', 'swedish krona': 'SEK', 'swedish kronor': 'SEK', kronor: 'SEK', krona: 'SEK',
  nok: 'NOK', 'norwegian krone': 'NOK', 'norwegian kroner': 'NOK',
  dkk: 'DKK', 'danish krone': 'DKK', 'danish kroner': 'DKK',
  czk: 'CZK', koruna: 'CZK', 'czech koruna': 'CZK',
  huf: 'HUF', forint: 'HUF', 'hungarian forint': 'HUF',
  ron: 'RON', leu: 'RON', lei: 'RON', 'romanian leu': 'RON',
  try: 'TRY', '₺': 'TRY', lira: 'TRY', 'turkish lira': 'TRY',
  uah: 'UAH', '₴': 'UAH', hryvnia: 'UAH', 'ukrainian hryvnia': 'UAH',
  rub: 'RUB', '₽': 'RUB', ruble: 'RUB', rubles: 'RUB', 'russian ruble': 'RUB',
  // Americas
  mxn: 'MXN', 'mexican peso': 'MXN', 'mexican pesos': 'MXN', peso: 'MXN', pesos: 'MXN',
  brl: 'BRL', r$: 'BRL', real: 'BRL', reais: 'BRL', 'brazilian real': 'BRL', 'brazilian reais': 'BRL',
  ars: 'ARS', 'argentine peso': 'ARS', 'argentine pesos': 'ARS',
  clp: 'CLP', 'chilean peso': 'CLP', 'chilean pesos': 'CLP',
  cop: 'COP', 'colombian peso': 'COP', 'colombian pesos': 'COP',
  pen: 'PEN', sol: 'PEN', soles: 'PEN', 'peruvian sol': 'PEN',
  // Asia-Pacific & Africa & Middle East
  sgd: 'SGD', s$: 'SGD', 'singapore dollar': 'SGD', 'singapore dollars': 'SGD',
  hkd: 'HKD', hk$: 'HKD', 'hong kong dollar': 'HKD', 'hong kong dollars': 'HKD',
  twd: 'TWD', nt$: 'TWD', 'taiwan dollar': 'TWD', 'new taiwan dollar': 'TWD',
  php: 'PHP', '₱': 'PHP', 'philippine peso': 'PHP', 'philippine pesos': 'PHP',
  thb: 'THB', '฿': 'THB', baht: 'THB', 'thai baht': 'THB',
  myr: 'MYR', rm: 'MYR', ringgit: 'MYR', 'malaysian ringgit': 'MYR',
  idr: 'IDR', rp: 'IDR', rupiah: 'IDR', 'indonesian rupiah': 'IDR',
  vnd: 'VND', '₫': 'VND', dong: 'VND', 'vietnamese dong': 'VND',
  pkr: 'PKR', 'pakistani rupee': 'PKR', 'pakistani rupees': 'PKR',
  zar: 'ZAR', rand: 'ZAR', 'south african rand': 'ZAR',
  ngn: 'NGN', '₦': 'NGN', naira: 'NGN', 'nigerian naira': 'NGN',
  egp: 'EGP', 'egyptian pound': 'EGP', 'egyptian pounds': 'EGP',
  ils: 'ILS', '₪': 'ILS', shekel: 'ILS', shekels: 'ILS', 'israeli shekel': 'ILS',
};

function resolveCurrency(rawCur) {
  const cleaned = String(rawCur || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!cleaned) return 'USD';
  if (CURRENCY_ALIASES[cleaned]) return CURRENCY_ALIASES[cleaned];
  if (/^[a-z]{3}$/.test(cleaned)) return cleaned.toUpperCase();
  return null;
}

/**
 * Parses an amount + currency string like "25 GBP", "25 Great British pounds", "£25", "25 AED", "25.50 EUR", or "25".
 * Returns { minorUnits, currency, displayAmount } or null if invalid.
 * minorUnits is always integer hundredths (e.g. 25.50 -> 2550) parsed without floating-point math.
 */
function parseCurrencyAmount(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  // Match either "<currency> <number>" or "<number> <currency>" (with optional spaces/commas).
  let numStr = null;
  let curStr = null;
  const trailing = s.match(/^(\d[\d,]*(?:\.\d{1,2})?)\s*(.*)$/);
  const leading = s.match(/^([^\d\s.,-]+(?:\s+[^\d\s.,-]+)*)\s*(\d[\d,]*(?:\.\d{1,2})?)$/);
  if (trailing) {
    numStr = trailing[1];
    curStr = trailing[2];
  } else if (leading) {
    curStr = leading[1];
    numStr = leading[2];
  } else {
    return null;
  }
  const normalizedNum = numStr.replace(/,/g, '');
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalizedNum)) return null;
  const [wholePart, fracPart = ''] = normalizedNum.split('.');
  const minorUnits = Number(wholePart) * 100 + Number(fracPart.padEnd(2, '0'));
  if (!Number.isSafeInteger(minorUnits) || minorUnits <= 0 || minorUnits > 100_000_000) return null;
  const currency = resolveCurrency(curStr);
  if (!currency) return null;
  const displayAmount = fracPart ? `${Number(wholePart)}.${fracPart.padEnd(2, '0')}` : String(Number(wholePart));
  return { minorUnits, currency, displayAmount };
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
  if (!/^[A-Z]{3}$/.test(cur)) return null;
  if (cur === 'USD') return { rateMicros: ONE_MILLION, rateAt: Date.now(), stale: false };

  const key = `credit.fx.${cur}.USD`;
  const savedRaw = setting.get(key);
  let saved = null;
  try { saved = savedRaw ? JSON.parse(savedRaw) : null; } catch {}

  const now = Date.now();
  if (saved && now - saved.at < CACHE_TTL_MS && saved.rateMicros > 0) {
    return { rateMicros: saved.rateMicros, rateAt: saved.at, stale: false };
  }

  let rateMicros = 0;

  // 1) Try Frankfurter (fast ECB rates for ~30 major currencies).
  try {
    const res = await fetchImpl(`https://api.frankfurter.app/latest?from=${encodeURIComponent(cur)}&to=USD`, { signal: AbortSignal.timeout(8000) });
    if (res.ok) {
      const data = await res.json();
      const num = Number(data?.rates?.USD);
      if (Number.isFinite(num) && num > 0) rateMicros = Math.floor(num * ONE_MILLION);
    } else {
      await discard(res);
    }
  } catch {}

  // 2) Fallback to open.er-api.com (covers 160+ world currencies including AED, SAR, QAR, KWD, PKR, NGN, EGP, etc.).
  if (rateMicros <= 0) {
    try {
      const res = await fetchImpl('https://open.er-api.com/v6/latest/USD', { signal: AbortSignal.timeout(8000) });
      if (res.ok) {
        const data = await res.json();
        const perUsd = Number(data?.rates?.[cur]);
        if (Number.isFinite(perUsd) && perUsd > 0) {
          rateMicros = Math.floor(ONE_MILLION / perUsd);
        }
      } else {
        await discard(res);
      }
    } catch {}
  }

  if (rateMicros > 0) {
    setting.set(key, JSON.stringify({ rateMicros, at: now }));
    return { rateMicros, rateAt: now, stale: false };
  }

  const maxAgeMs = Number(gcSettings().fxFallbackMaxHours || 24) * 3600000;
  if (saved && saved.rateMicros > 0 && now - saved.at < maxAgeMs) {
    return { rateMicros: saved.rateMicros, rateAt: saved.at, stale: true };
  }
  return null;
}

module.exports = {
  ONE_MILLION,
  CURRENCY_ALIASES,
  resolveCurrency,
  parseCurrencyAmount,
  convertDownToCents,
  getUsdRate,
  _test: { setFetch: (fn) => { fetchImpl = fn; } },
};
