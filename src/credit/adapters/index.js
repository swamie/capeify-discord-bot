// Registry of automated gift card adapters. Adding a new auto card only requires adding its adapter here
// and an entry in config.json under credit.giftCards.types.
const rewarble = require('./rewarble');

const ADAPTERS = {
  rewarble,
};

const getAdapter = (name) => (name && Object.hasOwn(ADAPTERS, name) ? ADAPTERS[name] : null);

module.exports = { getAdapter, ADAPTERS };
