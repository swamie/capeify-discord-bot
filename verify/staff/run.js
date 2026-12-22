#!/usr/bin/env node
// Checks the staff permission and double-press rules in Staff.tla against the code as it is now.
//
//   npm run verify:staff
//
// See verify/tlc.js for what it does and its exit codes.
const { run } = require('../tlc');

const STAFF_ONLY = "if (!guild.isStaff(interaction.member)) return interaction.reply(note('Staff only.'));";
const NO_PERM = "if (!staff) return interaction.reply(note(t('common.no_permission')));";
run({
  dir: __dirname,
  module: 'Staff',
  scope: 'CONSTANTS',
  scopeWords: 'buyer, another member, 2 staff (1 payout owner, 1 admin who is not), 1 order, 1 payout, up to 2 quotes',
  FN: {
    isStaff: ['src/guild.js', /^function isStaff\(/],
    canPay: ['src/guild.js', /^const canPay = /, 1],
    shopHandle: ['src/features/shop.js', /^async function handle\(/],
    deliver: ['src/features/shop.js', /^async function deliver\(/],
    fulfill: ['src/db.js', /^\s+fulfill\(id\) \{/],
    topUp: ['src/db.js', /^\s+topUp\(id\) \{/],
    commandsRun: ['src/commands.js', /^async function run\(interaction\)/],
    fundsCommand: ['src/features/funds.js', /^async function command\(/],
    fundsHandle: ['src/features/funds.js', /^async function handle\(/],
    trustCommand: ['src/features/trust.js', /^async function command\(/],
    trustHandle: ['src/features/trust.js', /^async function handle\(/],
    tokensCommand: ['src/features/tokens.js', /^async function command\(/],
    tokensHandle: ['src/features/tokens.js', /^async function handle\(/],
    supHandle: ['src/features/suppliers.js', /^async function handle\(/],
    watchPayouts: ['src/features/suppliers.js', /^async function watchPayouts\(/],
    approvePayout: ['src/db.js', /^\s+approvePayout\(pid, units, by\)/],
    resolvePayout: ['src/db.js', /^\s+resolvePayout\(pid, paid/],
    fundsDb: ['src/db.js', /^const funds = \{/],
    configShop: ['config.json', /^\s+"shop": \{/],
  },
  GUARDS: {
    G_ISSTAFF: [['isStaff', 'if (member.permissions?.has(PermissionFlagsBits.Administrator)) return true;'], ['isStaff', 'return role ? member.roles?.cache?.has(role) : false;']],
    G_OWNER_OR_STAFF: [['shopHandle', "if (!owner && !staff) return interaction.reply(note(t('order.not_yours')));"]],
    G_REVEAL_OWNER: [['shopHandle', "if (!owner) return interaction.reply(note(t('order.reveal_not_yours')));"]],
    G_FORCE_STAFF: [['shopHandle', `if (action === 'force') {\n      ${NO_PERM}`]],
    G_PAID_STAFF: [['shopHandle', `if (action === 'paid') {\n      ${NO_PERM}`]],
    G_ORDER_STAFF: [['commandsRun', `if (name === 'order') {\n    ${NO_PERM}`]],
    G_FUNDS_STAFF: [['fundsCommand', STAFF_ONLY], ['fundsHandle', STAFF_ONLY]],
    G_TRUST_STAFF: [['trustCommand', STAFF_ONLY], ['trustHandle', STAFF_ONLY]],
    G_TOKENS_ADMIN: [['tokensCommand', "if (!isAdmin(interaction.member)) return interaction.reply(note('Admins only.'));"], ['tokensHandle', "if (!isAdmin(interaction.member)) return interaction.reply(note('Admins only.'));"]],
    G_PAYOUT_PAYERS: [
      ['canPay', "const canPay = (user) => Boolean(user && PAYERS.has(user.id));"],
      ['supHandle', "if (id.startsWith('sup:payok:')) {\n    if (!guild.canPay(interaction.user)) return"],
      ['supHandle', "if (id.startsWith('sup:refund:')) {\n    if (!guild.canPay(interaction.user)) return"],
      ['supHandle', "if (id.startsWith('sup:paid:') || id.startsWith('sup:reject:')) {\n    if (!guild.canPay(interaction.user)) return"],
    ],
    G_REFUND_PAYERS: [
      ['canPay', "const canPay = (user) => Boolean(user && PAYERS.has(user.id));"],
      ['trustHandle', "if (scope === 'rep' && (action === 'refund' || action === 'replace') && !guild.canPay(interaction.user)) return", "if (scope === 'rep') return decideReport("],
      ['commandsRun', "if (sub === 'replace') {\n      if (!guild.canPay(interaction.user)) return", 'shop.replaceCode('],
      ['trustCommand', "if (sub === 'payout') {\n    if (!guild.canPay(interaction.user)) return", ".payout(interaction.client"],
    ],
    G_DELIVER_ONCE: [['deliver', "if (!pre || pre.status === 'delivered') return 'done';"], ['fulfill', "if (!o || o.status === 'delivered') return null;"]],
    G_TOPUP_PENDING: [['topUp', "if (!o || o.status !== 'pending') return false;"]],
    G_APPROVE_OPEN: [['approvePayout', "WHERE id = ? AND status IN ('requested', 'approved')"]],
    G_RESOLVE_OPEN: [['resolvePayout', "if (!p || !['requested', 'approved'].includes(p.status)) return null;"]],
    G_REJECT_CHECKS: [
      ['supHandle', "if (!paid && sent && sent.state !== 'waiting') return"],
      ['supHandle', "if (sent.state !== 'waiting') return interaction.followUp(note(t('supply.payout_requote_sent'"],
    ],
    G_MANUAL_REJECT_REFUND: [
      ['configShop', '"payoutAutoRefund": false'],
      ['fundsDb', "payoutRefundMode: () => setting.get('funds.payout_refund') || (config.shop.payoutAutoRefund ? 'auto' : 'manual')"],
      ['supHandle', "const autoRefund = req?.status === 'requested' || funds.payoutRefundMode() === 'auto';", "suppliers.resolvePayout(pid, paid, txid, { refund: autoRefund })"],
      ['resolvePayout', "const shouldRefund = !paid && (refund || p.status === 'requested');"],
    ],
    G_WATCH_REREAD: [['watchPayouts', "if (cur?.status !== 'approved' || cur.coin_units !== p.coin_units) continue;"]],
  },
  RULES: {
    StaffOnly: 'only staff deliver by hand, use order or money tools, or approve, pay or reject a payout',
    PayersOnly: 'only the two payout owners approve, pay or reject a payout, or refund or replace a reported code',
    AdminOnly: 'only admins manage the checker tokens',
    OwnOrderOnly: "a member can never cancel someone else's order",
    CodesBuyerOnly: 'codes are shown to the buyer only, never to staff or other members',
    OneOrderResult: 'two staff on one order give one result: delivered at most once, and it stays delivered',
    PayoutEndsOnce: 'two staff on one payout give one result: it is paid or rejected once, never both',
    NeverPaidAndRefunded: 'a supplier is never both sent the payout coins and refunded to their balance',
  },
  SAY: {
    Start: 'An open order and a supplier payout request',
    PressCancel: 'x presses Cancel on the order',
    PressReveal: 'x presses Reveal on the order',
    PressForce: 'x presses Force (the bot defers the reply)',
    ForceRuns: "x's Force runs deliver(force)",
    PressPaid: 'x presses Mark paid (the bot defers the reply)',
    DeliverStarts: "x's deliver() tops up and starts the code check",
    DeliverEnds: "x's code check answers: fulfill, or hold for staff",
    OrderDeliver: 'x runs /order deliver',
    OrderDeliverRuns: "x's /order deliver calls deliver()",
    OrderCancel: 'x runs /order cancel',
    StaffTool: 'x uses /funds, /vet, a report button (Refund / Replace included) or /tokens',
    PressApprove: 'x presses Approve & pay (or New quote)',
    ApproveChecked: "the chain check for x's New quote answers",
    ApproveQuoted: "x's quote is ready: approvePayout",
    PressMarkPaid: 'x presses Mark paid on the payout',
    PressReject: 'x presses Reject on the payout',
    ResolveChecked: "the chain check for x's Mark paid / Reject answers, then resolvePayout",
    PressManualRefund: 'x confirms no coins were sent and presses Credit balance back',
    WatchReads: 'watchPayouts reads the approved payout and checks the chain',
    WatchAnswers: 'watchPayouts gets its answer (finishes the payout if the coins show)',
    CoinsSent: 'a payout owner sends the supplier the coins on the card, from their own wallet',
    ChainShows: 'the chain API starts showing those coins',
  },
  describe(v) {
    const busy = Object.entries(v.pc || {}).filter(([, p]) => p !== 'idle').map(([a, p]) => `${a} at ${p}`);
    return `order ${v.st}${v.held ? ' held' : ''}, delivered ${v.dels}x; payout ${v.ps} quote ${v.q}${v.sent ? `, coins sent for quote ${v.sent}${v.vis ? ' (shown)' : ' (not shown yet)'}` : ''}${v.refunded ? ', refunded to balance' : ''}${busy.length ? `; ${busy.join(', ')}` : ''}`;
  },
});
