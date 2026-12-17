const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DATA = path.dirname(process.env.DB_PATH || path.join(__dirname, '..', '..', 'data', 'x'));
const FILE = process.env.MS_ACCOUNTS_FILE || path.join(DATA, 'ms-accounts.enc');
const PROFILES = path.join(DATA, 'ms-profiles');
const STATES = { ok: 'ok', attention: 'needs attention' };

function key() {
  const k = process.env.CODE_SECRET;
  if (!k || k.length < 16) throw new Error('Set CODE_SECRET in .env first.');
  return crypto.createHash('sha256').update(`capeify-ms-accounts:${k}`).digest();
}

function seal(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return JSON.stringify({ v: 1, data: [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.') });
}

function open(text) {
  const { data } = JSON.parse(text);
  const [iv, tag, enc] = data.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(enc), d.final()]).toString('utf8'));
}

function load() {
  let text;
  try { text = fs.readFileSync(FILE, 'utf8'); } catch { return []; }
  try {
    return open(text).accounts || [];
  } catch {
    throw new Error(`Can't read ${FILE}. Was CODE_SECRET in .env changed?`);
  }
}

function save(accounts) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, seal({ accounts }), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
  fs.chmodSync(FILE, 0o600);
}

function withLock(fn) {
  const lock = `${FILE}.lock`;
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const until = Date.now() + 15000;
  for (;;) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
      break;
    } catch {
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 60000) fs.rmSync(lock, { force: true }); } catch {}
      if (Date.now() > until) throw new Error('The account file is busy. Try again in a moment.');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  try { return fn(); } finally { fs.rmSync(lock, { force: true }); }
}

function update(fn) {
  return withLock(() => {
    const list = load();
    const r = fn(list);
    save(list);
    return r;
  });
}

const normal = (name) => String(name || '').trim().toLowerCase();
const find = (list, name) => list.find((a) => normal(a.name) === normal(name));

const profileDir = (acc) => path.join(PROFILES, crypto.createHash('sha256').update(normal(acc.email)).digest('hex').slice(0, 16));

const view = (a) => ({
  name: a.name,
  state: a.state || STATES.ok,
  note: a.note || '',
  hasToken: Boolean(a.token),
  tokenAt: a.tokenAt || 0,
  lastRunAt: a.lastRunAt || 0,
  lastResult: a.lastResult || '',
  restUntil: a.restUntil || 0,
});

let cache = { stamp: -1, list: [] };
function forBot() {
  let stat;
  try { stat = fs.statSync(FILE); } catch { cache = { stamp: 0, list: [] }; return cache.list; }
  if (stat.mtimeMs === cache.stamp) return cache.list;
  try {
    cache = { stamp: stat.mtimeMs, list: load().map((a) => ({ ...view(a), token: a.token || '' })) };
  } catch (e) {
    console.warn(`Code checker: ${e.message}`);
    cache = { stamp: stat.mtimeMs, list: [] };
  }
  return cache.list;
}

module.exports = { FILE, PROFILES, STATES, load, save, update, find, normal, profileDir, view, forBot, _test: { reset: () => { cache = { stamp: -1, list: [] }; } } };
