const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-twoprices-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const config = require('../config.json');
const { products, codes, orders, suppliers, trust, setting, db } = require('../src/db');
const capes = require('../src/capes');
const codecheck = require('../src/codecheck');
const sup = require('../src/features/suppliers');
const vet = require('../src/features/trust');
const shop = require('../src/features/shop');
const prices = require('../src/features/prices');

const FEE_LINE = /-# Buyer pays is the total for one cape, with the 7\.5% service fee \(at least \$0\.50 per order\) included\./g;
const pair = (mine, buyer) => `Your price: **$${mine}** · Buyer pays: **$${buyer}**`;

const flat = (payload) => {
  const out = [];
  const walk = (c) => { out.push(c); (c.components || []).forEach(walk); if (c.accessory) walk(c.accessory); };
  payload.components.forEach((c) => walk(c.toJSON ? c.toJSON() : c));
  return out;
};
const textOf = (payload) => flat(payload).filter((c) => c.type === 10).map((c) => c.content).join('\n');
const pageButtons = (payload) => flat(payload).filter((c) => /^sup:p:(page|list):/.test(c.custom_id || ''));
const listed = (payload) => [...textOf(payload).matchAll(/Your price: \*\*\$(\d+\.\d\d)\*\*/g)].map((m) => m[1]);

const desks = new Map();
const dms = [];
const client = {
  user: { id: 'bot' },
  channels: { fetch: async (id) => {
    if (!desks.has(id)) desks.set(id, []);
    const all = desks.get(id);
    return {
      id, isTextBased: () => true,
      send: async (payload) => { const m = { id: `${id}-${all.length + 1}`, channelId: id, payload, edit: async (p) => { m.payload = p; } }; all.push(m); return m; },
      messages: { fetch: async (q) => (typeof q === 'string' ? all.find((m) => m.id === q) : { first: () => all.at(-1) }), delete: async (mid) => { all.splice(all.findIndex((m) => m.id === mid), 1); } },
    };
  } },
  users: { fetch: async (id) => ({ id, send: async (payload) => dms.push({ to: id, payload }) }), cache: new Map() },
};
const nobody = { permissions: { has: () => false }, roles: { cache: new Map() } };
const staff = { permissions: { has: () => true }, roles: { cache: new Map() } };

function press(customId, user, opts = {}) {
  const out = { replies: [], updates: [] };
  const i = {
    customId, user: { id: user, username: `u${user}` }, member: opts.member || nobody, client, values: opts.values || [], fields: opts.fields, options: opts.options,
    guild: { channels: { fetch: async (id) => client.channels.fetch(id) } },
    reply: async (p) => out.replies.push(p), update: async (p) => out.updates.push(p), editReply: async (p) => out.updates.push(p),
    deferReply: async () => {}, deferUpdate: async () => {}, showModal: async () => {},
  };
  return { i, out };
}
const slash = async (user, sub, opts = {}) => {
  const r = press('', user, { options: { getSubcommand: () => sub, getString: () => String(opts.cape), getNumber: () => opts.price } });
  await sup.command(r.i);
  return r.out;
};
const tap = async (customId, user, opts) => {
  const r = press(customId, user, opts);
  await sup.handle(r.i);
  return r.out;
};
async function supplier(id) {
  suppliers.setStatus(id, 'approved');
  setting.set(`suprules.${id}`, Date.now());
  setting.set(`supch.${id}`, `desk${id}`);
  await client.channels.fetch(`desk${id}`);
}
const deskNow = (id) => { const [ch, mid] = setting.get(`suppanel.${id}`).split(':'); return desks.get(ch).find((m) => m.id === mid).payload; };
let made = 0;
const cape = (name = `Test ${++made} Cape`) => Number(products.add(name, '', ''));
const stock = (uid, pid, cents, n = 1, ...rest) => codes.add(pid, uid, cents, Array.from({ length: n }, () => `TWOPR-${String(++made).padStart(5, '0')}`), ...rest);

test('"Buyer pays" on the desk is what checkout charges for one cape and what the shop shows', async () => {
  const S = '100';
  await supplier(S);
  const cases = [[49, '0.49', '0.99'], [666, '6.66', '7.16'], [667, '6.67', '7.17'], [999, '9.99', '10.74'], [1020, '10.20', '10.97'], [3399, '33.99', '36.54'], [500000, '5000.00', '5375.00']];
  const rows = cases.map(([cents, mine, buyer]) => { const pid = cape(); stock(S, pid, cents); return { pid, mine, buyer }; });
  await slash(S, 'panel');
  const desk = textOf(deskNow(S));
  const panel = textOf(shop.shopPanel().payload());
  rows.forEach(({ pid, mine, buyer }, i) => {
    const name = products.get(pid).name;
    assert.ok(desk.includes(`${name} · 1 available\n${pair(mine, buyer)}`), `${name} at $${mine}`);
    assert.ok(panel.includes(`**${name}** from **$${buyer}**`), `shop price for $${mine}`);
    assert.equal((orders.reserve(`b${i}`, pid, 1, 'ltc', 30).total_cents / 100).toFixed(2), buyer, `checkout for $${mine}`);
  });
});

test('"Buyer pays" follows the fee in config.json, like checkout does', async () => {
  const S = '105';
  await supplier(S);
  const pid = cape();
  stock(S, pid, 2000);
  const { buyerFeePercent } = config.shop;
  config.shop.buyerFeePercent = 12;
  try {
    await slash(S, 'panel');
    assert.ok(textOf(deskNow(S)).includes(pair('20.00', '22.40')));
    assert.equal(orders.reserve('b105', pid, 1, 'ltc', 30).total_cents, 2240);
  } finally {
    config.shop.buyerFeePercent = buyerFeePercent;
  }
});

test('the desk and /supply list show each listing on two lines and explain the fee once, only when something is listed', async () => {
  const S = '110';
  await supplier(S);
  await slash(S, 'panel');
  for (const p of [deskNow(S), (await slash(S, 'list')).replies[0]]) {
    assert.doesNotMatch(textOf(p), /Buyer pays/);
    assert.match(textOf(p), /Nothing listed yet|no codes listed/);
  }
  const pid = cape('Aurora Cape');
  capes._test.setEmojis([{ id: '42', name: 'aurora', animated: false }]);
  stock(S, pid, 49, 14);
  stock(S, pid, 1200, 2);
  await sup.refreshPanel(client, S);
  const list = (await slash(S, 'list')).replies[0];
  assert.equal(list.flags & 64, 64, 'only they see the list');
  for (const p of [deskNow(S), list]) {
    assert.ok(textOf(p).includes(`<:aurora:42> Aurora Cape · 14 available\n${pair('0.49', '0.99')}\n<:aurora:42> Aurora Cape · 2 available\n${pair('12.00', '12.90')}\n-# Buyer pays`), textOf(p));
    assert.equal(textOf(p).match(FEE_LINE).length, 1);
    assert.doesNotMatch(textOf(p), /Page \d/);
    assert.equal(pageButtons(p).length, 0);
  }
  capes._test.setEmojis([]);
});

test('a price change updates both prices on the desk right away, and the reply has both labels', async () => {
  prices._test.overrides.repriceEveryMinutes = 0;
  const S = '120';
  await supplier(S);
  const pid = cape();
  stock(S, pid, 1000, 2);
  await slash(S, 'panel');
  assert.ok(textOf(deskNow(S)).includes(pair('10.00', '10.75')));
  const reply = textOf((await slash(S, 'price', { cape: pid, price: 20 })).replies[0]);
  assert.match(reply, /^Updated 2 of your Test \d+ Cape codes\.\nYour price: \*\*\$20\.00\*\*\n.*Buyer pays: \*\*\$21\.50\*\*\nYou get per sale: \*\*\$18\.00\*\*/s);
  assert.ok(textOf(deskNow(S)).includes(pair('20.00', '21.50')));
  assert.ok(!textOf(deskNow(S)).includes('$10.00'));

  await tap('sup:pm:price', S, { fields: { getStringSelectValues: () => [String(pid)], getTextInputValue: () => '0.49' } });
  assert.ok(textOf(deskNow(S)).includes(pair('0.49', '0.99')));

  const waiting = cape();
  stock(S, waiting, 500, 1, 'review');
  const none = textOf((await slash(S, 'price', { cape: waiting, price: 6 })).replies[0]);
  assert.match(none, /Updated 0 of your/);
  assert.ok(none.includes(pair('6.00', '6.50')), 'nothing on the shelf: still shows the new price');
});

test('adding stock, the staff decision, an undercut and the Market view all show both prices', async () => {
  const NEW = '130';
  const OLD = '131';
  await supplier(NEW);
  await supplier(OLD);
  trust.setTrusted(OLD, true);
  const pid = cape();
  const real = codecheck.checkListing;
  codecheck.checkListing = async (_pid, list) => ({ good: list, bad: [], unknown: [] });
  const add = async (uid, price, code) => {
    const fields = { getTextInputValue: (k) => (k === 'price' ? price : code), getStringSelectValues: () => [String(pid)] };
    const check = (await tap('sup:addmodal:me', uid, { fields })).replies[0];
    const go = flat(check).find((c) => /^sup:list:go:/.test(c.custom_id || '')).custom_id;
    return [textOf(check), textOf((await tap(go, uid)).updates.at(-1))];
  };
  const [check, added] = await add(OLD, '9.99', 'ADDED-00001');
  assert.match(check, /Your price: \*\*\$9\.99\*\*\n.*fee.*\*\*\$0\.75\*\*\nBuyer pays: \*\*\$10\.74\*\*\nYou get per sale: \*\*\$8\.99\*\*/);
  assert.match(added, /^Added \*\*1\*\* codes\./);
  assert.ok(added.includes(`\n${pair('9.99', '10.74')}`));

  const [, review] = await add(NEW, '5', 'ADDED-00002');
  assert.match(review, /waiting for a quick staff check/);
  assert.ok(review.includes(`\n${pair('5.00', '5.50')}\n`));
  await add(NEW, '6', 'ADDED-00003');
  codecheck.checkListing = real;
  const [ok, no] = db.prepare(`SELECT id FROM reviews WHERE supplier_id = ? ORDER BY id`).all(NEW).map((r) => r.id);
  await vet.handle(press(`vet:ok:${ok}`, '9', { member: staff }).i);
  await vet.handle(press(`vet:no:${no}`, '9', { member: staff }).i);
  await new Promise((r) => setTimeout(r, 50));
  const told = desks.get(`desk${NEW}`).map((m) => textOf(m.payload));
  assert.ok(told.some((x) => /approved your listing/.test(x) && x.includes(pair('5.00', '5.50'))));
  assert.ok(told.some((x) => /didn't approve/.test(x) && x.includes(pair('6.00', '6.50'))));
  const undercut = desks.get(`desk${OLD}`).map((m) => textOf(m.payload)).find((x) => /someone listed/.test(x));
  assert.match(undercut, /at \*\*\$5\*\* \(\$5\.50 on the shop\)/);
  assert.ok(undercut.includes(pair('9.99', '10.74')), 'their own listing as the pair');

  stock(OLD, pid, 2000);
  const market = textOf((await tap(`sup:p:market:${OLD}`, OLD)).replies[0]);
  assert.ok(market.includes(`\n2 of yours, cheapest one · ${pair('9.99', '10.74')}\n`));
});

test('37 price points: every listing is on exactly one page, and only the owner and staff can turn the desk', async () => {
  const S = '140';
  await supplier(S);
  const pid = cape();
  const want = Array.from({ length: 37 }, (_, i) => 101 + i);
  for (const c of want) stock(S, pid, c);
  await slash(S, 'panel');

  const walk = async (first) => {
    const seen = [];
    let p = first;
    for (let n = 1; n <= 4; n++) {
      const [prev, next] = pageButtons(p);
      assert.ok(listed(p).length <= 10);
      assert.match(textOf(p), new RegExp(`Page ${n} of 4`));
      assert.equal(textOf(p).match(FEE_LINE).length, 1);
      assert.equal(Boolean(prev.disabled), n === 1, `previous on page ${n}`);
      assert.equal(Boolean(next.disabled), n === 4, `next on page ${n}`);
      seen.push(...listed(p));
      if (next.disabled) return { seen, last: p };
      p = (await tap(next.custom_id, S)).updates[0];
    }
    throw new Error('no last page');
  };
  const all = want.map((c) => (c / 100).toFixed(2));
  const desk = await walk(deskNow(S));
  assert.deepEqual(desk.seen.sort(), all);
  const list = await walk((await slash(S, 'list')).replies[0]);
  assert.deepEqual(list.seen.sort(), all);
  const ids = (p) => pageButtons(p).map((b) => b.custom_id);
  assert.equal(new Set([...ids(desk.last), ...ids(list.last)]).size, 4, 'the list never turns the desk');

  await sup.refreshPanel(client, S);
  assert.match(textOf(deskNow(S)), /Page 4 of 4/, 'a redraw keeps the page');
  await (await client.channels.fetch(`desk${S}`)).send(deskNow(S));
  await sup.bumpPanels(client);
  assert.match(textOf(deskNow(S)), /Page 4 of 4/, 'posting the desk again keeps the page');

  const [prev] = ids(deskNow(S));
  const stranger = await tap(prev, '999');
  assert.match(textOf(stranger.replies[0]), /isn't for you/);
  assert.equal(stranger.updates.length, 0);
  await sup.refreshPanel(client, S);
  assert.match(textOf(deskNow(S)), /Page 4 of 4/, 'a stranger did not move it');
  const byStaff = await tap(prev, '9', { member: staff });
  assert.match(textOf(byStaff.updates[0]), /Page 3 of 4/);
  assert.match(textOf(byStaff.updates[0]), new RegExp(`<@${S}>`), "still the supplier's desk");
  await sup.refreshPanel(client, S);
  assert.match(textOf(deskNow(S)), /Page 3 of 4/);

  db.prepare(`UPDATE codes SET status = 'removed' WHERE supplier_id = ? AND price_cents > 112`).run(S);
  await sup.refreshPanel(client, S);
  assert.match(textOf(deskNow(S)), /Page 2 of 2/, 'fewer pages: the last one');
  assert.deepEqual(listed(deskNow(S)), ['1.11', '1.12']);
});

test('the fullest desk, list and Market stay inside what Discord accepts', async () => {
  const S = '150';
  await supplier(S);
  db.prepare('UPDATE products SET active = 0').run();
  const long = Array.from({ length: 15 }, (_, i) => cape(String.fromCharCode(97 + i).repeat(80)));
  capes._test.setEmojis(long.map((id) => ({ id: '1366479035299008642', name: products.get(id).name.slice(0, 32), animated: true })));
  for (const id of long) stock(S, id, 499999, 100);
  stock(S, long[0], 499999, 1, 'review');
  orders.reserve('buyerlong', long[0], 1, 'ltc', 30);
  for (const c of config.coins) suppliers.setAddress(S, c.id, 'x'.repeat(200));
  db.prepare('UPDATE suppliers SET balance_cents = 99999999 WHERE user_id = ?').run(S);
  await slash(S, 'panel');

  const names = [];
  for (const start of [deskNow(S), (await slash(S, 'list')).replies[0]]) {
    let p = start;
    for (let n = 0; n < 15; n++) {
      assert.ok(textOf(p).length <= 4000, `${textOf(p).length} characters`);
      assert.ok(flat(p).length <= 40, `${flat(p).length} components`);
      assert.ok(flat(p).find((c) => /Your price/.test(c.content)).content.length <= 1800, 'listing text on one page');
      names.push(...textOf(p).match(/(\w)\1{79}(?= · )/g));
      const next = pageButtons(p)[1];
      if (next.disabled) break;
      p = (await tap(next.custom_id, S)).updates[0];
    }
  }
  assert.equal(names.length, 30, 'all 15 on the desk and all 15 on the list');
  assert.equal(new Set(names).size, 15);

  const market = textOf((await tap(`sup:p:market:${S}`, S)).replies[0]);
  assert.ok(market.length <= 4000, `${market.length} characters`);
  assert.match(market, /…and \d more\n-# The cheapest code sells next.*to sell first\.$/, 'too long: whole capes are left out, the end is not cut');
  long.forEach((id, i) => db.prepare('UPDATE products SET name = ? WHERE id = ?').run(`Purple Heart ${i} Cape`, id));
  capes._test.setEmojis([{ id: '1366479035299008642', name: 'purpleheart', animated: true }]);
  const normal = textOf((await tap(`sup:p:market:${S}`, S)).replies[0]);
  assert.ok(normal.length <= 4000, `${normal.length} characters`);
  assert.equal(normal.match(/Buyer pays/g).length, 15, 'normal names: all 15 capes fit');
  capes._test.setEmojis([]);
});

test("nobody sees someone else's listed price: not another supplier, not a buyer", async () => {
  const S = '160';
  const OTHER = '161';
  await supplier(S);
  await supplier(OTHER);
  const pid = cape();
  stock(S, pid, 1111);
  stock(OTHER, pid, 2222);
  await slash(S, 'panel');
  await slash(OTHER, 'panel');
  for (const [uid, mine] of [[S, '11.11'], [OTHER, '22.22']]) {
    assert.deepEqual(listed(deskNow(uid)), [mine]);
    assert.deepEqual(listed((await slash(uid, 'list')).replies[0]), [mine]);
  }
  const peek = await tap(`sup:p:list:${S}:0`, OTHER);
  assert.match(textOf(peek.replies[0]), /isn't for you/);
  assert.equal(peek.updates.length, 0);

  const buyer = '170';
  const seen = [shop.shopPanel().payload()];
  const see = async (id, values) => { const r = press(id, buyer, { values }); await shop.handle(r.i); seen.push(...r.out.replies, ...r.out.updates); };
  await see('shop:pick', [String(pid)]);
  await see(`shop:coin:${pid}`, ['ltc']);
  await see(`shop:qty:${pid}`, ['1']);
  assert.equal(seen.length, 4);
  assert.match(textOf(seen[3]), /Total \$11\.94/);
  for (const p of seen) assert.doesNotMatch(JSON.stringify(flat(p)), /Your price|Buyer pays|sup:p:/);
});

test('close', async () => {
  await new Promise((r) => setTimeout(r, 3500));
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
