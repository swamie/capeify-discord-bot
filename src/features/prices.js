// Price tracker: posts in the price-changes channel whenever a cape's lowest price moves,
// it sells out or it comes back in stock. Runs after every shop refresh.
// Codes held in an open order still count, so opening and cancelling orders doesn't spam the channel.
//
// Staff get the same moments in supplier-changes (guild log 'changes'), with who did it: which supplier changed
// their price (from what to what), listed or pulled codes, and who had the cheapest listing before and after.
// Suppliers show as a link to their desk channel, never a ping.
const { Card, t, usd, usdExact } = require('../ui');
const { withFee } = require('../fees');
const { db, setting, products } = require('../db');
const guild = require('../guild');
require('../capes'); // decorates products with their server emoji

const KEY = 'prices.last';

/** { productId: { price, by } } for every active cape: its lowest price in cents (null when sold out) and whose code that is. */
function current() {
  const rows = db.prepare(`SELECT p.id,
      (SELECT price_cents FROM codes c WHERE c.product_id = p.id AND c.status IN ('available', 'reserved') ORDER BY price_cents, id LIMIT 1) AS price,
      (SELECT supplier_id FROM codes c WHERE c.product_id = p.id AND c.status IN ('available', 'reserved') ORDER BY price_cents, id LIMIT 1) AS by
    FROM products p WHERE p.active = 1`).all();
  return Object.fromEntries(rows.map((r) => [r.id, { price: r.price ?? null, by: r.by ?? null }]));
}

/** Older snapshots stored just the price. */
const parse = (raw) => Object.fromEntries(Object.entries(JSON.parse(raw)).map(([id, v]) => [id, v && typeof v === 'object' ? v : { price: v ?? null, by: null }]));
const pricesOf = (snap) => Object.fromEntries(Object.entries(snap).map(([id, v]) => [id, v.price]));

/**
 * The lines to post for what changed between two snapshots ({ id: listed price }). Pure. Buyers see the price they pay
 * for one code (fee included), with the listed price next to it so suppliers know what to undercut.
 */
function diff(before, now, labelOf) {
  const lines = [];
  for (const [id, price] of Object.entries(now)) {
    if (!(id in before)) continue; // a cape added since last time: nothing to compare yet
    const old = before[id];
    if (old === price) continue;
    const vars = { cape: labelOf(Number(id)), old: old == null ? '' : usdExact(withFee(old)), price: price == null ? '' : usdExact(withFee(price)), listed: price == null ? '' : usdExact(price) };
    if (old == null) lines.push(t('prices.restock', vars));
    else if (price == null) lines.push(t('prices.soldout', vars));
    else lines.push(t(price < old ? 'prices.down' : 'prices.up', { ...vars, pct: Math.round((Math.abs(withFee(price) - withFee(old)) / withFee(old)) * 100) }));
  }
  return lines;
}

// ---------- staff side: who did it ----------
const notes = new Map(); // productId -> [{ uid, kind: 'price' | 'listed' | 'pulled', from, to, count }]
/** Remembers a supplier action on a cape, so the next check can say who moved the price. */
function note(productId, entry) {
  const list = notes.get(Number(productId)) || [];
  list.push(entry);
  notes.set(Number(productId), list);
}

/** A supplier as a link to their desk channel (no ping), or their name if they have no desk. */
function deskOf(client, uid) {
  if (!uid) return 'nobody';
  if (uid === 'house') return 'House stock';
  const ch = setting.get(`supch.${uid}`);
  if (ch) return `<#${ch}>`;
  const u = client?.users?.cache?.get(uid);
  return u ? `**${u.globalName || u.username}**` : `supplier ${uid}`;
}

/** Staff lines for one check: each noted action, then what happened to the lowest price. Pure apart from names. */
function staffLines(client, before, now, acts, labelOf) {
  const out = [];
  const ids = new Set([...acts.keys()].map(String));
  for (const [id, cur] of Object.entries(now)) {
    const old = before[id];
    if (old && (old.price !== cur.price || old.by !== cur.by)) ids.add(id);
  }
  for (const id of ids) {
    const cape = labelOf(Number(id));
    const cur = now[id] || { price: null, by: null };
    const old = before[id];
    for (const a of acts.get(Number(id)) || []) {
      const vars = { desk: deskOf(client, a.uid), cape, from: a.from == null ? '' : usd(a.from), to: a.to == null ? '' : usd(a.to), count: a.count ?? '' };
      out.push(t(`changes.${a.kind}`, vars));
    }
    if (!old) continue;
    // A snapshot from before this was tracked has no "who": don't report that as a change of hands.
    const unknown = old.by == null && old.price != null;
    const vars = { cape, old: old.price == null ? '' : usd(old.price), price: cur.price == null ? '' : usd(cur.price), now: deskOf(client, cur.by), before: unknown ? 'not recorded' : deskOf(client, old.by) };
    if (old.price === cur.price && (old.by === cur.by || unknown)) {
      if (cur.price != null && acts.has(Number(id))) out.push(t('changes.still', vars)); // only next to an action above
    } else if (cur.price == null) out.push(t('changes.soldout', vars));
    else if (old.price == null) out.push(t('changes.restock', vars));
    else if (old.price === cur.price) out.push(t('changes.holder', vars));
    else out.push(t(cur.price < old.price ? 'changes.down' : 'changes.up', vars));
  }
  return out;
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
    const acts = new Map(notes);
    notes.clear();
    if (!raw) return;
    const before = parse(raw);
    const labelOf = (id) => products.get(id)?.label || 'A cape';
    const time = `<t:${Math.floor(Date.now() / 1000)}:R>`;

    const chId = setting.get('panelch.prices');
    const lines = diff(pricesOf(before), pricesOf(now), labelOf);
    if (chId && lines.length) {
      const ch = await client.channels.fetch(chId).catch(() => null);
      if (ch?.isTextBased?.()) {
        await ch.send(new Card().text(lines.join('\n')).text(t('prices.footer', { time })).payload())
          .catch((e) => console.error('price post', e.message));
      }
    }

    if (guild.get('logSupplierChanges')) {
      const staff = staffLines(client, before, now, acts, labelOf);
      if (staff.length) await guild.log(client, new Card().text(staff.join('\n')).text(t('changes.footer', { time })).payload(), 'changes');
    }
  } finally {
    busy = false;
  }
}

function pricesPanel() {
  const id = setting.get('panelch.shop');
  return new Card().banner('prices').text(t('prices.title')).text(t('prices.body', { shop: id ? `<#${id}>` : '#buy-your-cape' })).text(t('brand.footer'));
}

module.exports = { check, note, pricesPanel, _test: { diff, current, staffLines, parse } };
