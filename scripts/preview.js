// Builds preview/index.html: every panel and bot message rendered roughly how Discord shows it.
// Uses a throwaway database with sample stock. Run: npm run preview
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DB_PATH = path.join(os.tmpdir(), `capeify-preview-${Date.now()}.db`);
process.env.CODE_SECRET = process.env.CODE_SECRET || 'preview-only-secret-value';

const ROOT = path.join(__dirname, '..');
const db = require('../src/db');
const { t } = require('../src/content');
const { Card, button, ButtonStyle, usd, usdExact } = require('../src/ui');
const { withFee } = require('../src/fees');
const commands = require('../src/commands');
const shop = require('../src/features/shop');
const panels = require('../src/features/panels');
const config = require('../config.json');
const { supplierPricePair, _test: supT } = require('../src/features/suppliers');

// ---------- sample data ----------
const sample = { experience: [5999, 6499], purple: [2200, 2300], menace: [1800], home: [1500, 1650], copper: [1200] };
const prods = db.products.all();
let n = 0;
const addStock = (pid, prices) => prices.forEach((p) => db.codes.add(pid, 'house', p, [`SAMPLE-${n++}-${Math.random()}`]));
addStock(prods[0].id, sample.experience);
addStock(prods[1].id, sample.purple);
addStock(prods[2].id, sample.menace);
addStock(prods[3].id, sample.home);
addStock(prods[4].id, sample.copper);
db.suppliers.setStatus('1', 'approved');
db.codes.add(prods[2].id, '1', 1800, ['SAMPLE-SUP-1', 'SAMPLE-SUP-2']);
db.codes.add(prods[3].id, '1', 1500, ['SAMPLE-SUP-3']);
db.suppliers.setAddress('1', 'ltc', 'ltc1qsample0supplier0wallet0address');
db.db.exec("UPDATE suppliers SET balance_cents = 640 WHERE user_id = '1'");
const names = { '111': 'shop', '112': 'guide', '113': 'payments', '114': 'vouches', '115': 'support', '116': 'rules', '117': 'faq' };
for (const [id, name] of Object.entries(names)) db.setting.set(`panelch.${name}`, id);

// ---------- markdown-ish to html ----------
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function inline(s) {
  return esc(s)
    .replace(/&lt;#(\d+)&gt;/g, (_, id) => `<span class="mention"># ${names[id] || 'channel'}</span>`)
    .replace(/&lt;@&amp;(\d+)&gt;/g, '<span class="mention">@Staff</span>')
    .replace(/&lt;@(\d+)&gt;/g, '<span class="mention">@steve</span>')
    .replace(/&lt;t:(\d+):[a-zA-Z]&gt;/g, (_, ts) => `<span class="ts">${new Date(ts * 1000).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' })}</span>`)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\|\|(.+?)\|\|/g, '<span class="spoiler">$1</span>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>');
}
function md(text) {
  return text.split('\n').map((line) => {
    let m;
    if ((m = line.match(/^### (.*)/))) return `<div class="h3">${inline(m[1])}</div>`;
    if ((m = line.match(/^## (.*)/))) return `<div class="h2">${inline(m[1])}</div>`;
    if ((m = line.match(/^# (.*)/))) return `<div class="h1">${inline(m[1])}</div>`;
    if ((m = line.match(/^-# (.*)/))) return `<div class="sub">${inline(m[1])}</div>`;
    if ((m = line.match(/^> (.*)/))) return `<div class="quote">${inline(m[1])}</div>`;
    if (!line.trim()) return '<div class="blank"></div>';
    return `<div>${inline(line)}</div>`;
  }).join('');
}

const img = (url) => {
  const m = url.match(/^attachment:\/\/(.+)$/);
  if (!m) return url;
  if (m[1] === 'pay-qr.png') return 'qr.png';
  return m[1] === 'avatar.svg' ? 'avatar.svg' : `banners/${m[1]}`;
};
const STYLE = { 1: 'primary', 2: 'secondary', 3: 'success', 4: 'danger', 5: 'link' };

function comp(c) {
  switch (c.type) {
    case 10: return `<div class="text">${md(c.content)}</div>`;
    case 14: return `<div class="sep ${c.divider === false ? 'nodiv' : ''} ${c.spacing === 2 ? 'lg' : ''}"></div>`;
    case 12: return `<div class="gallery">${c.items.map((i) => `<img src="${img(i.media.url)}">`).join('')}</div>`;
    case 9: return `<div class="section"><div class="stext">${c.components.map(comp).join('')}</div><img class="thumb" src="${img(c.accessory.media.url)}"></div>`;
    case 1: return `<div class="row">${c.components.map(comp).join('')}</div>`;
    case 2: return `<span class="btn ${STYLE[c.style]} ${c.disabled ? 'disabled' : ''}">${c.emoji ? `<span class="emo">${c.emoji.name}</span>` : ''}${esc(c.label || '')}</span>`;
    case 3: case 5: case 6: case 7: case 8:
      return `<div class="select ${c.disabled ? 'disabled' : ''}"><span>${esc(c.placeholder || (c.options?.find((o) => o.default)?.label) || 'Select')}</span><span class="chev">⌄</span></div>`;
    case 17: return `<div class="container" style="--accent:#${(c.accent_color ?? 0x5865f2).toString(16).padStart(6, '0')}">${c.components.map(comp).join('')}</div>`;
    default: return '';
  }
}

function message(card, { channel, ephemeral, note } = {}) {
  const json = card.payload().components.map((c) => c.toJSON());
  return `<section class="msg-wrap">
    <div class="chan"># ${channel}${note ? `<span class="note">${note}</span>` : ''}</div>
    <div class="msg">
      <div class="avatar">C</div>
      <div class="body">
        <div class="meta"><span class="name">Capeify</span><span class="bot">APP</span><span class="time">Today at 9:41 PM</span></div>
        ${json.map(comp).join('')}
        ${ephemeral ? '<div class="eph">👁 Only you can see this · <u>Dismiss message</u></div>' : ''}
      </div>
    </div>
  </section>`;
}

// ---------- what to render ----------
const P = commands.PANELS;
const channelOrder = [
  ['welcome', 'welcome', 'Start of the server'],
  ['rules', 'rules'],
  ['tos', 'terms-of-service'],
  ['guide', 'new-members'],
  ['faq', 'faq'],
  ['news', 'news'],
  ['shop', 'cape-codes', 'Live stock, updates itself'],
  ['payments', 'payments'],
  ['vouches', 'vouches', 'Header, vouch cards post under it'],
  ['supplier', 'become-a-supplier'],
  ['middleman', 'middleman'],
  ['golemhero', 'snow-golem-and-hero-cape'],
  ['showdown', 'snowball-showdown-cape'],
  ['trading', 'trading', 'Members trade with each other here'],
  ['support', 'support'],
  ['tagperks', 'tag-perks'],
  ['giveaways', 'giveaways'],
];

const now = Date.now();
const fakeOrder = { id: 1042, user_id: '1', product_id: prods[1].id, quantity: 1, total_cents: 2200, coin: 'ltc', status: 'pending', provider: 'wallet', pay_amount: '0.2841', pay_address: 'ltc1qcr8te4kr609gcawutmrza0j4xv80jy8z4nqduv', expires_at: now + 30 * 60000, channel_id: null };
// Draw the order's payment QR (sync, so the rest of this script stays simple).
{
  const { createCanvas } = require('@napi-rs/canvas');
  const qr = require('qrcode').create(`litecoin:${fakeOrder.pay_address}?amount=${fakeOrder.pay_amount}`, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size, cell = 8, pad = 2 * cell, size = n * cell + pad * 2;
  const cv = createCanvas(size, size), g = cv.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, size, size); g.fillStyle = '#000';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.modules.get(x, y)) g.fillRect(pad + x * cell, pad + y * cell, cell, cell);
  const file = require('../src/payments/wallet').qrFile(fakeOrder.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, cv.encodeSync('png'));
}
const delivered = { ...fakeOrder, status: 'delivered' };
db.db.exec(`INSERT INTO giveaways (id, prize, winners, host_id, ends_at) VALUES (1, 'Purple Heart Cape', 2, '1', ${now + 2 * 86400000})`);
for (let i = 0; i < 37; i++) db.db.exec(`INSERT INTO giveaway_entries VALUES (1, 'u${i}')`);
const gw = db.giveaways.get(1);
const coin = config.coins[0];

const extras = [
  [{ payload: () => shop.chooser('preview', prods[1].id) }, 'cape-codes', 'After picking a cape (only the buyer sees it)', true],
  [shop.orderCard(fakeOrder, 'order.status_waiting'), 'order-1042-steve', 'Private order ticket'],
  [shop.deliveredCard(delivered), 'order-1042-steve', 'After payment confirms'],
  [shop.vouchAskCard(delivered), 'order-1042-steve', 'Right after the delivery card'],
  [shop.vouchCard({ number: 128, qty: 1, product: prods[1].name, userId: '1', username: 'steve', avatar: 'attachment://avatar.svg', comment: 'smooth deal, chill dude', when: now }), 'vouches', 'Posted when a buyer leaves a vouch'],
  [new Card().banner('strip-deal').text(t('middleman.ticket_title', { id: 77 })).text(t('middleman.ticket_body', { mention: '<@1>', other: '<@2>', item: 'OG Minecon account', amount: usd(40000), coin: coin.label, fee: usd(panels.middlemanFee(40000)) })).row(...panels.ticketButtons(77)), 'deal-77-steve', 'Middleman ticket'],
  [new Card().banner('strip-support').text(t('support.ticket_body', { mention: '<@1>', q1: 'Code says already redeemed', q2: '1042' })).row(...panels.ticketButtons(78)), 'support-78-steve', 'Support ticket'],
  [panels.giveawayCard(gw), 'giveaways', 'A running giveaway'],
  [supT.applicationCard('1', { q1: 'Menace, Home, Purple Heart', q2: 'About 20 a week', q3: 'Been selling on other servers for a few months', at: now }), 'supplier-steve', 'Supplier application ticket'],
  [supT.applicationCard('1', { q1: 'Menace, Home, Purple Heart', q2: 'About 20 a week', q3: '-', at: now }, t('apply.accepted', { staff: '<@2>', time: `<t:${Math.floor(now / 1000)}:f>` })), 'supplier-steve', 'Application after staff accept'],
  [supT.rulesCard('1'), 'supplier-steve', 'Supplier rules (must agree first)'],
  [supT.rulesCard('1', now), 'supplier-steve', 'Supplier rules after agreeing'],
  [supT.panelCard('1'), 'supplier-steve', 'Supplier desk'],
  [new Card().text(supT.marketText('1')), 'supplier-steve', 'Desk: Market button', true],
  [new Card().text(t('desk.undercut', { mention: '<@1>', product: prods[2].name, price: usd(1700), market: usdExact(withFee(1700)), prices: supplierPricePair(1800) })), 'supplier-steve', 'Undercut alert'],
];

const css = fs.readFileSync(path.join(__dirname, 'preview.css'), 'utf8');
const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Capeify bot preview</title><meta name="claude:search" content="A Discord-style preview of every channel panel and bot message for a Minecraft cape code shop bot. Scroll through dark Discord message mockups with colourful banners, pixel cape art, buttons and select menus. Similar to a Discord embed gallery or bot UI mockup.">
<meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body>
<header><h1><span class="w">Cape</span><span class="b">ify</span> bot preview</h1><p>Every channel panel and bot message, rendered from the real bot code and <code>content.md</code>. Shop stock is sample data.</p></header>
<h2 class="group">Channel panels</h2>
${channelOrder.map(([k, ch, note]) => message(P[k](), { channel: ch, note })).join('\n')}
<h2 class="group">Messages the bot sends</h2>
${extras.map(([card, ch, note, eph]) => message(card, { channel: ch, note, ephemeral: eph })).join('\n')}
</body></html>`;

const out = path.join(ROOT, 'preview');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'index.html'), html);
fs.cpSync(path.join(ROOT, 'assets', 'banners'), path.join(out, 'banners'), { recursive: true });
fs.copyFileSync(require('../src/payments/wallet').qrFile(1042), path.join(out, 'qr.png'));
fs.writeFileSync(path.join(out, 'avatar.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="#5865f2"/><rect x="20" y="22" width="40" height="36" rx="4" fill="#fff"/><rect x="28" y="32" width="8" height="8" fill="#5865f2"/><rect x="44" y="32" width="8" height="8" fill="#5865f2"/><rect x="30" y="46" width="20" height="5" fill="#5865f2"/></svg>');
// one page per message too, for screenshots
const single = (inner) => `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${css} body{padding:8px 0 24px}</style></head><body>${inner}</body></html>`;
fs.mkdirSync(path.join(out, 'single'), { recursive: true });
channelOrder.forEach(([k, ch, note], i) => fs.writeFileSync(path.join(out, 'single', `${String(i + 1).padStart(2, '0')}-${ch}.html`), single(message(P[k](), { channel: ch, note }).replace(/banners\//g, '../banners/'))));
extras.forEach(([card, ch, note, eph], i) => fs.writeFileSync(path.join(out, 'single', `${String(i + channelOrder.length + 1).padStart(2, '0')}-msg-${note.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-+$/, '')}.html`), single(message(card, { channel: ch, note, ephemeral: eph }).replace(/banners\//g, '../banners/').replace(/"avatar.svg"/g, '"../avatar.svg"').replace(/"qr.png"/g, '"../qr.png"'))));
console.log(`Wrote preview/index.html (${Math.round(html.length / 1024)} KB)`);
fs.rmSync(process.env.DB_PATH, { force: true });
