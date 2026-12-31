#!/usr/bin/env node
// Checks gift card dual-owner, buyer-cancel, and restart races in GiftCards.tla against src/credit/giftcards.js.
//   npm run verify:giftcards
const { run } = require('../tlc');

run({
  dir: __dirname,
  module: 'GiftCards',
  scope: 'CONSTANTS',
  scopeWords: '1 gift card, 2 owners (O1, O2) racing Start/Credit/Reject/GiveBack, buyer Cancel, and bot Crash/Restart',
  FN: {
    claimTopup: ['src/credit/giftcards.js', /^function claimTopup\(/],
    cancelByBuyer: ['src/credit/giftcards.js', /^function cancelByBuyer\(/],
    creditTopup: ['src/credit/giftcards.js', /^function creditTopup\(/],
    rejectTopup: ['src/credit/giftcards.js', /^function rejectTopup\(/],
  },
  GUARDS: {
    G_ATOMIC_CLAIM: [['claimTopup', "WHERE id = ? AND status = 'received'"]],
    G_CANCEL_ONLY_RECEIVED: [['cancelByBuyer', "WHERE id = ? AND status = 'received'"]],
    G_CREDIT_ONLY_CLAIMER: [['creditTopup', "if (!allowAuto && (row.status !== 'claimed' || row.claimed_by !== ownerId))"]],
    G_IDEMPOTENT_MINT: [['creditTopup', "if (row.status === 'credited') return { ok: true, idempotent: true, topup: row };"]],
    G_WIPE_CODE: [
      ['creditTopup', 'code_enc = NULL'],
      ['rejectTopup', 'code_enc = NULL'],
      ['cancelByBuyer', 'code_enc = NULL'],
    ],
  },
  RULES: {
    CreditedAtMostOnce: 'a gift card is credited at most once across all owner presses and restarts',
    CancelAndCreditExclusive: 'a cancelled gift card is never credited',
    SingleClaimer: 'at most one owner holds a claimed gift card at any time',
    CodeWipedWhenResolved: 'the encrypted gift card code is always deleted once credited, rejected, or cancelled',
  },
  SAY: {
    Start: 'Gift card received and waiting in owner queue',
    OwnerClaim: 'owner x presses Start to claim the card',
    OwnerGiveBack: 'owner x gives the card back to the queue',
    OwnerCredit: 'owner x confirms Redeemed and credits the buyer',
    OwnerReject: 'owner x marks the card Already used / Invalid',
    BuyerCancel: 'buyer presses Cancel on the web page',
    Crash: 'bot crashes mid-flight',
    Restart: 'bot restarts from SQLite state',
  },
  describe(v) {
    return `${v.botUp ? 'up' : 'DOWN'} status=${v.status} by=${v.claimedBy} enc=${v.codeEnc} credited=${v.creditCount}x`;
  },
});
