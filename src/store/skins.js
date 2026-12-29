// A player's Minecraft skin, for the "try it on" box on the checkout page. Looked up on Mojang's public API by username.
// The browser never talks to Mojang itself: the page's security policy only lets it load from our own site.
const NAME_RE = /^\w{2,16}$/;
const KEEP_MS = 10 * 60000;
const KEEP_MAX = 300;
const MAX_BYTES = 100000;
const PNG_START = '89504e470d0a1a0a';
// Mojang turns us away for a while when we ask too much, so everyone's lookups share one limit.
const MAX_PER_MINUTE = 60;
const FAILED_MS = 15000;
let retryMs = [700, 1800];

let fetchImpl = (...a) => fetch(...a);
const cache = new Map(); // name -> { at, got } or { at, failed }
const running = new Map(); // name -> the lookup going on, shared by everyone asking for it
let minute = { at: 0, n: 0 };

async function ask(url, tries = 0) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(8000), redirect: 'error' });
  if (res.status === 429 && tries < retryMs.length) {
    await new Promise((r) => setTimeout(r, retryMs[tries]));
    return ask(url, tries + 1);
  }
  if (res.status === 404 || res.status === 204) return null;
  if (!res.ok) throw new Error(`Mojang ${res.status}`);
  return res;
}

async function lookup(name) {
  const who = await (await ask(`https://api.minecraftservices.com/minecraft/profile/lookup/name/${encodeURIComponent(name)}`))?.json();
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
  if (had && Date.now() - had.at < (had.failed ? FAILED_MS : KEEP_MS)) {
    if (had.failed) throw had.failed;
    return had.got;
  }
  if (!running.has(key)) running.set(key, fresh(name, key).finally(() => running.delete(key)));
  return running.get(key);
}
async function fresh(name, key) {
  if (Date.now() - minute.at > 60000) minute = { at: Date.now(), n: 0 };
  if (++minute.n > MAX_PER_MINUTE) throw new Error('too many lookups this minute');
  const entry = { at: Date.now() };
  try {
    entry.got = await lookup(name);
    return entry.got;
  } catch (e) {
    entry.failed = e;
    throw e;
  } finally {
    cache.delete(key);
    cache.set(key, entry);
    if (cache.size > KEEP_MAX) cache.delete(cache.keys().next().value);
  }
}

module.exports = { NAME_RE, skinOf, _test: { setFetch: (f) => { fetchImpl = f; cache.clear(); minute.n = 0; retryMs = [1, 1]; } } };
