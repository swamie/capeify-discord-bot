// A player's Minecraft skin, for the "try it on" box on the checkout page. Looked up on Mojang's public API by username.
// The browser never talks to Mojang itself: the page's security policy only lets it load from our own site.
const NAME_RE = /^\w{2,16}$/;
const KEEP_MS = 10 * 60000;
const KEEP_MAX = 300;
const MAX_BYTES = 100000;
const PNG_START = '89504e470d0a1a0a';

let fetchImpl = (...a) => fetch(...a);
const cache = new Map();

async function ask(url) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(8000), redirect: 'error' });
  if (res.status === 404 || res.status === 204) return null;
  if (!res.ok) throw new Error(`Mojang ${res.status}`);
  return res;
}

async function lookup(name) {
  const who = await (await ask(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(name)}`))?.json();
  if (!who?.id) return null;
  const profile = await (await ask(`https://sessionserver.mojang.com/session/minecraft/profile/${encodeURIComponent(who.id)}`))?.json();
  const packed = profile?.properties?.find((p) => p.name === 'textures')?.value;
  const skin = packed && JSON.parse(Buffer.from(packed, 'base64').toString('utf8')).textures?.SKIN;
  const id = /^https?:\/\/textures\.minecraft\.net\/texture\/([0-9a-f]+)$/.exec(skin?.url || '')?.[1];
  if (!id) return { name: who.name, skin: null };
  const res = await ask(`https://textures.minecraft.net/texture/${id}`);
  const png = res && Buffer.from(await res.arrayBuffer());
  if (!png || png.length > MAX_BYTES || png.subarray(0, 8).toString('hex') !== PNG_START) throw new Error('that skin is not a picture');
  return { name: who.name, skin: `data:image/png;base64,${png.toString('base64')}`, slim: skin.metadata?.model === 'slim' };
}

/** { name, skin, slim }, with skin null if the player never set one, or null if there's no such player. Throws if Mojang doesn't answer. */
async function skinOf(name) {
  const key = name.toLowerCase();
  const had = cache.get(key);
  if (had && Date.now() - had.at < KEEP_MS) return had.got;
  const got = await lookup(name);
  cache.delete(key);
  cache.set(key, { at: Date.now(), got });
  if (cache.size > KEEP_MAX) cache.delete(cache.keys().next().value);
  return got;
}

module.exports = { NAME_RE, skinOf, _test: { setFetch: (f) => { fetchImpl = f; cache.clear(); } } };
