// Admin tool for the Microsoft checker accounts. Run it on the server through scripts/ms-accounts.sh,
// never in Discord. Passwords and 2FA secrets are typed here with nothing echoed, saved encrypted
// in data/ms-accounts.enc, and never printed again.
//
//   list               names, state and token age
//   add                asks for a name, email, password and 2FA secret
//   update <name>      change the email, password or 2FA secret (Enter keeps the old one)
//   remove <name>      deletes the account and its Chrome profile
//   open <name>        opens Chrome with that account's profile so you can finish an extra check by hand
//   (renew is handled by ms-accounts.sh, it needs a virtual screen)
const path = require('node:path');
const fs = require('node:fs');
const readline = require('node:readline');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const store = require('../src/checkers/accounts');
const totp = require('../src/checkers/totp');

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); };
    }
    rl.question(question, (a) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(a.trim());
    });
  });
}

const ago = (t) => {
  if (!t) return 'never';
  const m = Math.round((Date.now() - t) / 60000);
  return m < 60 ? `${m}m ago` : `${(m / 60).toFixed(1)}h ago`;
};

function list() {
  const rows = store.load().map(store.view);
  if (!rows.length) { console.log('No accounts yet. Add one with: sudo bash scripts/ms-accounts.sh add'); return; }
  for (const r of rows) {
    const rest = r.restUntil > Date.now() ? `, resting until ${new Date(r.restUntil).toLocaleString()}` : '';
    console.log(`${r.name.padEnd(16)} ${r.state.padEnd(16)} token ${r.hasToken ? ago(r.tokenAt) : 'none'}, last run ${ago(r.lastRunAt)}${rest}`);
    if (r.state !== store.STATES.ok && r.note) console.log(`${''.padEnd(16)} ${r.note}`);
  }
}

async function askSecret(keep) {
  for (;;) {
    const s = await ask(keep ? '2FA secret (Enter keeps the old one, hidden): ' : '2FA secret, the long key from authenticator setup (hidden): ', { hidden: true });
    if (!s && keep) return null;
    if (totp.isSecret(s)) return totp.clean(s);
    console.log("That doesn't look like a 2FA secret. It's the long letters and numbers key (base32), not a 6 digit code.");
  }
}

async function add() {
  const have = store.load();
  let name;
  for (;;) {
    name = await ask('Name for this account (eg checker1, shown in logs and Discord): ');
    if (!/^[a-z0-9_-]{2,24}$/i.test(name)) { console.log('Use 2 to 24 letters, numbers, - or _.'); continue; }
    if (store.find(have, name)) { console.log('That name is taken.'); continue; }
    break;
  }
  const email = await ask('Microsoft email: ');
  if (!/^\S+@\S+\.\S+$/.test(email)) { console.log('That is not an email. Nothing saved.'); return 1; }
  if (have.some((a) => store.normal(a.email) === store.normal(email))) { console.log('That email is already saved under another name. Nothing saved.'); return 1; }
  const password = await ask('Password (hidden): ', { hidden: true });
  if (!password) { console.log('No password. Nothing saved.'); return 1; }
  const totpSecret = await askSecret(false);
  store.update((l) => { l.push({ name, email, password, totpSecret, token: '', tokenAt: 0, state: store.STATES.ok, note: '', fails: 0, restUntil: 0, addedAt: Date.now() }); });
  console.log(`Saved ${name}. Get its first token now with: sudo bash scripts/ms-accounts.sh renew ${name}`);
  return 0;
}

async function update(name) {
  const acc = store.find(store.load(), name);
  if (!acc) { console.log(`No account called ${name}.`); return 1; }
  const email = await ask('New email (Enter keeps the old one): ');
  const password = await ask('New password (Enter keeps the old one, hidden): ', { hidden: true });
  const totpSecret = await askSecret(true);
  store.update((l) => {
    const a = store.find(l, name);
    if (email) a.email = email;
    if (password) a.password = password;
    if (totpSecret) a.totpSecret = totpSecret;
    Object.assign(a, { state: store.STATES.ok, note: '', fails: 0, restUntil: 0 });
  });
  console.log(`Updated ${acc.name}. Test it with: sudo bash scripts/ms-accounts.sh renew ${acc.name}`);
  return 0;
}

function remove(name) {
  let gone = null;
  store.update((l) => {
    const i = l.findIndex((a) => store.normal(a.name) === store.normal(name));
    if (i >= 0) gone = l.splice(i, 1)[0];
  });
  if (!gone) { console.log(`No account called ${name}.`); return 1; }
  fs.rmSync(store.profileDir(gone), { recursive: true, force: true });
  console.log(`Removed ${gone.name} and its Chrome profile.`);
  return 0;
}

async function openProfile(name) {
  const acc = store.find(store.load(), name);
  if (!acc) { console.log(`No account called ${name}.`); return 1; }
  const { chromium } = require('playwright');
  const dir = store.profileDir(acc);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ctx = await chromium.launchPersistentContext(dir, { channel: 'chrome', headless: false, viewport: null, args: ['--start-maximized'] });
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://redeem.microsoft.com/').catch(() => {});
  console.log(`Chrome is open with ${acc.name}'s profile. Sign in, finish the extra check, tick "Stay signed in", then close the Chrome window.`);
  await new Promise((r) => ctx.on('close', r));
  console.log('Chrome closed.');
  return 0;
}

const [cmd, name] = process.argv.slice(2);
(async () => {
  if (cmd === 'list') return list();
  if (cmd === 'add') return add();
  if (cmd === 'update' && name) return update(name);
  if (cmd === 'remove' && name) return remove(name);
  if (cmd === 'open' && name) return openProfile(name);
  console.log('Usage: sudo bash scripts/ms-accounts.sh list | add | update <name> | remove <name> | renew <name> | open <name>');
  return 1;
})().then((c) => process.exit(c || 0), (e) => { console.log(`error: ${String(e?.message || e).split('\n')[0].slice(0, 160)}`); process.exit(1); });
