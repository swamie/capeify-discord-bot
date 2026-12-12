// Price tracker: posts in the price-changes channel whenever a cape's lowest price moves,
// it sells out or it comes back in stock. Runs after every shop refresh.
// Codes held in an open order still count, so opening and cancelling orders doesn't spam the channel.
const { Card, t, usd } = require('../ui');
const { db, setting, products } = require('../db');
require('../capes'); // decorates products with their server emoji

const KEY = 'prices.last';

/** { productId: lowest price in cents, or null when sold out } for every active cape. */
function current() {
  const rows = db.prepare(`SELECT p.id, MIN(c.price_cents) AS price
    FROM products p LEFT JOIN codes c ON c.product_id = p.id AND c.status IN ('available', 'reserved')
    WHERE p.active = 1 GROUP BY p.id`).all();
  return Object.fromEntries(rows.map((r) => [r.id, r.price ?? null]));
}

/** The lines to post for what changed between two snapshots. Pure. */
function diff(before, now, labelOf) {
  const lines = [];
  for (const [id, price] of Object.entries(now)) {
    if (!(id in before)) continue; // a cape added since last time: nothing to compare yet
    const old = before[id];
    if (old === price) continue;
    const vars = { cape: labelOf(Number(id)), old: old == null ? '' : usd(old), price: price == null ? '' : usd(price) };
    if (old == null) lines.push(t('prices.restock', vars));
    else if (price == null) lines.push(t('prices.soldout', vars));
    else lines.push(t(price < old ? 'prices.down' : 'prices.up', { ...vars, pct: Math.round((Math.abs(price - old) / old) * 100) }));
  }
  return lines;
}

let busy = false;
/** Compares with the last saved prices and posts any change. The first run only saves a baseline. */
async function check(client) {
  if (busy) return;
  busy = true;
  try {
    const now = current();
    const raw = setting.get(KEY);
    setting.set(KEY, JSON.stringify(now));
    const chId = setting.get('panelch.prices');
    if (!raw || !chId) return;
    const lines = diff(JSON.parse(raw), now, (id) => products.get(id)?.label || 'A cape');
    if (!lines.length) return;
    const ch = await client.channels.fetch(chId).catch(() => null);
    if (!ch?.isTextBased?.()) return;
    await ch.send(new Card().text(lines.join('\n')).text(t('prices.footer', { time: `<t:${Math.floor(Date.now() / 1000)}:R>` })).payload())
      .catch((e) => console.error('price post', e.message));
  } finally {
    busy = false;
  }
}

function pricesPanel() {
  const id = setting.get('panelch.shop');
  return new Card().banner('prices').text(t('prices.title')).text(t('prices.body', { shop: id ? `<#${id}>` : '#buy-your-cape' })).text(t('brand.footer'));
}

module.exports = { check, pricesPanel, _test: { diff, current } };
