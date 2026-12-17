#!/usr/bin/env node
// Checks the order rules in Orders.tla against the code as it is now.
//
//   npm run verify:orders
//
// 1. Looks for each guard the model depends on in src/, inside the function it belongs to.
// 2. Writes a TLC config with each G_* constant TRUE only if its guard is still in the code.
// 3. Runs TLC over every interleaving of the model. If a rule breaks, prints the steps that break it.
//
// Exit 0: every rule holds. 1: a rule breaks. 2: the model no longer matches the code, or TLC can't run.
// Needs Java 11+ and tla2tools.jar 1.7.4 (set TLA2TOOLS, or it uses ~/.cache/capeify-tla/tla2tools-1.7.4.jar).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const HERE = __dirname;
const JAR = process.env.TLA2TOOLS || path.join(os.homedir(), '.cache', 'capeify-tla', 'tla2tools-1.7.4.jar');
const JAR_SHA256 = '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88';
const JAR_URL = 'https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar';
const RULES = {
  DeliveredOnce: "a paid order's codes go out once",
  NoOverDelivery: 'an order never gets more codes than it was for',
  CodeSoldOnce: 'a code is sold once, to one order',
  DeliveredStays: 'a delivered order stays delivered',
  PaidOrderKept: "the expiry timer or a buyer's cancel never ends an order whose payment was already seen",
};

// ---------- 1. the guards, found by exact text inside their function ----------
/** The text of the function whose first line matches `start`, up to its closing brace at the same indent. */
function body(file, start) {
  const lines = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n');
  const i = lines.findIndex((l) => start.test(l));
  if (i < 0) return null;
  const indent = lines[i].match(/^\s*/)[0];
  const end = lines.findIndex((l, j) => j > i && l.startsWith(`${indent}}`));
  return lines.slice(i, end < 0 ? undefined : end + 1).join('\n');
}

const FN = {
  release: ['src/db.js', /^\s+release\(id, status/],
  rereserve: ['src/db.js', /^\s+rereserve\(id\) \{/],
  topUp: ['src/db.js', /^\s+topUp\(id\) \{/],
  fulfill: ['src/db.js', /^\s+fulfill\(id\) \{/],
  pollPayments: ['src/features/shop.js', /^async function pollPayments\(/],
  expire: ['src/features/shop.js', /^async function expire\(/],
  shopHandle: ['src/features/shop.js', /^async function handle\(/],
};

const GUARDS = {
  G_RELEASE_PENDING: [['release', "WHERE id = ? AND status = 'pending'"]],
  G_RELEASE_UNPAID: [
    ['release', "AND pay_seen_at IS NULL AND COALESCE(last_status, '') != 'check_hold'"],
    ['expire', "orders.release(o.id, 'expired', { unpaid: true })"],
    ['shopHandle', "orders.release(o.id, 'cancelled', { unpaid: true })"],
  ],
  G_REFILL_ENDED: [['rereserve', "!['expired', 'cancelled', 'paid_no_stock'].includes(o.status) || reservedOf(id).length) return false"]],
  G_FULFILL_ONCE: [['fulfill', "if (!o || o.status === 'delivered') return null;"]],
  G_POLL_REREAD: [
    ['pollPayments', 'let o = orders.get(snap.id);'],
    ['pollPayments', "if (!o || !['pending', 'expired', 'cancelled'].includes(o.status)) continue;"],
  ],
  G_NOSTOCK_GUARD: [['pollPayments', "status = 'paid_no_stock' WHERE id = ? AND status IN ('expired', 'cancelled')"]],
  G_TAKE_AVAILABLE: [
    ['rereserve', "WHERE id = ? AND status = 'available'"],
    ['topUp', "WHERE id = ? AND status = 'available'"],
  ],
};

const bodies = {};
for (const [name, [file, start]] of Object.entries(FN)) {
  bodies[name] = body(file, start);
  if (!bodies[name]) {
    console.error(`MODEL OUT OF DATE: can't find ${name} in ${file}. It was renamed or moved: update FN in verify/orders/run.js and check Orders.tla still describes it.`);
    process.exit(2);
  }
}
const present = {};
for (const [g, checks] of Object.entries(GUARDS)) {
  const missing = checks.filter(([fn, text]) => !bodies[fn].includes(text));
  present[g] = !missing.length;
  if (missing.length) console.log(`guard ${g} NOT FOUND: ${missing.map(([fn, text]) => `${fn}() has no \`${text}\``).join('; ')}`);
}

// ---------- 2. TLC ----------
function jarOk() {
  if (!fs.existsSync(JAR)) return false;
  const sum = require('node:crypto').createHash('sha256').update(fs.readFileSync(JAR)).digest('hex');
  return sum === JAR_SHA256;
}
if (!jarOk()) {
  console.error(`tla2tools.jar 1.7.4 not found at ${JAR} (or its checksum is wrong). Get it with:\n  mkdir -p ~/.cache/capeify-tla && curl -sSL -o ~/.cache/capeify-tla/tla2tools-1.7.4.jar ${JAR_URL}\nand Java 11+ (Ubuntu: sudo apt install openjdk-21-jre-headless).`);
  process.exit(2);
}

const scope = 'CONSTANTS Orders = {1}  Codes = {1, 2, 3}';
function config(rules) {
  return [scope, ...Object.keys(GUARDS).map((g) => `  ${g} = ${present[g] ? 'TRUE' : 'FALSE'}`),
    'SPECIFICATION Spec', 'CONSTRAINT Bound', `INVARIANTS ${rules.join(' ')}`, 'CHECK_DEADLOCK FALSE', ''].join('\n');
}

function tlc(rules) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-tlc-'));
  try {
    fs.copyFileSync(path.join(HERE, 'Orders.tla'), path.join(tmp, 'Orders.tla'));
    fs.writeFileSync(path.join(tmp, 'Orders.cfg'), config(rules));
    const r = spawnSync(process.env.JAVA || 'java', ['-XX:+UseParallelGC', '-cp', JAR, 'tlc2.TLC', '-config', 'Orders.cfg', '-workers', 'auto', '-metadir', path.join(tmp, 'meta'), 'Orders.tla'],
      { cwd: tmp, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (r.error) { console.error(`Can't run java: ${r.error.message}. Install Java 11+ (Ubuntu: sudo apt install openjdk-21-jre-headless).`); process.exit(2); }
    return r.stdout + r.stderr;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------- 3. reading a counterexample in the code's words ----------
const SAY = {
  Start: 'Order is open and waiting for payment, its code held for it',
  BuyerPays: 'the buyer\'s payment moves on the chain (unpaid -> confirming -> paid)',
  OtherOrderSells: 'another buyer\'s order takes a code from the shelf and is delivered',
  HoldRunsOut: 'the 30 minute hold runs out',
  PollReadsOrder: 'pollPayments reads the order in orders.watchable() and awaits the chain lookup',
  PollGetsAnswer: 'the chain lookup answers and pollPayments acts on it',
  PollAfterLog: 'pollPayments continues after logging "cancelled, but a payment showed up"',
  PollDelivers: 'deliver() (from pollPayments) finishes its code check and calls orders.fulfill()',
  ExpireLists: 'expireOrders reads orders.expired() and the order is in it',
  ExpireRuns: 'expireOrders reaches the order and calls expire() -> orders.release(..., "expired")',
  BuyerCancels: 'the buyer presses Cancel in the ticket',
  StaffDeliverStarts: 'staff run /order deliver (re-reserving codes if the order had ended)',
  StaffDeliverRuns: '/order deliver calls deliver() (topUp, then the code check, or straight to fulfill with force:true)',
  StaffDeliverFinishes: 'deliver() (from /order deliver) finishes its code check and calls orders.fulfill()',
  StaffPressesForce: 'staff press Force on the held order and the bot defers the reply',
  ForceDelivers: 'Force runs deliver(force) -> topUp and orders.fulfill() at once',
  StaffCancels: 'staff run /order cancel',
};
function trace(out) {
  const states = out.split(/\nState \d+: /).slice(1);
  return states.map((s, i) => {
    const step = s.match(/last = <<"(\w+)", \d+>>/)?.[1] || 'Start';
    const st = s.match(/st \|-> <<"(\w+)">>/)?.[1];
    const chain = s.match(/chain = <<"(\w+)">>/)?.[1];
    const seen = s.match(/seen \|-> <<(TRUE|FALSE)>>/)?.[1] === 'TRUE';
    return `  ${i + 1}. ${SAY[step] || step}  [order ${st}, chain ${chain}${seen ? ', payment seen' : ''}]`;
  }).join('\n');
}

const t0 = Date.now();
const all = tlc(Object.keys(RULES));
if (!/Model checking completed|is violated/.test(all)) {
  console.error(`TLC didn't finish:\n${all.split('\n').filter((l) => /Error|error|Exception|line \d+/.test(l)).slice(0, 15).join('\n')}`);
  process.exit(2);
}
const states = all.match(/([\d,]+) distinct states found/)?.[1];
if (!/is violated/.test(all)) {
  console.log(`PASS: all ${Object.keys(RULES).length} rules hold in every interleaving (${states} states, 1 order, codes 1-3, ${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  for (const [r, say] of Object.entries(RULES)) console.log(`  ok  ${r}: ${say}`);
  process.exit(0);
}
// Something broke: check each rule on its own so every broken one is reported with its shortest path.
let broken = 0;
for (const [r, say] of Object.entries(RULES)) {
  const out = tlc([r]);
  if (!/is violated/.test(out)) { console.log(`  ok    ${r}: ${say}`); continue; }
  broken++;
  console.log(`  FAIL  ${r}: ${say}\n${trace(out)}`);
}
console.log(`\n${broken} rule(s) broken. Missing guards: ${Object.keys(present).filter((g) => !present[g]).join(', ') || 'none'}`);
process.exit(1);
