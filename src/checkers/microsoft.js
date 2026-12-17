// Code checker that asks Microsoft what a code is, without redeeming it.
// Same call as the owner's own checker: GET purchase.mp.microsoft.com/v7.0/tokenDescriptions/{code}
// with a signed-in account's token. tokenState "Active" means unused.
//
// Tokens: one per line in data/ms-tokens.txt (or the file in codeCheck.microsoft.tokenFile).
// The bot reads them, never prints them, and reloads the file when it changes.
//
// The bot only checks codes suppliers list and codes about to be delivered. Every token works on its own, side by
// side with the others: each check books the token that's free soonest and waits spacingSeconds between uses of the
// same token, so N tokens check about N codes per spacing. A 429 rests that token for Retry-After (or longer).
const fs = require('node:fs');
const path = require('node:path');
const config = require('../../config.json');
const accounts = require('./accounts');

const MS = config.codeCheck?.microsoft || {};
const DATA = path.dirname(process.env.DB_PATH || path.join(__dirname, '..', '..', 'data', 'x'));
const TOKEN_FILE = MS.tokenFile ? path.resolve(MS.tokenFile) : path.join(DATA, 'ms-tokens.txt');
const SAMPLE_FILE = path.join(DATA, 'ms-sample.json');
// Measured 2026-12-17 on one token: 1 and 2 checks a second were fine, 4 a second got 429s after about 10.
const SPACING = (MS.spacingSeconds ?? 0.75) * 1000;

const { httpFetch, discard } = require('../net');
let fetchImpl = (...a) => httpFetch(...a);
const url = (code) => `https://purchase.mp.microsoft.com/v7.0/tokenDescriptions/${encodeURIComponent(code)}?market=${MS.market || 'US'}&language=${MS.language || 'en-US'}`;
let pool = [];
let manualStamp = -1;
let manual = [];

// Account tokens older than this are skipped (a WLID token lasts about 24 hours).
const RENEW = MS.renew || {};
const MAX_AGE = (RENEW.tokenMaxAgeHours ?? 22) * 3600000;
const ALERT_AFTER = (RENEW.alertAfterHours ?? 13) * 3600000;

function readManual() {
  let stat;
  try { stat = fs.statSync(TOKEN_FILE); } catch { manual = []; manualStamp = 0; return manual; }
  if (stat.mtimeMs === manualStamp) return manual;
  manualStamp = stat.mtimeMs;
  manual = fs.readFileSync(TOKEN_FILE, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  return manual;
}

/**
 * Every usable token: the ones added by hand with /tokens add (data/ms-tokens.txt, numbered #1, #2...)
 * plus the fresh ones the renewer saved for each checker account (named after the account).
 * The bot only reads these. It never signs in.
 */
function loadTokens() {
  const old = new Map(pool.map((t) => [t.value, t]));
  const fresh = (t) => ({ nextUse: 0, restUntil: 0, hits: 0, health: 'untested', checkedAt: 0, ...t });
  const now = Date.now();
  const list = [];
  const seen = new Set();
  readManual().forEach((value, i) => {
    if (seen.has(value)) return;
    seen.add(value);
    list.push(Object.assign(old.get(value) || fresh({ value }), { n: i + 1, source: 'manual', label: `#${i + 1}` }));
  });
  for (const a of accounts.forBot()) {
    if (!a.token || seen.has(a.token) || now - a.tokenAt > MAX_AGE) continue;
    seen.add(a.token);
    list.push(Object.assign(old.get(a.token) || fresh({ value: a.token }), { n: null, source: 'account', account: a.name, label: a.name, tokenAt: a.tokenAt }));
  }
  pool = list;
  return pool;
}

// ---------- staff alerts ----------
// index.js sets onAlert to post in the staff log. Each dead token is reported once, "no working tokens" at most hourly.
let onAlert = () => {};
let lastNoneAlert = 0;
const reported = new Set();
function markDead(tok, status) {
  tok.health = 'expired';
  tok.checkedAt = Date.now();
  tok.restUntil = Date.now() + 10 * 60000;
  console.warn(`Code checker: Microsoft token ${tok.label} was refused (${status}). It has probably expired.`);
  if (!reported.has(tok.value)) {
    reported.add(tok.value);
    onAlert(tok.source === 'account'
      ? `the token for account **${tok.account}** was refused. The next renewal run replaces it. To renew now, on the server: \`sudo bash scripts/ms-accounts.sh renew ${tok.account}\``
      : `token #${tok.n} (${mask(tok.value)}) stopped working. Add a fresh one with \`/tokens add\`, then \`/tokens remove which:expired\`.`);
  }
  noneLeftCheck();
}
function noneLeftCheck() {
  const tokens = loadTokens();
  const alive = tokens.filter((t) => t.health !== 'expired');
  if (alive.length || Date.now() - lastNoneAlert < 3600000) return;
  lastNoneAlert = Date.now();
  const fix = 'Check the checker accounts on the server (`sudo bash scripts/ms-accounts.sh list`) or add tokens by hand with `/tokens add`.';
  onAlert(tokens.length
    ? `no Microsoft tokens are working. New listings go to staff review and paid orders wait for staff. ${fix}`
    : `there are no Microsoft tokens loaded. New listings go to staff review and paid orders wait for staff. ${fix}`);
}

/** Shows only the end of a token, eg "…a1b2". */
const mask = (v) => `…${String(v).slice(-4)}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One check at a time, so the bot never hammers the API.
let chain = Promise.resolve();
const queued = (fn) => {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
};

/** Pulls the product name out of the response. codeCheck.microsoft.itemPath (eg "products.0.title") wins if set. */
function findItem(data) {
  if (MS.itemPath) {
    const v = MS.itemPath.split('.').reduce((o, k) => (o == null ? o : o[k]), data);
    return typeof v === 'string' ? v : null;
  }
  const found = [];
  const walk = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 6) return;
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === 'string' && /title|productname|skuname|^name$/i.test(k) && v.length < 120) found.push(v);
      else if (typeof v === 'object') walk(v, depth + 1);
    }
  };
  walk(data, 0);
  return found.find((s) => /cape/i.test(s)) || found[0] || null;
}

/** Every title-like string in the reply (a cape name, if Microsoft sends one). */
function findNames(data) {
  const found = [];
  const walk = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 6) return;
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === 'string' && /title|productname|skuname|^name$/i.test(k) && v.length < 120) found.push(v);
      else if (typeof v === 'object') walk(v, depth + 1);
    }
  };
  walk(data, 0);
  return [...new Set(found)];
}

/** Splits "9NXCM2N25KB0/0010" into { productId, skuId }. */
function splitSku(v) {
  if (typeof v !== 'string') return null;
  const m = /^([0-9A-Z]{12})(?:\/([0-9A-Z]{4}))?$/i.exec(v.trim());
  return m ? { productId: m[1].toUpperCase(), skuId: m[2] ? m[2].toUpperCase() : null } : null;
}

/**
 * The product and SKU ids in the reply, eg { productId: '9NXCM2N25KB0', skuId: '0010' }.
 * Microsoft's tokenDescriptions reply looks like:
 *   { "assetId": "9NXCM2N25KB0/0010", "universalStoreSkuId": "9NXCM2N25KB0/0010", "universalStoreBigIds": [], "tokenState": "Active", ... }
 */
function findIds(data) {
  if (data && typeof data === 'object') {
    for (const k of ['universalStoreSkuId', 'assetId']) {
      const ids = splitSku(data[k]);
      if (ids) return ids;
    }
    const big = Array.isArray(data.universalStoreBigIds) ? data.universalStoreBigIds.map(splitSku).find(Boolean) : null;
    if (big) return big;
  }
  let found = null;
  const walk = (o, depth) => {
    if (found || !o || typeof o !== 'object' || depth > 6) return;
    if (!Array.isArray(o)) {
      const keys = Object.keys(o);
      const pk = keys.find((k) => /^(productid|bigid)$/i.test(k));
      if (pk && typeof o[pk] === 'string' && o[pk]) {
        const sk = keys.find((k) => /^skuid$/i.test(k));
        found = { productId: o[pk], skuId: sk && typeof o[sk] === 'string' && o[sk] ? o[sk] : null };
        return;
      }
    }
    for (const v of Object.values(o)) walk(v, depth + 1);
  };
  walk(data, 0);
  return found;
}

// Store catalog lookup: product id -> name. Public, no token needed. Cached for the life of the bot.
const catalog = new Map();
async function catalogName(ids) {
  if (!ids?.productId || MS.catalogLookup === false) return null;
  const key = `${ids.productId}/${ids.skuId || ''}`;
  if (catalog.has(key)) return catalog.get(key);
  let name = null;
  try {
    const res = await fetchImpl(`https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=${encodeURIComponent(ids.productId)}&market=${MS.market || 'US'}&languages=${MS.language || 'en-US'}`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) { await discard(res); return null; }
    const data = await res.json();
    const prod = data?.Products?.[0] || data?.Product;
    const sku = ids.skuId && prod?.DisplaySkuAvailabilities?.find((d) => d?.Sku?.SkuId === ids.skuId)?.Sku;
    const names = [sku?.LocalizedProperties?.[0]?.SkuTitle, prod?.LocalizedProperties?.[0]?.ProductTitle].filter(Boolean);
    name = names.find((n) => /cape/i.test(n)) || names[0] || null;
  } catch {
    return null;
  }
  catalog.set(key, name);
  return name;
}

/** Everything the reply tells us about what the code is: { item, names, ids }. */
async function describe(data) {
  const ids = findIds(data);
  const names = findNames(data);
  const fromCatalog = await catalogName(ids);
  if (fromCatalog) names.push(fromCatalog);
  return { item: findItem(data), names: [...new Set(names)], ids, catalogName: fromCatalog };
}

let sampled = false;
function saveSample(code, data) {
  if (sampled) return;
  sampled = true;
  const masked = JSON.parse(JSON.stringify(data).split(code).join('XXXXX'));
  try {
    fs.writeFileSync(SAMPLE_FILE, JSON.stringify(masked, null, 2), { mode: 0o600 });
    console.log(`Code checker: saved the first Microsoft response to ${SAMPLE_FILE} (code masked). Product id: ${findIds(data) ? `${findIds(data).productId}/${findIds(data).skuId || ''}` : 'none'}`);
  } catch {}
}

async function checkNow(code) {
  let sent = 0; // requests actually sent for this code
  let down = 0; // ones Microsoft didn't answer at all
  for (let loop = 0; loop < 30 && sent < 6; loop++) {
    const tokens = loadTokens();
    if (!tokens.length) { noneLeftCheck(); return { state: 'unknown', reason: 'no Microsoft tokens loaded' }; }
    const now = Date.now();
    const alive = tokens.filter((t) => t.health !== 'expired' || now >= t.restUntil);
    if (!alive.length) { noneLeftCheck(); return { state: 'unknown', reason: 'no working Microsoft tokens' }; }
    const ready = alive.filter((t) => now >= t.restUntil);
    if (!ready.length) {
      const wait = Math.min(...alive.map((t) => t.restUntil)) - now;
      if (wait > 60000) return { state: 'unknown', reason: 'all tokens are resting after rate limits' };
      await sleep(wait);
      continue;
    }
    const tok = ready.reduce((a, b) => (a.nextUse <= b.nextUse ? a : b));
    const at = Math.max(now, tok.nextUse);
    tok.nextUse = at + SPACING;
    if (at > now) await sleep(at - now);
    // The token may have been rate limited or refused while this request waited its turn: pick another, don't send.
    if (Date.now() < tok.restUntil) continue;
    let res;
    sent++;
    try {
      res = await fetchImpl(url(code), {
        headers: { authorization: tok.value }, signal: AbortSignal.timeout(20000),
      });
    } catch {
      // No answer (timeout, network). Twice in a row for one code means Microsoft is down: stop, don't wait minutes.
      if (++down >= 2) return { state: 'unknown', reason: 'Microsoft is not answering' };
      continue;
    }
    if (!res.ok) await discard(res); // the body of a refusal isn't needed; read it so the connection is freed
    if (res.status === 429) {
      // Only the first 429 counts towards a longer rest: requests already on their way get the same answer.
      if (Date.now() >= tok.restUntil) tok.hits++;
      const ra = Number(res.headers.get('retry-after'));
      tok.restUntil = Math.max(tok.restUntil, Date.now() + Math.max(Number.isFinite(ra) ? ra * 1000 : 0, 30000 * tok.hits));
      continue;
    }
    if (res.status === 401 || res.status === 403) {
      if (tok.health !== 'expired') markDead(tok, res.status);
      continue;
    }
    tok.health = 'working';
    tok.checkedAt = Date.now();
    if (res.status === 404 || res.status === 400) return { state: 'bad', reason: 'not a valid code' };
    if (!res.ok) return { state: 'unknown', reason: `Microsoft ${res.status}` };
    tok.hits = 0;
    const data = await res.json().catch(() => null);
    if (!data) return { state: 'unknown', reason: 'unreadable reply' };
    saveSample(code, data);
    const state = String(data.tokenState || 'Unknown');
    const what = { ...(await describe(data)), raw: data };
    if (state === 'Active') return { state: 'ok', ...what };
    return { state: 'bad', reason: state.toLowerCase() === 'redeemed' ? 'already redeemed' : `state ${state}`, ...what };
  }
  return { state: 'unknown', reason: 'rate limited' };
}

// ---------- token tools for /tokens ----------
// A made up code in the right shape. Microsoft rejects the token (401/403) before it looks at the code,
// so any other answer means the token itself was accepted.
const PROBE = 'XXXXX-XXXXX-XXXXX-XXXXX-XXXXX';

async function testOne(tok) {
  if (Date.now() < tok.restUntil && tok.health !== 'expired') return { health: 'rate limited' };
  const now = Date.now();
  const at = Math.max(now, tok.nextUse || 0);
  tok.nextUse = at + SPACING;
  if (at > now) await sleep(at - now);
  let res;
  try {
    res = await fetchImpl(url(PROBE), { headers: { authorization: tok.value }, signal: AbortSignal.timeout(20000) });
  } catch {
    return { health: 'no answer' };
  }
  await discard(res); // a test only needs the status
  if (res.status === 401 || res.status === 403) {
    markDead(tok, res.status);
    return { health: 'expired', http: res.status };
  }
  if (res.status === 429) {
    tok.hits++;
    const ra = Number(res.headers.get('retry-after'));
    tok.restUntil = Date.now() + Math.max(Number.isFinite(ra) ? ra * 1000 : 0, 30000 * tok.hits);
    return { health: 'rate limited', http: 429 };
  }
  if (res.status >= 500) return { health: 'no answer', http: res.status };
  tok.health = 'working';
  tok.checkedAt = Date.now();
  tok.restUntil = 0;
  reported.delete(tok.value);
  return { health: 'working', http: res.status };
}

/** Tests every token, a couple of seconds apart. Returns [{ n, masked, health, http }]. Never returns token values. */
const testAll = () => queued(async () => {
  const out = [];
  const tokens = loadTokens();
  for (const [i, tok] of tokens.entries()) {
    if (i) await sleep(TEST_GAP);
    out.push({ n: tok.n, label: tok.label, source: tok.source, masked: mask(tok.value), ...(await testOne(tok)) });
  }
  if (tokens.length && !out.some((r) => r.health === 'working')) noneLeftCheck();
  return out;
});
let TEST_GAP = 2000;

/** Last known state of each token without calling Microsoft. */
const summary = () => loadTokens().map((t) => ({ n: t.n, label: t.label, source: t.source, masked: mask(t.value), health: t.health, checkedAt: t.checkedAt }));

function writeTokens(values) {
  fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
  const header = '# Microsoft tokens for the code checker, one per line. Managed with /tokens. Keep this file private.\n';
  fs.writeFileSync(TOKEN_FILE, header + values.map((v) => `${v}\n`).join(''), { mode: 0o600 });
  fs.chmodSync(TOKEN_FILE, 0o600);
  manualStamp = -1;
}

/** Adds tokens (one per line). Skips blanks and ones already saved. Returns { added, dupes, total }. */
function addTokens(text) {
  const have = [...readManual()];
  const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const add = [...new Set(lines)].filter((v) => !have.includes(v));
  if (add.length) writeTokens([...have, ...add]);
  lastNoneAlert = 0;
  return { added: add.length, dupes: lines.length - add.length, total: have.length + add.length };
}

/** Removes tokens. which: 'expired' | 'all' | a token number. Returns how many went. */
function removeTokens(which) {
  const tokens = loadTokens().filter((t) => t.source === 'manual');
  const keep = tokens.filter((t) => (which === 'all' ? false : which === 'expired' ? t.health !== 'expired' : t.n !== Number(which)));
  const gone = tokens.length - keep.length;
  if (gone) writeTokens(keep.map((t) => t.value));
  return gone;
}

// ---------- checker account alerts ----------
// One alert when an account needs attention, and one when no account has a fresh token
// (the renewal failed several runs in a row). Remembered in data/ms-alerts.json so a restart doesn't repeat them.
const ALERT_FILE = path.join(DATA, 'ms-alerts.json');
function alertMemory() {
  try { return JSON.parse(fs.readFileSync(ALERT_FILE, 'utf8')); } catch { return { accounts: {}, stale: false }; }
}
function saveAlertMemory(m) {
  try { fs.writeFileSync(ALERT_FILE, JSON.stringify(m), { mode: 0o600 }); } catch {}
}

/** Safe view of the checker accounts (no secrets, no tokens). */
const accountSummary = () => accounts.forBot().map(({ token, ...v }) => ({ ...v, fresh: Boolean(token) && Date.now() - v.tokenAt <= ALERT_AFTER }));

function accountAlerts() {
  const list = accounts.forBot();
  const mem = alertMemory();
  mem.accounts ||= {};
  let changed = false;
  for (const a of list) {
    const key = a.state === accounts.STATES.ok ? '' : `${a.state}:${a.note}`;
    if ((mem.accounts[a.name] || '') === key) continue;
    mem.accounts[a.name] = key;
    changed = true;
    if (key) onAlert(`checker account **${a.name}** stopped working: ${a.note || 'needs attention'}. The renewer skips it until it's fixed. See MS-TOKENS.md, "Fixing an account".`);
  }
  for (const name of Object.keys(mem.accounts)) if (!list.some((a) => a.name === name)) { delete mem.accounts[name]; changed = true; }
  const now = Date.now();
  const stale = list.length > 0 && !list.some((a) => a.token && now - a.tokenAt <= ALERT_AFTER);
  if (stale !== Boolean(mem.stale)) {
    mem.stale = stale;
    changed = true;
    if (stale) onAlert(`no checker account has a token from the last ${Math.round(ALERT_AFTER / 3600000)} hours, so the 6 hour renewal has failed several times in a row. On the server: \`sudo bash scripts/ms-accounts.sh list\` and \`sudo journalctl -u capeify-ms-renew -n 50\`.`);
  }
  if (changed) saveAlertMemory(mem);
}

module.exports = {
  // No global queue: each call books the token that's free soonest (synchronously, so parallel calls spread out).
  check: (code) => checkNow(code),
  tokenCount: () => loadTokens().length,
  spacingMs: SPACING,
  tokenFile: TOKEN_FILE,
  findItem,
  findIds,
  splitSku,
  findNames,
  testAll,
  summary,
  addTokens,
  removeTokens,
  accountSummary,
  accountAlerts,
  setAlert: (fn) => { onAlert = fn; },
  _test: {
    setFetch: (f) => { fetchImpl = f; },
    reset: () => { pool = []; manualStamp = -1; manual = []; accounts._test.reset(); try { fs.rmSync(ALERT_FILE, { force: true }); } catch {} sampled = false; catalog.clear(); reported.clear(); lastNoneAlert = 0; TEST_GAP = 0; },
  },
};
