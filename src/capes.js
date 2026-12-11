// Cape emojis: every cape name the bot shows uses the server's own custom emoji for that cape.
//
// Matching is by name: "Purple Heart Cape" uses :purpleheart:, "Followers Cape" uses :follower:.
// To pick a different emoji, set it in config.json > capeEmojis, eg { "Experience Cape": "exp" }.
// The value can be an emoji name, a full <:name:id>, or a normal emoji. A cape with no match shows no emoji.
//
// This file also wraps products.get/all/stock so each row's `emoji` is the server emoji and `label`
// is "<emoji> Name". Use p.label anywhere a cape is shown to people.
const config = require('../config.json');
const { products } = require('./db');

let emojis = []; // [{ id, name, animated }]

const norm = (s) => String(s || '').toLowerCase().replace(/minecraft|cape|[^a-z0-9]/g, '');
const tag = (e) => (e.id ? `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>` : e.name);

/** Loads the server's emojis. Call on start and now and then (emojis can change). */
async function sync(client) {
  const gid = process.env.GUILD_ID;
  const guilds = gid ? [await client.guilds.fetch(gid).catch(() => null)].filter(Boolean) : [...client.guilds.cache.values()];
  const list = [];
  for (const g of guilds) {
    const all = await g.emojis.fetch().catch(() => g.emojis.cache);
    for (const e of all.values()) if (e.available !== false) list.push({ id: e.id, name: e.name, animated: Boolean(e.animated) });
  }
  emojis = list;
  return list.length;
}

/** The emoji for a cape as { id, name, animated } (or { name } for a normal emoji), or null. */
function emojiObj(p) {
  if (!p) return null;
  const want = config.capeEmojis?.[p.name];
  if (want) {
    const m = /^<(a)?:(\w+):(\d+)>$/.exec(want);
    if (m) return { id: m[3], name: m[2], animated: Boolean(m[1]) };
    const byName = emojis.find((e) => e.name.toLowerCase() === String(want).replace(/:/g, '').toLowerCase());
    if (byName) return byName;
    if (!/^\w+$/.test(want)) return { name: want }; // a normal emoji like ✨
    return null;
  }
  // Auto: the emoji whose name is inside the cape's name. Longest wins, so "moonlight" beats "moon".
  const cape = norm(p.name);
  if (!cape) return null;
  const hits = emojis.filter((e) => {
    const n = norm(e.name);
    return cape === n || (n.length >= 4 && (cape.includes(n) || n.includes(cape)));
  });
  return hits.sort((a, b) => norm(b.name).length - norm(a.name).length)[0] || null;
}

const emoji = (p) => {
  const e = emojiObj(p);
  return e ? tag(e) : '';
};

/** For select menu options. */
const selectEmoji = (p) => {
  const e = emojiObj(p);
  return e ? (e.id ? { id: e.id, name: e.name, animated: e.animated } : { name: e.name }) : undefined;
};

function decorate(p) {
  if (!p) return p;
  const e = emoji(p);
  return { ...p, emoji: e, label: e ? `${e} ${p.name}` : p.name };
}

// Wrap the product lookups once.
if (!products._capes) {
  const raw = { get: products.get, all: products.all, stock: products.stock };
  products.get = (id) => decorate(raw.get(id));
  products.all = () => raw.all().map(decorate);
  products.stock = () => raw.stock().map(decorate);
  products._capes = true;
}

/** "<emoji> Name" for a product id. */
const label = (productId) => products.get(productId)?.label || 'Unknown cape';

module.exports = { sync, emoji, selectEmoji, label, decorate, _test: { setEmojis: (l) => { emojis = l; } } };
