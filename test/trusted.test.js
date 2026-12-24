const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capeify-trusted-'));
process.env.DB_PATH = path.join(dir, 'test.db');
process.env.CODE_SECRET = 'test-secret-that-is-long-enough';

const { products, codes, orders, suppliers, trust, setting, db } = require('../src/db');
const codecheck = require('../src/codecheck');
const shop = require('../src/features/shop');
const sup = require('../src/features/suppliers');
const { t } = require('../src/content');

const [pid] = products.all().map((p) => p.id);
const T = '901';
const text = (payload) => JSON.stringify((payload.components || []).map((c) => (c.toJSON ? c.toJSON() : c)));
const client = {
  channels: { fetch: async (id) => ({ id, send: async () => ({ id: 'm', channelId: id }), messages: { fetch: async () => ({ edit: async () => ({}) }) } }) },
  users: { fetch: async (id) => ({ id, send: async () => ({}) }), cache: new Map() },
};
function press(customId, user, fields) {
  const out = { replies: [], updates: [] };
  const i = {
    customId, user: { id: user }, member: { permissions: { has: () => false }, roles: { cache: new Map() } }, client, fields, values: [],
    reply: async (p) => out.replies.push(p), update: async (p) => out.updates.push(p), editReply: async (p) => out.updates.push(p), deferUpdate: async () => {}, showModal: async () => {},
  };
  return { i, out };
}

test('a trusted supplier skips only the staff review: every code is still checked when added and before the buyer gets it', async () => {
  suppliers.setStatus(T, 'approved');
  setting.set(`suprules.${T}`, Date.now());
  trust.setTrusted(T, true);
  const GOOD = 'TTTTT-00001-11111-22222-33333';
  const USED = 'TTTTT-00002-11111-22222-33333';
  const WRONG = 'TTTTT-00003-11111-22222-33333';

  const real = { checkListing: codecheck.checkListing, checkOrder: codecheck.checkOrder };
  const checkedOnAdd = [];
  codecheck.checkListing = async (_pid, list) => {
    checkedOnAdd.push(...list);
    return { good: list.filter((c) => c === GOOD), bad: [{ code: USED, why: 'already redeemed' }, { code: WRONG, why: 'unlocks Home Cape, not this cape', wrongItem: true }].filter((b) => list.includes(b.code)), unknown: [] };
  };
  const add = press('sup:addmodal:me', T, { getTextInputValue: (k) => (k === 'price' ? '12' : [GOOD, USED, WRONG].join('\n')), getStringSelectValues: () => [String(pid)] });
  await sup.handle(add.i);
  const go = JSON.parse(text(add.out.replies[0])).flatMap((c) => c.components).flatMap((c) => c.components || []).find((b) => /sup:list:go/.test(b.custom_id)).custom_id;
  await sup.handle(press(go, T).i);

  assert.deepEqual(checkedOnAdd.sort(), [GOOD, USED, WRONG], 'all three were checked when added');
  assert.equal(codes.find(GOOD).status, 'available', 'the good one is on sale with no staff review');
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM reviews WHERE supplier_id = ?`).get(T).n, 0, 'no review opened');
  assert.equal(codes.find(USED), undefined, 'a used code is not listed');
  assert.equal(codes.find(WRONG), undefined, 'a code for the wrong cape is not listed');

  const o = orders.reserve('buyer9', pid, 1, 'ltc', 30);
  const checkedBeforeDelivery = [];
  codecheck.checkOrder = async (orderId) => {
    const rows = db.prepare(`SELECT * FROM codes WHERE order_id = ? AND status = 'reserved'`).all(orderId);
    checkedBeforeDelivery.push(...rows.map((r) => r.id));
    return { good: [], bad: rows.map((row) => ({ row, why: 'live', detail: 'unlocks Home Cape, not this cape', wrongItem: true })), unknown: [] };
  };
  const res = await shop.screenOrder(client, o, false);
  assert.deepEqual(checkedBeforeDelivery, [codes.find(GOOD).id], 'their code was checked again before delivery');
  assert.equal(res.ok, false, 'a code that fails is not delivered');
  assert.equal(codes.find(GOOD).status, 'bad');

  assert.equal(t('supply.trusted_note', { holdnote: '' }), "You're now a **trusted supplier**. Your listings skip staff review. The bot still checks every code.");
  Object.assign(codecheck, real);
});

test('rule 3 says the 10% comes off at the sale and nothing more at withdrawal, and posted rules messages are edited without asking anyone to agree again', async () => {
  const agreed = Number(setting.get(`suprules.${T}`));
  setting.set(`supch.${T}`, 'desk-901');
  setting.set('supch.902', 'desk-902');
  const edits = [];
  const msg = (id, author, body) => ({ id, author: { id: author }, components: [{ content: body }], edit: async (p) => edits.push({ id, body: text(p) }) });
  const desks = {
    'desk-901': [msg('old-rules', 'bot', '### 📜 Supplier rules\n`1` Only list unused codes\n`3` You set your price. We keep **10%** of each sale and the rest is yours.'), msg('by-a-person', T, '### Supplier rules\n`1` pasted by a person\n`3` x'), msg('desk', 'bot', 'Your desk. You agreed to the Supplier rules.')],
    'desk-902': [msg('old-rules-2', 'bot', '### Supplier rules\n`1` a\n`3` We keep 10% of each sale.')],
  };
  const c = { user: { id: 'bot' }, channels: { fetch: async (id) => ({ id, messages: { fetch: async () => new Map(desks[id].map((m) => [m.id, m])) } }) } };
  assert.equal(await sup.refreshRulesCards(c, 0), 2);
  assert.deepEqual(edits.map((e) => e.id), ['old-rules', 'old-rules-2'], "only the bot's own rules messages, the old emoji heading included");
  assert.match(edits[0].body, /You set the price\. We keep \*\*10%\*\* of each sale\. It comes off when the code sells, so your balance already has it removed\. Nothing more is taken when you withdraw\./);
  assert.match(edits[0].body, /agreed to these rules/, 'already agreed: stays agreed, no button');
  assert.doesNotMatch(edits[0].body, /sup:t:read/);
  assert.match(edits[1].body, /sup:t:read:902/, 'not agreed yet: still has the button');
  assert.equal(Number(setting.get(`suprules.${T}`)), agreed);
  assert.equal(await sup.refreshRulesCards(c, 0), 0, 'once per rules text');
  await new Promise((r) => setTimeout(r, 3500));
  db.close();
});
