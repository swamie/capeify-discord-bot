#!/usr/bin/env node
// Checks the stock rules in Stock.tla against the code as it is now.
//
//   npm run verify:stock
//
// See verify/tlc.js for what it does and its exit codes.
const path = require('node:path');
const { run } = require('../tlc');

run({
  dir: __dirname,
  module: 'Stock',
  scope: 'CONSTANTS Orders = {1, 2}  Codes = {1, 2, 3}',
  scopeWords: '2 orders, 3 codes on 2 capes',
  FN: {
    release: ['src/db.js', /^\s+release\(id, status/],
    rereserve: ['src/db.js', /^\s+rereserve\(id\) \{/],
    topUp: ['src/db.js', /^\s+topUp\(id\) \{/],
    swapBad: ['src/db.js', /^\s+swapBad\(id, codeId/],
    fulfill: ['src/db.js', /^\s+fulfill\(id\) \{/],
    pull: ['src/db.js', /^\s+pull: \(supplierId, productId\) => tx/],
    pullIds: ['src/db.js', /^\s+pullIds\(supplierId, ids\) \{/],
    pullCodes: ['src/db.js', /^\s+pullCodes: \(id\) => tx/],
    ban: ['src/db.js', /^\s+ban\(id\) \{/],
    forget: ['src/db.js', /^\s+forget: \(id\) =>/, 1],
    decideReview: ['src/db.js', /^\s+decideReview\(id, ok\) \{/],
    requeue: ['src/db.js', /^\s+requeue\(id\) \{/],
    trigSell: ['src/db.js', /^CREATE TRIGGER IF NOT EXISTS codes_guard_sell /, 3],
    trigSold: ['src/db.js', /^CREATE TRIGGER IF NOT EXISTS codes_guard_sold /, 3],
    recheckOne: ['src/features/trust.js', /^async function recheckOne\(/],
    replaceById: ['src/features/shop.js', /^function replaceById\(/],
  },
  GUARDS: {
    G_RELEASE_PENDING: [['release', "WHERE id = ? AND status = 'pending'"]],
    G_RELEASE_RESERVED: [['release', "WHERE order_id = ? AND status = 'reserved'`).run(id)"]],
    G_RELEASE_PULL: [['release', "WHEN pull_on_release = 1 THEN 'removed'"]],
    G_TOPUP_PENDING: [['topUp', "if (!o || o.status !== 'pending') return false;"]],
    G_REFILL_ENDED: [['rereserve', "!['expired', 'cancelled', 'paid_no_stock'].includes(o.status) || reservedOf(id).length) return false"]],
    G_SWAP_PENDING: [['swapBad', "if (!o || o.status !== 'pending') return STALE;"]],
    G_SWAP_RESERVED: [['swapBad', "WHERE id = ? AND order_id = ? AND status = 'reserved'`).run(status, codeId, id).changes) return STALE;"]],
    G_FULFILL_RESERVED: [['fulfill', "SELECT * FROM codes WHERE order_id = ? AND status = 'reserved'"]],
    G_PULL_FREE_ONLY: [
      ['pull', "status = 'removed' WHERE supplier_id = ? AND product_id = ? AND status IN ('available', 'review')"],
      ['pullIds', "status = 'removed' WHERE id = ? AND supplier_id = ? AND status = 'available'"],
      ['pullCodes', "status = 'removed' WHERE supplier_id = ? AND status IN ('available', 'review')"],
      ['ban', "status = 'removed' WHERE supplier_id = ? AND status IN ('available', 'review')"],
    ],
    G_PULL_FLAG: [
      ['pull', "SET pull_on_release = 1 WHERE supplier_id = ? AND product_id = ? AND status = 'reserved'"],
      ['pullCodes', "SET pull_on_release = 1 WHERE supplier_id = ? AND status = 'reserved'"],
      ['ban', "SET pull_on_release = 1 WHERE supplier_id = ? AND status = 'reserved'"],
    ],
    G_REVIEW_ONLY: [
      ['decideReview', "WHERE review_id = ? AND status = 'review'"],
      ['recheckOne', "SET status = 'available' WHERE id = ? AND status = 'review'"],
      ['recheckOne', "SET status = 'removed' WHERE id = ? AND status = 'review'"],
    ],
    G_REQUEUE_AVAILABLE: [['requeue', "AND price_cents = ? AND status = 'available'"]],
    G_REPLACE_SHELF: [['replaceById', "WHERE product_id = ? AND status = 'available' AND supplier_id NOT IN (?, ?)"]],
    G_TRIG_SELL: [
      ['trigSell', "WHEN NEW.status = 'sold' AND NOT (OLD.status = 'available' OR (OLD.status IN ('reserved', 'sold') AND OLD.order_id IS NEW.order_id))"],
      ['trigSold', "WHEN OLD.status IN ('sold', 'bad') AND OLD.order_id IS NOT NULL AND NEW.order_id IS NOT OLD.order_id"],
    ],
    G_FORGET_FREE: [['forget', "DELETE FROM codes WHERE id = ? AND status != 'reserved'"]],
  },
  RULES: {
    EndedGivesBack: 'an expired or cancelled order always gives its codes back',
    HeldCodeKept: 'a code held for an open order is never handed to another order or taken by anything else',
    CodeAccounted: 'every code is somewhere that makes sense: no code is lost or stuck',
    BadStaysOff: 'a code that failed a check never goes back on sale or to a buyer',
    PulledStaysOff: 'a code a supplier pulled (or staff banned or rejected) never goes back on the shelf',
    NoOverfill: 'an order never holds more codes than it was for, nor a code of another cape',
  },
  SAY: {
    Start: 'Three codes on the shelf, no orders yet',
    StaffApproves: 'staff approve code x\'s listing (or the re-check passes it)',
    StaffRejects: 'staff reject code x\'s listing (or the re-check fails it)',
    Requeue: 'a strike sends code x back into review (trust.requeue)',
    SupplierPulls: 'code x is pulled (codes.pull / pullIds, or the supplier is banned)',
    StaffForgets: 'staff run /codes forget on code x',
    BuyerOpens: 'buyer opens order #x, reserving the cheapest code (orders.reserve)',
    CheckStarts: 'the code check reads order #x\'s code and waits for Microsoft',
    CheckPasses: 'the code check passes',
    CheckFails: 'the code check fails the code: orders.swapBad',
    Release: 'order #x ends: orders.release (expiry, Cancel, /order cancel)',
    LateRefill: 'a late payment refills order #x: orders.rereserve',
    PaidNoStock: 'order #x is paid late with nothing to refill it: paid_no_stock',
    TopUp: 'deliver() fills order #x back up: orders.topUp',
    Fulfill: 'deliver() sells order #x\'s codes: orders.fulfill',
    StaffReplaces: 'staff run /order replace on order #x',
  },
  describe(v) {
    const ords = v.os.map((o, i) => `#${i + 1} ${o.st}${o.st !== 'none' ? ` (cape ${o.cape})` : ''}`);
    const cds = v.cs.map((c, i) => `code ${i + 1} ${c.s}${c.o ? ` for #${c.o}` : ''}${c.pull ? ' pull-on-release' : ''}${v.why[i] ? ` (${v.why[i]})` : ''}`);
    return `${ords.join(', ')}; ${cds.join(', ')}`;
  },
});
