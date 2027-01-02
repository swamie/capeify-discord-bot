// Website orders as staff see them: reports from the order page, refunds and replacements, and every message they are named in.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-webstaff-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';
const config = require('../config.json');

const { products, codes, orders, suppliers, funds, trust, setting, db } = require('../src/db');
const { withFee } = require('../src/fees');
const codecheck = require('../src/codecheck');
const payments = require('../src/payments');
const guild = require('../src/guild');
const shop = require('../src/features/shop');
const vet = require('../src/features/trust');
const sup = require('../src/features/suppliers');
const commands = require('../src/commands');
const { viewOrder } = require('../src/store/server');

for (const [k, v] of Object.entries({ logActions: 'actions', logOrders: 'orders', logSuppliers: 'suppliers', staffRole: '777' })) guild.set(k, v);
guild.PAYERS.add('9');
guild.MARK_PAID.add('9');
const staff = { permissions: { has: () => true }, roles: { cache: new Map() } };

const flat = (list) => list.flatMap((c) => [c, ...flat(c.components || [])]);
const parts = (p) => flat(JSON.parse(JSON.stringify(p.components || [])));
const words = (p) => [p.content, ...parts(p).map((c) => c.content)].filter(Boolean).join('\n');
const buttons = (p) => parts(p).filter((c) => c.type === 2).map((c) => c.custom_id);

// Every message the bot sends anywhere, edits and replies included.
let said = [];
const everSaid = [];
const refuse = new Set();
const say = (to, p) => { const m = { to, text: words(p), payload: p }; said.push(m); everSaid.push(m); return { id: `m${everSaid.length}`, channelId: to }; };
const client = {
  user: { id: 'bot' },
  channels: { fetch: async (id) => ({ id, send: async (p) => { if (refuse.has(id)) throw new Error('refused'); return say(id, p); }, messages: { fetch: async (mid) => ({ id: mid, edit: async (p) => say(`edit:${mid}`, p) }) } }) },
  users: { fetch: async (id) => { if (!/^\d+$/.test(id)) throw new Error('Invalid Form Body'); return { id, username: `u${id}`, send: async (p) => say(`dm:${id}`, p) }; }, cache: new Map() },
};
const to = (where) => said.filter((m) => m.to === where).map((m) => m.text);
const interaction = (over) => ({
  client, user: { id: '9' }, member: staff, guild: { members: { fetch: async () => ({ roles: { remove: async () => {} } }) } },
  reply: async (p) => say('reply', p), editReply: async (p) => say('reply', p), followUp: async (p) => say('reply', p), deferUpdate: async () => {}, deferReply: async () => {}, ...over,
});
const press = (customId) => vet.handle(interaction({ customId }));
const command = (name, sub, args) => commands.run(interaction({ commandName: name, options: {
  getSubcommand: () => sub, getInteger: (k) => args[k] ?? null, getString: (k) => args[k] ?? null, getUser: (k) => args[k] ?? null, getBoolean: (k) => args[k] ?? null } }));

const bad = new Set();
codecheck.checkOrder = async (orderId) => {
  const rows = db.prepare(`SELECT * FROM codes WHERE order_id = ? AND status = 'reserved'`).all(orderId);
  return { good: rows.filter((r) => !bad.has(r.id)), bad: rows.filter((r) => bad.has(r.id)).map((row) => ({ row, why: 'live', detail: 'already redeemed' })), unknown: [] };
};
const chain = new Map(); // order id -> what the wallet answers
let strays = [];
Object.assign(payments.providers.wallet, { check: async (o) => chain.get(o.id) || 'waiting', paymentInfo: async () => null, strays: async () => strays.splice(0), markStray: () => {} });

before(() => { config.shop.supplierHoldHours = 0; config.trust.newSupplierHoldHours = 0; });
after(() => fs.rmSync(dir, { recursive: true, force: true }));
beforeEach(() => { said = []; refuse.clear(); });

let n = 0;
/** An open website order. sellers: who listed each code, cheapest first. */
function webOrder(sellers = ['501'], { price = 2000, status = null } = {}) {
  n++;
  const pid = products.add(`Staff Cape ${n}`, '', '');
  sellers.forEach((s, i) => {
    if (s !== 'house' && !suppliers.get(s)) suppliers.setStatus(s, 'approved');
    codes.add(pid, s, price, [`STAFF-${n}-${i}`]);
  });
  const o = orders.reserve(`web:r${n}`, pid, sellers.length, 'ltc', 30, { source: 'web', webTokenHash: `h${n}`, webIpHash: `ip${n}` });
  orders.update(o.id, { provider: 'wallet', payment_id: `ltc:${o.id}:1`, pay_address: 'ltc1', pay_amount: '0.1', last_status: 'waiting' });
  if (status) orders.release(o.id, status, { unpaid: true });
  return { id: o.id, pid };
}
async function delivered(...a) {
  const o = webOrder(...a);
  await shop.deliver(client, o.id, { force: true });
  said = [];
  return o;
}
const report = (id, message = 'already used') => shop.webProblem(client, orders.get(id), message);
const openReports = (id) => db.prepare(`SELECT * FROM reports WHERE order_id = ? AND status = 'open' ORDER BY id`).all(id);
const view = (id) => viewOrder(orders.get(id));

test('Get staff on a delivered order opens a report, stops the payout and warns on the open payout card, even with no hold on the money', async () => {
  const { id } = await delivered(['601']);
  assert.equal(suppliers.get('601').balance_cents, 1800, 'already in their balance');
  const pid = suppliers.requestPayout('601', 1000, 'ltc', 'ltc1addr');
  suppliers.setPayoutMsg(pid, 'actions:card1');
  assert.deepEqual(await report(id, 'it says **already** used <@1>'), { ok: true });

  assert.equal(funds.payoutStop('601'), 'report');
  const [r] = openReports(id);
  assert.deepEqual([r.code_n, r.supplier_id, r.user_id], [1, '601', `web:r${n}`]);
  const [card] = said.filter((m) => m.to === 'actions');
  assert.match(card.text, /<@&777>/);
  assert.match(card.text, new RegExp(`order #${id}`));
  assert.match(card.text, /A website buyer says something is wrong with code 1/);
  assert.match(card.text, /> it says \\\*\\\*already\\\*\\\* used \\<\\@1\\>/);
  assert.match(card.text, /website order, no ticket/);
  assert.match(card.text, /Payout of \$10 waiting\. Don't send it/);
  assert.doesNotMatch(card.text, /<#/);
  assert.deepEqual(card.payload.allowedMentions, { parse: [], roles: ['777'] });
  assert.deepEqual(buttons(card.payload), [`rep:replace:${r.id}`, `rep:refund:${r.id}`, `rep:dismiss:${r.id}`]);
  assert.equal(to('edit:card1').length, 1, 'the payout card is redrawn with the warning');
  assert.equal(to('dm:601').filter((x) => x.includes(`order #${id}`)).length, 1, 'the supplier is told');
  assert.match(await sup.payout(client, '601', config.coins[0], 'ltc1addr'), /report/i);
});

test('several codes: each has its own report and card, one ping, and each supplier is told once', async () => {
  const { id } = await delivered(['611', '612', '611', 'house']);
  await report(id);
  assert.deepEqual(openReports(id).map((r) => r.code_n), [1, 2, 3, 4]);
  const cards = to('actions');
  assert.equal(cards.length, 4);
  assert.equal(cards.filter((x) => x.includes('<@&777>')).length, 1);
  assert.match(cards[1], /not which of the 4 codes\. This card is for code 2/);
  assert.match(cards[3], /Supplier: house stock/);
  assert.deepEqual([to('dm:611').length, to('dm:612').length], [1, 1]);
  assert.deepEqual([funds.payoutStop('611'), funds.payoutStop('612')], ['report', 'report']);
});

test('the report never reached Discord: nothing is left behind and the buyer can send it again', async () => {
  const { id } = await delivered(['621']);
  refuse.add('actions');
  assert.deepEqual(await report(id), { error: 'failed' });
  assert.equal(funds.payoutStop('621'), null);
  assert.equal(view(id).problemSent, false);
  refuse.clear();
  assert.deepEqual(await report(id), { ok: true });
  assert.equal(openReports(id).length, 1);
});

test('a card Discord refused goes out later, once, so no supplier stays blocked with nothing to press', async () => {
  const { id } = await delivered(['651', '652']);
  const { fetch } = client.channels;
  let cards = 0;
  client.channels.fetch = async (ch) => { const c = await fetch(ch); return { ...c, send: async (p) => { if (buttons(p).length && ++cards === 2) throw new Error('refused'); return c.send(p); } }; };
  try { assert.deepEqual(await report(id), { ok: true }); } finally { client.channels.fetch = fetch; }
  assert.equal(to('actions').length, 1);
  const [, second] = openReports(id);

  await vet.postMissingReports(client);
  assert.equal(to('actions').length, 1, 'not while the first cards may still be going out');
  const later = Date.now() + 6 * 60000;
  await vet.postMissingReports(client, later);
  await vet.postMissingReports(client, later);
  assert.equal(to('actions').length, 2);
  assert.deepEqual(buttons(said.filter((m) => m.to === 'actions')[1].payload)[2], `rep:dismiss:${second.id}`);
  await press(`rep:dismiss:${second.id}`);
  assert.equal(funds.payoutStop('652'), null);
});

test('Replace on the card puts the new code on the order page and takes the share back', async () => {
  const { id, pid } = await delivered(['631']);
  codes.add(pid, '632', 1500, ['STAFF-FRESH']);
  await report(id);
  const [r] = openReports(id);
  await press(`rep:replace:${r.id}`);
  assert.deepEqual(view(id).codes, [{ replaced: true }, { code: 'STAFF-FRESH' }]);
  assert.equal(suppliers.get('631').balance_cents, 0);
  assert.equal(suppliers.get('631').strikes, 1);
  assert.equal(funds.payoutStop('631'), null);
  assert.match(to('reply').at(-1), /Replaced .*new code is on their order page/);
});

for (const [how, stock] of [['Refund', true], ['Replace with nothing to swap in', false]]) {
  test(`${how} on the card: the order page says a refund is owed and staff are told how to reach the buyer`, async () => {
    const { id, pid } = await delivered(['641', '642']);
    if (stock) codes.add(pid, '643', 100, ['STAFF-UNUSED']);
    await report(id);
    said = [];
    await press(`rep:${stock ? 'refund' : 'replace'}:${openReports(id)[0].id}`);
    const v = view(id);
    assert.deepEqual([v.state, v.codes[0]], ['delivered', { refund: true }]);
    assert.ok(v.codes[1].code, 'the other code is untouched');
    assert.equal(openReports(id).length, 1, 'and still reported until staff settle it');
    const owed = to('actions').find((x) => /Refund /.test(x) && /\$20/.test(x));
    assert.match(owed, /\$20\*\*.*LTC/);
    assert.match(owed, /order-page screenshot/);
    db.exec(`UPDATE suppliers SET strikes = 0`);
  });
}

test('a code that was replaced and one that was refunded are told apart on the order page, whichever came first', async () => {
  const { id, pid } = await delivered(['651', '652']);
  await command('order', 'replace', { id, code: 1 });
  codes.add(pid, '653', 100, ['STAFF-LATER']);
  await command('order', 'replace', { id, code: 2 });
  assert.deepEqual(view(id).codes, [{ refund: true }, { replaced: true }, { code: 'STAFF-LATER' }]);
});

test('Not valid on the card: the supplier can be paid again and staff know the buyer was not told', async () => {
  const { id } = await delivered(['661']);
  await report(id);
  await press(`rep:dismiss:${openReports(id)[0].id}`);
  assert.equal(funds.payoutStop('661'), null);
  assert.equal(suppliers.get('661').strikes || 0, 0);
  assert.match(to('reply').at(-1), /Not valid.*buyer isn't told/);
  assert.ok(view(id).codes[0].code);
});

test('/order replace with no stock on a website order says the buyer was not messaged and how to reach them', async () => {
  const { id } = await delivered(['671']);
  await command('order', 'replace', { id, code: 1 });
  const [answer] = to('reply');
  assert.doesNotMatch(answer, /They've been told/);
  assert.match(answer, new RegExp(`haven't been messaged.*Discord by order number.*#${id}`));
  assert.deepEqual(view(id).codes, [{ refund: true }]);
  assert.equal(view(id).reason, 'refund');
});

test('a paid order is never filled with a house code worth more than the buyer paid', async () => {
  const late = webOrder(['681'], { price: 400, status: 'expired' });
  codes.pull('681', late.pid);
  codes.add(late.pid, 'house', 5000, ['HOUSE-DEAR']);
  assert.equal(orders.rereserve(late.id), false, 'a late payment');

  const swap = webOrder(['682'], { price: 400 });
  codes.add(swap.pid, 'house', 5000, ['HOUSE-DEAR-2']);
  bad.add(db.prepare('SELECT id FROM codes WHERE order_id = ?').get(swap.id).id);
  assert.equal(await shop.deliver(client, swap.id), 'held', 'a failed second check');
  assert.ok(products.cheapest(swap.pid, 1)[0], 'the house code is still for sale');

  codes.add(late.pid, 'house', 420, ['HOUSE-FAIR']);
  assert.equal(orders.rereserve(late.id), true, 'one worth about the same is fine');
});

test('a house code that fails a check is called house stock in the staff log', async () => {
  const { id } = webOrder(['house']);
  bad.add(db.prepare('SELECT id FROM codes WHERE order_id = ?').get(id).id);
  await shop.screenOrder(client, orders.get(id), true);
  const [line] = to('orders');
  assert.match(line, /failed the first check \(already redeemed\)\. House stock\./);
  assert.doesNotMatch(line, /<@/);
});

test('suppliers are told they were undercut when staff approve held house codes', async () => {
  const pid = products.add('Undercut Cape', '', '');
  suppliers.setStatus('691', 'approved');
  codes.add(pid, '691', 800, ['UNDERCUT-1']);
  const rid = trust.openReview('house', pid, 300);
  codes.add(pid, 'house', 300, ['UNDERCUT-2'], 'review', rid);
  trust.setReviewCount(rid, 1);
  await press(`vet:ok:${rid}`);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(products.cheapest(pid, 1)[0].price_cents, 300);
  assert.equal(to('dm:691').filter((x) => /\$3/.test(x)).length, 1);
});

test('a website order through every message staff can get: the buyer is never written as a mention', async () => {
  const { now } = Date;
  /** One poll, each an hour after the last, with the chain giving this answer for the order. */
  const poll = async (id, answer) => {
    const at = now() + ++hours * 3600000;
    Date.now = () => at;
    chain.set(id, answer);
    try { await shop.pollPayments(client); } finally { Date.now = now; chain.delete(id); }
  };
  let hours = 0;
  const seen = (where, re) => assert.ok(everSaid.some((m) => m.to === where && re.test(m.text)), `${re} in ${where}`);
  const WHO = 'Website order, so the buyer has no ticket\\.';

  const paid = webOrder();
  await poll(paid.id, 'confirming');
  seen('orders', new RegExp(`Payment seen for order #${paid.id}.*${WHO}`));
  await shop._test.slowPaymentNote(client, orders.get(paid.id), Date.now() + 5 * 3600000);
  seen('orders', new RegExp(`still unconfirmed.*${WHO}`));
  await poll(paid.id, 'paid');
  seen('orders', new RegExp(`Delivered website order #${paid.id}`));
  await command('order', 'info', { id: paid.id });
  seen('reply', /Buyer: a website buyer/);
  await command('order', 'deliver', { id: paid.id });

  const part = webOrder();
  await poll(part.id, 'partial');
  seen('actions', new RegExp(`#${part.id} is only part paid`));
  await report(part.id, 'I sent it');
  seen('actions', new RegExp(`Website buyer needs help with order #${part.id}`));
  await command('order', 'cancel', { id: part.id });
  seen('orders', new RegExp(`cancelled order #${part.id} for a website buyer`));
  seen('reply', /a website buyer can open a new one.*refund that by hand\. Their order page tells them/);

  const held = webOrder(['701']);
  bad.add(db.prepare('SELECT id FROM codes WHERE order_id = ?').get(held.id).id);
  await poll(held.id, 'paid');
  seen('orders', /failed the second check/);
  seen('actions', new RegExp(`#${held.id} is paid but on hold`));

  const back = webOrder(['702'], { status: 'cancelled' });
  await poll(back.id, 'confirming');
  seen('actions', new RegExp(`#${back.id} was cancelled, then a payment showed up.*${WHO}`));
  for (const status of ['expired', 'cancelled']) {
    const gone = webOrder(['703'], { status });
    codes.pull('703', gone.pid);
    await poll(gone.id, 'confirming');
    seen('actions', new RegExp(`#${gone.id} got a payment after it.*${WHO}`));

    await poll(gone.id, 'paid');
    seen('actions', new RegExp(`#${gone.id} paid after it.*${WHO}`));
  }

  const row = orders.get(back.id);
  strays = [{ key: 'a', coin: config.coins[0], amount: '1', order: row }, { key: 'b', coin: config.coins[0], amount: '1', tx: 't', closest: row, closestAmount: '1' }];
  await poll(row.id, 'waiting');
  seen('actions', new RegExp(`extra for order #${row.id} \\(a website buyer`));
  seen('actions', new RegExp(`closest order is #${row.id} \\(a website buyer`));

  for (const act of ['refund', 'replace', 'dismiss']) {
    const o = await delivered([`71${act.length}`]);
    await report(o.id);
    await press(`rep:${act}:${openReports(o.id)[0].id}`);
  }
  seen('actions', /Refund a website buyer/);
  for (const code of ['sold', 'bad']) {
    const o = await delivered(['721']);
    await report(o.id);
    const [r] = openReports(o.id);
    trust.claimReport(r.id);
    db.prepare('UPDATE codes SET status = ? WHERE id = ?').run(code, r.code_id);
    await vet.recoverReports(client, [trust.report(r.id)]);
    seen('actions', code === 'sold' ? /nothing was changed, so it's open again/ : /stopped halfway.*Website order/);
    await command('order', 'replace', { id: o.id, code: 1 });
  }

  // Lines only a Discord order should reach today: they must hold up if a website order ever does.
  await shop.finishDeliveries(client, [orders.get(paid.id)]);
  seen('actions', new RegExp(`#${paid.id} is paid, but a website buyer hasn't got their codes`));

  assert.ok(everSaid.length > 60);
  for (const m of everSaid) assert.doesNotMatch(JSON.stringify(m.payload), /<@!?web:|<@house>|<#null>/, m.text);
});

test('a website report after 24 hours is refused and does not open a report', async () => {
  const { id } = await delivered(['801']);
  db.prepare('UPDATE orders SET paid_at = ? WHERE id = ?').run(Date.now() - 25 * 3600000, id);
  assert.deepEqual(await report(id), { error: 'late' });
  assert.equal(openReports(id).length, 0);
  assert.equal(orders.problemSent(orders.get(id)), false);
});
