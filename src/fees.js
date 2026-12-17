const config = require('../config.json');

function buyerFee(subtotalCents) {
  const pct = Number(config.shop.buyerFeePercent) || 0;
  const min = Math.round((Number(config.shop.buyerFeeMinUsd) || 0) * 100);
  if (!subtotalCents || (!pct && !min)) return 0;
  return Math.max(Math.round((subtotalCents * pct) / 100), min);
}

const withFee = (subtotalCents) => subtotalCents + buyerFee(subtotalCents);

const feePercent = () => Number(config.shop.buyerFeePercent) || 0;

module.exports = { buyerFee, withFee, feePercent };
