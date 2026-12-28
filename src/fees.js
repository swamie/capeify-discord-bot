const config = require('../config.json');

// discountPercent comes off the whole fee. Nothing gives one now; orders from when the CAPE tag did keep theirs.
function buyerFee(subtotalCents, discountPercent = 0) {
  const pct = Number(config.shop.buyerFeePercent) || 0;
  const min = Math.round((Number(config.shop.buyerFeeMinUsd) || 0) * 100);
  if (!subtotalCents || (!pct && !min)) return 0;
  const fee = Math.max(Math.round((subtotalCents * pct) / 100), min);
  return Math.round((fee * (100 - discountPercent)) / 100);
}

const withFee = (subtotalCents, discountPercent = 0) => subtotalCents + buyerFee(subtotalCents, discountPercent);

// The cut is rounded to the nearest cent, so it's 0 on a code under 5 cents and the supplier keeps the whole price.
const supplierShare = (priceCents) => priceCents - Math.round((priceCents * config.shop.houseCutPercent) / 100);

const feePercent = () => Number(config.shop.buyerFeePercent) || 0;

module.exports = { buyerFee, withFee, supplierShare, feePercent };
