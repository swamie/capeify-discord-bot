// The buyer's service fee, added on top of the cape price at checkout. It goes to the house, the
// supplier's share is still worked out from the cape price. config.shop.buyerFeePercent of the
// order, at least config.shop.buyerFeeMinUsd per order.
const config = require('../config.json');

function buyerFee(subtotalCents) {
  const pct = Number(config.shop.buyerFeePercent) || 0;
  const min = Math.round((Number(config.shop.buyerFeeMinUsd) || 0) * 100);
  if (!subtotalCents || (!pct && !min)) return 0;
  return Math.max(Math.round((subtotalCents * pct) / 100), min);
}

/** What the buyer pays for a subtotal, fee included. */
const withFee = (subtotalCents) => subtotalCents + buyerFee(subtotalCents);

const feePercent = () => Number(config.shop.buyerFeePercent) || 0;

module.exports = { buyerFee, withFee, feePercent };
