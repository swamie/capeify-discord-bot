---
name: verify-staff
description: Model-check who may act on Capeify orders and supplier payouts, and what happens when two staff press buttons at once (TLA+/TLC). Use when touching permission checks (guild.isStaff, the owner/staff checks in src/features/shop.js handle, /order in src/commands.js, funds.js, trust.js, tokens.js command/handle), Force/Mark paid/deliver, or the payout buttons, approvePayout/resolvePayout and watchPayouts in src/features/suppliers.js and src/db.js.
---

# Verify staff actions

## What it proves

`verify/staff/Staff.tla` has four actors: the order's buyer, another member, two staff: `mod1` is one of the two payout owners in `guild.js` `PAYERS`, and `mod2` is an admin who is not one. Discord's own command permissions can be loosened in Server Settings, so anyone may run any command or press any button: only the checks in the code stand in the way. Handlers take one step per stretch between awaits (Force and Mark paid await `deferUpdate`, `/order deliver` awaits its reply, `deliver()` awaits the code check, the payout buttons await the chain check and the quote). The supplier payout is paid by a person outside the bot, so `CoinsSent` (someone sends the coins) and `ChainShows` (the API starts showing them) can happen at any moment. Eight rules:

| Rule | Plain words | Harm if broken |
|---|---|---|
| `StaffOnly` | only staff deliver by hand, use `/funds`, `/vet`, report buttons, or approve, pay or reject a payout | a member delivers free codes or moves money |
| `PayersOnly` | only the two payout owners (`guild.canPay`) approve, pay or reject a payout, or press Refund or Replace on a report, even if other staff are admins | other staff move payout or refund money |
| `AdminOnly` | only admins manage the checker tokens | a member reads or replaces Microsoft tokens |
| `OwnOrderOnly` | a member can never cancel someone else's order | griefing open orders |
| `CodesBuyerOnly` | codes are shown to the buyer only, never to staff or others | codes leak |
| `OneOrderResult` | two staff on one order: delivered at most once, and it stays delivered | double delivery |
| `PayoutEndsOnce` | two staff on one payout: paid or rejected once, never both | the payout's money counted twice |
| `NeverPaidAndRefunded` | a supplier is never both sent the payout coins and refunded to their balance | the supplier is paid twice |

**Known finding: `NeverPaidAndRefunded` fails on the current code** (reported 2026-12-20). On 2026-12-20 the owner limited payouts and refunds to two user IDs (`PAYERS`), which shuts other staff out but does not close the race, because one payout owner is enough. Path: a payout owner presses Approve & pay; the coins are sent; before the chain API shows them (Etherscan lists only mined transactions, and `getJson` caches answers for 15 seconds), a payout owner (the same one or the other) presses Reject; its chain check sees nothing, so `resolvePayout(pid, false)` puts the amount back in the supplier's balance, which they can cash out again. New quote followed by Reject has the same gap. `G_REJECT_CHECKS` narrows the window but can't close it, because the bot can't see the coins until the chain does. If that is the only failure and its trace is this path, your change did not cause it. Do not weaken the rule; if the owner picks a fix, model it and this rule should pass.

Scope: 1 order (pending, possibly held for staff), 1 payout, up to 2 quotes, and one of the two payout owners (the race needs only one). About 56,000 states; under 5 seconds with `VERIFY_RULES` set to the seven that pass; longer while the known finding fails (each rule is re-checked alone).

Not covered: which Discord channel a button is in, other members' own orders, the supplier desk buttons (`sup:p:`, owner checks in `handleDesk`), report submission by buyers (`rep:modal`), and what the money tools do (only who may use them).

## Run it

```bash
npm run verify:staff
```

To check only the rules that pass today: `VERIFY_RULES=StaffOnly,PayersOnly,AdminOnly,OwnOrderOnly,CodesBuyerOnly,OneOrderResult,PayoutEndsOnce npm run verify:staff`.

Needs Java 11+ and `~/.cache/capeify-tla/tla2tools-1.7.4.jar` (as the `capeify` user, set `TLA2TOOLS`); the script prints the download command if the jar is missing. Exit 0: all rules hold. 1: a rule breaks (each broken rule with its shortest path). 2: the model no longer matches the code, or Java/TLC can't run.

Read every result, pass or fail, with the pstack `/statechart` skill on `verify/staff/Staff.tla`: on a failure it gives each broken rule's shortest path in plain words, on a pass it draws how the order and payout move between states. Use a config like the one `verify/tlc.js` writes.

Options (environment): `VERIFY_DROP=G_X,G_Y`, `VERIFY_RULES=A,B`, `VERIFY_FIRST=1` (see `verify/tlc.js`).

## How the model stays tied to the code

`verify/staff/run.js` looks for each guard by exact text inside its function and sets the `G_*` constant TRUE only if it is there:

| Constant | Where | Dropping it alone breaks |
|---|---|---|
| `G_ISSTAFF` | `guild.isStaff` (Administrator or the staff role) | `StaffOnly` |
| `G_OWNER_OR_STAFF` | shop `handle`: `if (!owner && !staff)` | `OwnOrderOnly` |
| `G_REVEAL_OWNER` | shop `handle`: Reveal owner only | `CodesBuyerOnly` (also confirmed by deleting it from the code) |
| `G_FORCE_STAFF`, `G_PAID_STAFF` | shop `handle`: Force, Mark paid | `StaffOnly` |
| `G_ORDER_STAFF` | commands `run`: `/order` | `StaffOnly` |
| `G_FUNDS_STAFF`, `G_TRUST_STAFF` | funds.js, trust.js `command` and `handle` | `StaffOnly` |
| `G_TOKENS_ADMIN` | tokens.js `command` and `handle` | `AdminOnly` |
| `G_PAYOUT_PAYERS` | `guild.canPay`, and suppliers `handle`: payout buttons | `PayersOnly` |
| `G_REFUND_PAYERS` | `guild.canPay`, trust `handle`: `rep:refund`, `rep:replace` before `decideReport`, commands `run`: `/order replace`, and trust `command`: `/vet payout` | `PayersOnly` |
| `G_DELIVER_ONCE` | shop `deliver` pre-check, db `fulfill` | nothing alone; with `G_TOPUP_PENDING` too: `OneOrderResult` |
| `G_TOPUP_PENDING` | db `topUp` | nothing alone; with `G_DELIVER_ONCE` too: `OneOrderResult` |
| `G_APPROVE_OPEN` | db `approvePayout` | `PayoutEndsOnce` |
| `G_RESOLVE_OPEN` | db `resolvePayout` | `PayoutEndsOnce` |
| `G_WATCH_REREAD` | `watchPayouts` | nothing alone; with `G_RESOLVE_OPEN` too: `PayoutEndsOnce` |
| `G_REJECT_CHECKS` | suppliers `handle`: Reject / New quote check the chain first | narrows the known finding's window; no passing rule depends on it alone |

## Real bug or modeling error?

- **`guard ... NOT FOUND` plus a FAIL:** check whether the check was removed or only reworded. Reworded with the same meaning: update its text in `GUARDS` in `run.js`. Really removed: a real bug; the printed path names who pressed what. Replay it with the fake interactions in `test/e2e.test.js` or `test/pipework.test.js` before fixing.
- **FAIL with every guard found (other than the known `NeverPaidAndRefunded`):** the code changed in a way the model doesn't describe (a new await between a check and its effect, a new button that changes an order or payout, a new actor allowed), or it is a new bug. Compare the handlers in the coverage list with the actions in `Staff.tla`. Never weaken a rule to make it pass.
- **Exit 2 "MODEL OUT OF DATE":** a covered function was renamed or moved. Update `FN` in `run.js`, then re-read it against the model.

## Updating the model for an intended change

1. Change the action in `Staff.tla` that describes the handler you changed, one step per stretch between awaits.
2. A new staff-only button or command: add its check as a guard and an action that calls `Did(a, kind)`.
3. Run `npm run verify:staff`, prove a new guard matters with `VERIFY_DROP` (or by deleting it), and restore it.
4. Update the coverage record below.

## Coverage record

Last confirmed that the model describes the code at commit `eb58207` (branch `verify-more-flows`). Move this forward only after re-reading the functions below at the new commit and confirming the model still matches them.

- `src/guild.js`: `isStaff`, `PAYERS`, `canPay`
- `src/features/shop.js`: `handle` (order:cancel, reveal, force, paid), `deliver`
- `src/commands.js`: `run` (`/order deliver`, `/order cancel`, `/order recheck`)
- `src/features/funds.js`, `src/features/trust.js`, `src/features/tokens.js`: `command`, `handle` (the permission checks only, including the payout-owner check on `rep:refund` and `rep:replace`)
- `src/features/suppliers.js`: `handle` (`sup:payok`, `sup:paid`, `sup:reject`), `watchPayouts`
- `src/db.js`: `fulfill`, `topUp`, `approvePayout`, `resolvePayout`

To see what changed in covered code since the last sync: `git diff eb58207 -- src/guild.js src/features/shop.js src/commands.js src/features/funds.js src/features/trust.js src/features/tokens.js src/features/suppliers.js src/db.js`.
