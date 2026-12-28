// Card, Apple Pay and Google Pay. Off unless config.cards.enabled is true and the card provider has its keys in .env.
// "card" is used like a coin id on an order, so everything that already works per coin works for cards too.
const config = require('../../config.json');

// minUsd: Whop itself refuses to charge less than 1 US dollar. It only says so once the buyer presses Pay.
// testers: while there are Discord IDs in it, only they can pay by card, and only in Discord. Empty it to open cards to everyone.
const DEFAULTS = { enabled: false, testers: [], provider: 'whop', minUsd: 5, maxUsd: 100, supplierHoldDays: 14 };
const settings = () => ({ ...DEFAULTS, ...(config.cards || {}) });

const CARD = { id: 'card', label: 'Card', name: 'Apple Pay, Google Pay', color: '#635BFF', kind: 'card' };
const isCard = (coin) => (coin?.id || coin) === CARD.id;

const PROVIDER_MIN_CENTS = 100;
const minCents = () => Math.max(PROVIDER_MIN_CENTS, Math.round(settings().minUsd * 100));
const maxCents = () => Math.round(settings().maxUsd * 100);
/** A small order would lose most of its price to the card fee, and a big one is a big loss if the buyer takes the money back. */
const allowed = (totalCents) => totalCents >= minCents() && totalCents <= maxCents();

/** Suppliers wait this long for their share of a card sale: the buyer's bank can still take the money back. */
const holdHours = () => Math.max(0, Number(settings().supplierHoldDays) || 0) * 24;

const WATCHED_MS = 3600000; // looked up every ten minutes, so an hour means it keeps failing
/** Chargebacks were looked for lately. If not, the shares of card sales stay on hold, because one could have been missed. */
const watched = (at, now = Date.now()) => now - (Number(at) || 0) < WATCHED_MS;

module.exports = { watched, CARD, settings, isCard, minCents, maxCents, allowed, holdHours };
