const { Card, t, usd, usdExact } = require('../ui');
const { withFee } = require('../fees');
const { db, setting, products } = require('../db');
const guild = require('../guild');
require('../capes');

const KEY = 'prices.last';

function current() {
  const rows = db.prepare(`SELECT p.id,
      (SELECT price_cents FROM codes c WHERE c.product_id = p.id AND c.status IN ('available', 'reserved') ORDER BY price_cents, id LIMIT 1) AS price,
      (SELECT supplier_id FROM codes c WHERE c.product_id = p.id AND c.status IN ('available', 'reserved') ORDER BY price_cents, id LIMIT 1) AS by
    FROM products p WHERE p.active = 1`).all();
  return Object.fromEntries(rows.map((r) => [r.id, { price: r.price ?? null, by: r.by ?? null }]));
}

const pricesOf = (snap) => Object.fromEntries(Object.entries(snap).map(([id, v]) => [id, v.price]));

// pingOf(id) returns a role mention to put after that cape's line, or ''.
function diff(before, now, labelOf, pingOf = () => '') {
  const lines = [];
  for (const [id, price] of Object.entries(now)) {
    if (!(id in before)) continue;
    const old = before[id];
    if (old === price) continue;
    const vars = { cape: labelOf(Number(id)), old: old == null ? '' : usdExact(withFee(old)), price: price == null ? '' : usdExact(withFee(price)), listed: price == null ? '' : usdExact(price) };
    const ping = pingOf(Number(id));
    const line = old == null ? t('prices.restock', vars)
      : price == null ? t('prices.soldout', vars)
        : t(price < old ? 'prices.down' : 'prices.up', { ...vars, pct: Math.round((Math.abs(withFee(price) - withFee(old)) / withFee(old)) * 100) });
    lines.push(ping ? `${line} ${ping}` : line);
  }
  return lines;
}

const notes = new Map();
function note(productId, entry) {
  const list = notes.get(Number(productId)) || [];
  list.push(entry);
  notes.set(Number(productId), list);
}

function deskOf(client, uid) {
  if (!uid) return 'nobody';
  if (uid === 'house') return 'House stock';
  const ch = setting.get(`supch.${uid}`);
  if (ch) return `<#${ch}>`;
  const u = client?.users?.cache?.get(uid);
  return u ? `**${u.globalName || u.username}**` : `supplier ${uid}`;
}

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
    const vars = { cape, old: old.price == null ? '' : usd(old.price), price: cur.price == null ? '' : usd(cur.price), now: deskOf(client, cur.by), before: deskOf(client, old.by) };
    if (old.price === cur.price && old.by === cur.by) {
      if (cur.price != null && acts.has(Number(id))) out.push(t('changes.still', vars));
    } else if (cur.price == null) out.push(t('changes.soldout', vars));
    else if (old.price == null) out.push(t('changes.restock', vars));
    else if (old.price === cur.price) out.push(t('changes.holder', vars));
    else out.push(t(cur.price < old.price ? 'changes.down' : 'changes.up', vars));
  }
  return out;
}

let busy = false;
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
    const before = JSON.parse(raw);
    const labelOf = (id) => products.get(id)?.label || 'A cape';
    const time = `<t:${Math.floor(Date.now() / 1000)}:R>`;

    const chId = setting.get('panelch.prices');
    const pinged = [];
    const pingOf = (id) => {
      const role = setting.get(`caperole.${id}`);
      if (!role) {
        console.warn(`Price pings: ${products.get(id)?.name || `cape ${id}`} has no ping role, so nobody was pinged`);
        return '';
      }
      pinged.push(role);
      return `<@&${role}>`;
    };
    const lines = diff(pricesOf(before), pricesOf(now), labelOf, pingOf);
    if (chId && lines.length) {
      const ch = await client.channels.fetch(chId).catch(() => null);
      if (ch?.isTextBased?.()) {
        await ch.send(new Card().text(lines.join('\n')).text(t('prices.footer', { time })).payload({ allowedMentions: { roles: pinged } }))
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
  return new Card().banner('prices').text(t('prices.body', { shop: id ? `<#${id}>` : '#buy-your-cape' })).text(t('brand.footer'));
}

module.exports = { check, note, pricesPanel, _test: { diff, current, staffLines } };
