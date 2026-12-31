const shop = require('./features/shop');
const suppliers = require('./features/suppliers');
const tiers = require('./features/tiers');
const panels = require('./features/panels');
const funds = require('./features/funds');
const trust = require('./features/trust');
const tokens = require('./features/tokens');
const verify = require('./features/verify');
const credit = require('./features/credit');
const giftcards = require('./features/giftcards');

const ROUTES = [
  ['shop:', shop.handle],
  ['order:', shop.handle],
  ['vouch:', shop.handle],
  ['sup:', suppliers.handle],
  ['tiers:', tiers.handle],
  ['mm:', panels.handle],
  ['tk:', panels.handle],
  ['gw:', panels.handle],
  ['rr:', panels.handle],
  ['rc:', panels.handle],
  ['support:', panels.handle],
  ['funds:', funds.handle],
  ['rep:', trust.handle],
  ['vet:', trust.handle],
  ['tokens:', tokens.handle],
  ['verify:', verify.handle],
  ['cr:', credit.handle],
  ['gc:', giftcards.handle],
];

const routeFor = (customId) => ROUTES.find(([p]) => customId.startsWith(p))?.[1] || null;

module.exports = { ROUTES, routeFor };
