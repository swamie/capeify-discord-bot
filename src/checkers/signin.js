// Gets a fresh WLID token for one Microsoft checker account by signing it in with the real Chrome.
//
//  - Playwright with the installed Google Chrome (channel "chrome"), with a window (headless: false).
//    Microsoft refuses headless browsers. On a server with no screen, run this under xvfb-run -a.
//  - One Chrome profile folder per account, so Microsoft remembers the device and the profile often
//    stays signed in between runs.
//  - Listens for the first "Authorization: WLID1.0=..." header the redeem page sends to Microsoft.
//  - Opens the redeem page with a made-up code so it looks the code up. A made-up code can never reach
//    a confirm step, and this file never clicks anything past "Next", so nothing is ever redeemed.
//
// Errors are SignInError with a kind: "person" (needs a person, eg an extra check), "login" (wrong
// email or password), "code" (wrong 2FA code or secret), "tries" (too many tries, wait), "time"
// (took too long), "token" (signed in but no token seen). Messages never contain secrets.
const crypto = require('node:crypto');
const fs = require('node:fs');
const totp = require('./totp');

class SignInError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

const LIMIT_MS = 150000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Hosts whose WLID header we keep: microsoft.com, *.microsoft.com, *.store-web.dynamics.com */
function tokenHost(url) {
  let h;
  try { h = new URL(url).hostname.toLowerCase(); } catch { return false; }
  return h === 'microsoft.com' || h.endsWith('.microsoft.com') || h.endsWith('.store-web.dynamics.com');
}

const LOGIN_HOSTS = /(^|\.)(login\.live\.com|login\.microsoftonline\.com|account\.live\.com|login\.microsoft\.com)$/i;

/** Signed in once we're back on redeem.microsoft.com or account.microsoft.com, not on a login path. */
function isDone(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  const h = u.hostname.toLowerCase();
  if (!(h === 'redeem.microsoft.com' || h === 'account.microsoft.com')) return false;
  return !/login|signin|oauth|auth\b/i.test(u.pathname + u.search);
}

/** A made-up code in the redeem format (25 characters from Microsoft's code alphabet). Never a real one. */
function madeUpCode() {
  const abc = 'BCDFGHJKMPQRTVWXY2346789';
  return Array.from(crypto.randomBytes(25), (b) => abc[b % abc.length]).join('');
}

// ---------- page reading ----------
const EMAIL = 'input[name="loginfmt"]:visible, input#usernameEntry:visible, input[type="email"]:visible';
const PASSWORD = 'input[name="passwd"]:visible, input#passwordEntry:visible, input[type="password"]:visible';
const OTC = 'input[name="otc"]:visible, input[autocomplete="one-time-code"]:visible, input#idTxtBx_SAOTCC_OTC:visible';
const SUBMIT = '#idSIButton9:visible, button[data-testid="primaryButton"]:visible, button[type="submit"]:visible, input[type="submit"]:visible';
const KMSI_YES = '#acceptButton:visible, #idSIButton9:visible, button[data-testid="primaryButton"]:visible';

async function visible(page, sel) {
  try { return (await page.locator(sel).count()) > 0; } catch { return false; }
}

/** True if the visible email box already holds something (so we're past the email step). */
async function emailFilled(page) {
  try { return Boolean((await page.locator(EMAIL).first().inputValue({ timeout: 1000 })).trim()); } catch { return false; }
}

async function bodyText(page) {
  try { return (await page.locator('body').innerText({ timeout: 2000 })).toLowerCase(); } catch { return ''; }
}

/** Clicks the first visible element whose text matches re. Returns true if it clicked. */
async function clickText(page, re) {
  for (const role of ['button', 'link']) {
    const loc = page.getByRole(role, { name: re });
    try {
      if (await loc.first().isVisible()) { await loc.first().click({ timeout: 3000 }); return true; }
    } catch {}
  }
  const loc = page.getByText(re);
  try {
    if (await loc.first().isVisible()) { await loc.first().click({ timeout: 3000 }); return true; }
  } catch {}
  return false;
}

async function submit(page) {
  try {
    const b = page.locator(SUBMIT).first();
    if (await b.count()) { await b.click({ timeout: 3000 }); return; }
  } catch {}
  await page.keyboard.press('Enter').catch(() => {});
}

// Pages that need a person. Checked after the normal steps, so "other ways to sign in" gets a try first.
const NEEDS_PERSON = [
  [/almost there.*one more step to verify|just one more step to verify/s, 'Microsoft wants a code sent to the account\'s backup email or phone ("almost there"). Finish it by hand once with ms-accounts.sh open'],
  [/help us protect your account|help us secure your account/, 'Microsoft wants an extra check ("help us protect your account")'],
  [/verify your identity|we need to verify|confirm your identity/, 'Microsoft wants to verify the identity (email or SMS code)'],
  [/we (just )?sent a code|enter the code we sent|text me a code|email me a code|send code/, 'Microsoft wants an email or SMS code'],
  [/solve (this|the) puzzle|prove you.re not a robot|let.s prove you.re human|captcha/, 'Microsoft wants a puzzle solved'],
  [/approve (the )?sign.?in request|open your authenticator app and approve|enter the number shown/, 'Microsoft wants a sign in approved in the Authenticator app'],
];
const LOCKED = /account (has been |is )?(locked|suspended)|we.ve (locked|blocked)|your account has been temporarily|account is blocked/;
const TOO_MANY = /too many (tries|attempts|requests)|tried to sign in too many times|try again later/;
const WRONG_LOGIN = /incorrect (account or )?password|your account or password is incorrect|that microsoft account doesn.t exist|couldn.t find an account|enter a valid email|password is incorrect/;
const WRONG_CODE = /that code (didn.t work|is incorrect|wasn.t right)|wrong code|code you entered (isn.t|is not) (right|correct)|incorrect code/;

/** Signs the account in. Resolves when back on the redeem or account page. */
async function signIn(page, acc, deadline) {
  let pwTries = 0;
  let pwAt = 0;
  let codeTries = 0;
  let codeAt = 0;
  let doneSeen = 0;
  let emailAt = 0;
  let idle = 0;
  const clicks = {};
  const once = (k, max = 3) => ((clicks[k] = (clicks[k] || 0) + 1) <= max);

  while (Date.now() < deadline) {
    await sleep(1000);
    const url = page.url();
    if (isDone(url)) {
      // Make sure it's not a "sign in" landing page, and that it stays put for a moment.
      if (await clickText(page, /^sign in$/i)) { doneSeen = 0; continue; }
      if (++doneSeen >= 3) return;
      continue;
    }
    doneSeen = 0;
    const text = await bodyText(page);

    if (LOCKED.test(text)) throw new SignInError('person', 'the account is locked');
    if (TOO_MANY.test(text)) throw new SignInError('tries', 'Microsoft says too many tries, wait before trying again');
    if (pwTries && WRONG_LOGIN.test(text)) throw new SignInError('login', 'wrong email or password');
    if (codeTries && WRONG_CODE.test(text)) throw new SignInError('code', 'wrong 2FA code (check the 2FA secret)');

    // Email box. Don't type it again for 5 seconds, the box stays up a moment after Next.
    // login.microsoftonline.com loads the password box on the email step too (it counts as visible),
    // so an empty email box means it's still the email step even if a password box shows.
    if (await visible(page, EMAIL) && (!(await visible(page, PASSWORD)) || !(await emailFilled(page)))) {
      if (Date.now() - emailAt < 5000) continue;
      if (clicks.email && WRONG_LOGIN.test(text)) throw new SignInError('login', 'wrong email (Microsoft does not know it)');
      if (!once('email', 3)) throw new SignInError('login', 'the email was not accepted');
      emailAt = Date.now();
      await page.locator(EMAIL).first().fill(acc.email);
      await submit(page);
      idle = 0;
      continue;
    }
    // Password box. Don't type it again for 12 seconds, the box stays up a moment after Next.
    if (await visible(page, PASSWORD)) {
      if (Date.now() - pwAt < 12000) continue;
      if (pwTries >= 2) throw new SignInError('login', 'the password page did not move on after 2 tries (wrong email or password?)');
      pwTries++;
      pwAt = Date.now();
      await page.locator(PASSWORD).first().fill(acc.password);
      await submit(page);
      idle = 0;
      continue;
    }
    // Authenticator code box
    if (await visible(page, OTC)) {
      if (Date.now() - codeAt < 8000) continue;
      if (codeTries >= 2) throw new SignInError('code', 'wrong 2FA code (check the 2FA secret)');
      if (!acc.totpSecret) throw new SignInError('person', 'Microsoft asked for a 2FA code but the account has no 2FA secret saved');
      codeTries++;
      const c = await totp.freshCode(acc.totpSecret, 4);
      const boxes = page.locator(OTC);
      if ((await boxes.count()) > 1) {
        await boxes.first().click();
        await page.keyboard.type(c, { delay: 60 });
      } else {
        await boxes.first().fill(c);
      }
      codeAt = Date.now();
      await submit(page);
      idle = 0;
      continue;
    }
    // "Stay signed in?" Yes, so the profile stays signed in.
    if (/stay signed in/.test(text)) {
      try {
        const yes = page.locator(KMSI_YES).first();
        if (await yes.count()) { await yes.click({ timeout: 3000 }); idle = 0; continue; }
      } catch {}
      if (await clickText(page, /^yes$/i)) { idle = 0; continue; }
    }
    // Option list: pick the authenticator app.
    if (once('authapp', 3) && await clickText(page, /use (a verification code|an authenticator app|a code from (my|your) (authenticator|mobile) app)/i)) { idle = 0; continue; }
    // Passwordless prompts: go back to the password.
    if (once('usepw', 3) && await clickText(page, /use your password( instead)?/i)) { idle = 0; continue; }
    if (once('otherways', 2) && await clickText(page, /other ways to sign in|sign in another way|i can.t use my microsoft authenticator app right now/i)) { idle = 0; continue; }
    // Interrupt pages (passkeys, "is your security info still accurate?").
    if (once('looksgood', 2) && await clickText(page, /^looks good!?$/i)) { idle = 0; continue; }
    if (once('skip', 4) && await clickText(page, /^(skip for now|not now|maybe later|no thanks)$/i)) { idle = 0; continue; }

    for (const [re, msg] of NEEDS_PERSON) if (re.test(text)) throw new SignInError('person', msg);
    if (WRONG_LOGIN.test(text)) throw new SignInError('login', 'wrong email or password');

    // Unknown page. After a while with nothing to do, assume it's an extra check.
    if (++idle >= 25) {
      let host = '';
      try { host = new URL(url).hostname; } catch {}
      throw new SignInError('person', `stuck on a page it doesn't know (${host || 'unknown'}), probably an extra check`);
    }
  }
  throw new SignInError('time', 'sign in took longer than 150 seconds');
}

/** Gets the redeem page to look up a made-up code, so it sends the WLID header. */
async function triggerLookup(page, got) {
  const fake = madeUpCode();
  const urls = [
    `https://account.microsoft.com/billing/redeem/${fake}`,
    `https://account.microsoft.com/billing/redeem?code=${fake}`,
    `https://redeem.microsoft.com/${fake}`,
  ];
  for (const u of urls) {
    if (got()) return;
    await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    const end = Date.now() + 8000;
    let typed = false;
    while (Date.now() < end && !got()) {
      await sleep(1000);
      // Reject optional cookies if a banner shows.
      await clickText(page, /^(reject|decline)( all| optional cookies)?$/i).catch(() => {});
      if (!typed && Date.now() > end - 5000) {
        typed = await typeCode(page, fake);
      }
    }
  }
}

/** Types the made-up code into the visible input box (in every frame) and clicks Next. Never clicks anything else. */
async function typeCode(page, fake) {
  for (const frame of page.frames()) {
    try {
      const box = frame.locator('input[type="text"]:visible, input:not([type]):visible').first();
      if (!(await box.count())) continue;
      await box.fill(fake, { timeout: 3000 });
      const next = frame.getByRole('button', { name: /^next$/i }).first();
      if (await next.count()) await next.click({ timeout: 3000 });
      else await box.press('Enter');
      return true;
    } catch {}
  }
  return false;
}

/** Finds the installed Chrome, or a clear error. */
function chromeCheck() {
  if (process.platform !== 'linux') return;
  const paths = ['/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'];
  if (!paths.some((p) => fs.existsSync(p))) throw new SignInError('setup', 'Google Chrome is not installed (run sudo bash scripts/setup-ubuntu.sh)');
}

/**
 * Signs one account in and returns its WLID header ("WLID1.0=...").
 * acc: { email, password, totpSecret }. profile: the account's Chrome profile folder.
 */
async function getToken(acc, profile, { limitMs = LIMIT_MS, onContext } = {}) {
  chromeCheck();
  if (!process.env.DISPLAY && process.platform === 'linux') throw new SignInError('setup', 'no screen. Run it under xvfb-run -a');
  let chromium;
  try { ({ chromium } = require('playwright')); } catch { throw new SignInError('setup', 'Playwright is not installed (npm install)'); }
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });

  const ctx = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: false, viewport: { width: 1280, height: 860 } });
  if (onContext) await onContext(ctx);
  let token = null;
  const got = () => Boolean(token);
  const take = (url, headers) => {
    const v = headers?.authorization;
    if (!token && typeof v === 'string' && v.startsWith('WLID1.0=') && tokenHost(url)) token = v;
  };
  ctx.on('request', (req) => {
    if (token) return;
    take(req.url(), req.headers());
    if (!token) req.allHeaders().then((h) => take(req.url(), h)).catch(() => {});
  });

  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
    const deadline = Date.now() + limitMs;
    await page.goto('https://redeem.microsoft.com/', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    await signIn(page, acc, deadline);
    await triggerLookup(page, got);
    if (!token) throw new SignInError('token', 'signed in, but the page sent no token');
    return token;
  } finally {
    await ctx.close().catch(() => {});
  }
}

module.exports = { getToken, SignInError, tokenHost, isDone, madeUpCode, LIMIT_MS };
