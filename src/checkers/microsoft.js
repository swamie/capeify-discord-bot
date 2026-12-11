// Code checker that asks Microsoft what a code is, without redeeming it.
// Same call as the owner's own checker: GET purchase.mp.microsoft.com/v7.0/tokenDescriptions/{code}
// with a signed-in account's token. tokenState "Active" means unused.
//
// Tokens: one per line in data/ms-tokens.txt (or the file in codeCheck.microsoft.tokenFile).
// The bot reads them, never prints them, and reloads the file when it changes.
//
// The bot only checks codes suppliers list and codes about to be delivered, one at a time, and waits
// spacingSeconds between uses of the same token. A 429 rests that token for Retry-After (or longer).
const fs = require('node:fs');
const path = require('node:path');
const config = require('../../config.json');

const MS = config.codeCheck?.microsoft || {};
const DATA = path.dirname(process.env.DB_PATH || path.join(__dirname, '..', '..', 'data', 'x'));
const TOKEN_FILE = MS.tokenFile ? path.resolve(MS.tokenFile) : path.join(DATA, 'ms-tokens.txt');
const SAMPLE_FILE = path.join(DATA, 'ms-sample.json');
const SPACING = (MS.spacingSeconds ?? 7.5) * 1000;

let fetchImpl = (...a) => fetch(...a);
const url = (code) => `https://purchase.mp.microsoft.com/v7.0/tokenDescriptions/${encodeURIComponent(code)}?market=${MS.market || 'US'}&language=${MS.language || 'en-US'}`;
let pool = [];
let poolStamp = 0;

function loadTokens() {
  let stat;
  try { stat = fs.statSync(TOKEN_FILE); } catch { pool = []; return pool; }
  if (stat.mtimeMs === poolStamp) return pool;
  poolStamp = stat.mtimeMs;
  const old = new Map(pool.map((t) => [t.value, t]));
  pool = fs.readFileSync(TOKEN_FILE, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    .map((value, i) => Object.assign(old.get(value) || { value, nextUse: 0, restUntil: 0, hits: 0, health: 'untested', checkedAt: 0 }, { n: i + 1 }));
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
  console.warn(`Code checker: Microsoft token #${tok.n} was refused (${status}). It has probably expired.`);
  if (!reported.has(tok.value)) {
    reported.add(tok.value);
    onAlert(`token #${tok.n} (${mask(tok.value)}) stopped working. Add a fresh one with \`/tokens add\`, then \`/tokens remove which:expired\`.`);
  }
  noneLeftCheck();
}
function noneLeftCheck() {
  const tokens = loadTokens();
  const alive = tokens.filter((t) => t.health !== 'expired');
  if (alive.length || Date.now() - lastNoneAlert < 3600000) return;
  lastNoneAlert = Date.now();
  onAlert(tokens.length
    ? 'no Microsoft tokens are working. New listings go to staff review and paid orders wait for staff until you add fresh ones with `/tokens add`.'
    : 'there are no Microsoft tokens loaded. New listings go to staff review and paid orders wait for staff until you add some with `/tokens add`.');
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

let sampled = false;
function saveSample(code, data) {
  if (sampled) return;
  sampled = true;
  const masked = JSON.parse(JSON.stringify(data).split(code).join('XXXXX'));
  try {
    fs.writeFileSync(SAMPLE_FILE, JSON.stringify(masked, null, 2), { mode: 0o600 });
    console.log(`Code checker: saved the first Microsoft response to ${SAMPLE_FILE} (code masked). Item read as: ${findItem(data) ?? 'nothing'}`);
  } catch {}
}

async function checkNow(code) {
  for (let attempt = 0; attempt < 6; attempt++) {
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
    let res;
    try {
      res = await fetchImpl(url(code), {
        headers: { authorization: tok.value }, signal: AbortSignal.timeout(20000),
      });
    } catch {
      continue;
    }
    if (res.status === 429) {
      tok.hits++;
      const ra = Number(res.headers.get('retry-after'));
      tok.restUntil = Date.now() + Math.max(Number.isFinite(ra) ? ra * 1000 : 0, 30000 * tok.hits);
      continue;
    }
    if (res.status === 401 || res.status === 403) {
      markDead(tok, res.status);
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
    const item = findItem(data);
    if (state === 'Active') return { state: 'ok', item, raw: data };
    return { state: 'bad', reason: state.toLowerCase() === 'redeemed' ? 'already redeemed' : `state ${state}`, item, raw: data };
  }
  return { state: 'unknown', reason: 'rate limited' };
}

// ---------- token tools for /tokens ----------
// A made up code in the right shape. Microsoft rejects the token (401/403) before it looks at the code,
// so any other answer means the token itself was accepted.
const PROBE = 'XXXXX-XXXXX-XXXXX-XXXXX-XXXXX';

async function testOne(tok) {
  let res;
  try {
    res = await fetchImpl(url(PROBE), { headers: { authorization: tok.value }, signal: AbortSignal.timeout(20000) });
  } catch {
    return { health: 'no answer' };
  }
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
    out.push({ n: tok.n, masked: mask(tok.value), ...(await testOne(tok)) });
  }
  if (tokens.length && !out.some((r) => r.health === 'working')) noneLeftCheck();
  return out;
});
let TEST_GAP = 2000;

/** Last known state of each token without calling Microsoft. */
const summary = () => loadTokens().map((t) => ({ n: t.n, masked: mask(t.value), health: t.health, checkedAt: t.checkedAt }));

function writeTokens(values) {
  fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
  const header = '# Microsoft tokens for the code checker, one per line. Managed with /tokens. Keep this file private.\n';
  fs.writeFileSync(TOKEN_FILE, header + values.map((v) => `${v}\n`).join(''), { mode: 0o600 });
  fs.chmodSync(TOKEN_FILE, 0o600);
  poolStamp = 0;
}

/** Adds tokens (one per line). Skips blanks and ones already saved. Returns { added, dupes, total }. */
function addTokens(text) {
  const have = loadTokens().map((t) => t.value);
  const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const add = [...new Set(lines)].filter((v) => !have.includes(v));
  if (add.length) writeTokens([...have, ...add]);
  lastNoneAlert = 0;
  return { added: add.length, dupes: lines.length - add.length, total: have.length + add.length };
}

/** Removes tokens. which: 'expired' | 'all' | a token number. Returns how many went. */
function removeTokens(which) {
  const tokens = loadTokens();
  const keep = tokens.filter((t) => (which === 'all' ? false : which === 'expired' ? t.health !== 'expired' : t.n !== Number(which)));
  const gone = tokens.length - keep.length;
  if (gone) writeTokens(keep.map((t) => t.value));
  return gone;
}

module.exports = {
  check: (code) => queued(() => checkNow(code)),
  tokenCount: () => loadTokens().length,
  tokenFile: TOKEN_FILE,
  findItem,
  testAll,
  summary,
  addTokens,
  removeTokens,
  setAlert: (fn) => { onAlert = fn; },
  _test: {
    setFetch: (f) => { fetchImpl = f; },
    reset: () => { pool = []; poolStamp = 0; sampled = false; reported.clear(); lastNoneAlert = 0; TEST_GAP = 0; },
  },
};
