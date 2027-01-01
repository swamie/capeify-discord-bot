---
name: verify-payments
description: Model-check how Capeify matches payments on a shared ETH/token/SOL address to orders (TLA+/TLC) after any change to amount tags, matching, wallet_seen claims, the watch window or stray-payment reports. Use when touching pickTag/taggedUnits/matches/claim/checkEvm/checkSol/strays in src/payments/wallet.js, orders.watchable in src/db.js, or pollPayments/reportStrays in src/features/shop.js.
---

# Verify payment matching

## What it proves

ETH, the tokens and SOL all pay to one address, so the bot tells payments apart by amount: `pickTag` gives each order a unique tag in the last shown digits, `matches` accepts at least the order's amount and less than one shown digit more, and `claim` records in `wallet_seen` which order took a transaction. `verify/payments/Payments.tla` models 2 orders, 2 payments and 3 days. A payment can be exact, a little under (for tag 1, far short), or one digit over. One poll of one order (check, then act) is one step: `orders/Orders.tla` checks the awaits in between. TLC tries every order of every step. Four rules must hold:

| Rule | Plain words | Harm if broken |
|---|---|---|
| `OnePaymentOneOrder` | a payment counts for at most one order | one payment delivers two orders |
| `PaidInFull` | an order is delivered only after a payment of at least its amount | an underpayment gets codes |
| `RightOrder` | a payment of the right amount, sent within a day of its order, never completes a different order | a buyer pays and someone else gets the codes |
| `LateNeverDropped` | every payment is matched to an order or posted to staff as unmatched, and a late one with no stock reaches staff | a buyer's money is never seen by anyone |

The model assumes the bot is up: `pollPayments` (every few seconds) and `reportStrays` (every 2 minutes) get their turn before a day goes by (`LoopsDue` in the model). A poll looks at every open order and then at the ended ones: all of them for ETH, SOL and tokens, which share one lookup per coin, and 10 for BTC and LTC, the ones looked at longest ago first (`toCheck` in `src/features/shop.js`). 400 ended LTC orders take about 14 minutes that way. If that limit goes down or stops being a fair queue, an ended order may not get its turn in a day and `LoopsDue` no longer holds.

Scope: 2 orders on one coin at the same base price (the case where tags matter most), 2 payments, days 0 to 2. Orders and payments are interchangeable, so TLC checks one of each mirror image (`SYMMETRY`). About 792,000 states, about 13 seconds.

Not covered:
- BTC and LTC: every order gets its own address, so matching is per address. `utxoExtras()` (called by `strays()`) looks at ended ones for 30 days and reports late or extra money; `test/launch.test.js` covers it.
- A payment that arrives more than a day after its order, once the tag was given to a new order, completes the new order. `RightOrder` is scoped to payments sent within a day for this reason. Known limit of the unique-amount design (reported 2026-12-20).
- A payment a little under one order's amount, or one digit over, lands in a neighbouring tag's window and completes that order if it is open (the buyer meant another order). Modeled, but excluded from `RightOrder` for the same reason (reported 2026-12-20).
- The API returning only the last 100 (Etherscan) or 50 (Solana) transactions, the 120 second clock slack, prices, and the in-memory `solSeen` cache.

## Run it

```bash
npm run verify:payments
```

Needs Java 11+ (`sudo apt install openjdk-21-jre-headless`) and `~/.cache/capeify-tla/tla2tools-1.7.4.jar` (as the `capeify` user, set `TLA2TOOLS` to it); the script prints the download command if the jar is missing. Exit 0: all rules hold. 1: a rule breaks (it prints each broken rule and its shortest path in the code's words, with orders as o1/o2 and payments as p1/p2). 2: the model no longer matches the code, or Java/TLC can't run.

Read every result, pass or fail, with the pstack `/statechart` skill on `verify/payments/Payments.tla`: on a failure it gives each broken rule's shortest path in plain words, on a pass it draws how orders and payments move between states. Use a config like the one `verify/tlc.js` writes.

Options (environment): `VERIFY_DROP=G_X,G_Y`, `VERIFY_RULES=A,B`, `VERIFY_FIRST=1` (see `verify/tlc.js`).

## How the model stays tied to the code

`verify/payments/run.js` looks for each guard by exact text inside its function and sets the `G_*` constant TRUE only if it is there:

| Constant | Where | What it guards | Dropping it alone breaks |
|---|---|---|---|
| `G_CLAIM_ONCE` | `claim` | a claimed txid counts only for its order | nothing alone (unique amounts back it); with `G_MATCH_WINDOW` or `G_TAG_KEEPS_ENDED` also dropped: `OnePaymentOneOrder` |
| `G_MATCH_WINDOW` | `matches` | `got >= want && got < want + stepOf(coin)` | `RightOrder` |
| `G_SINCE` | `checkEvm`, `checkSol` | only transactions after the order was made | `RightOrder` |
| `G_TAG_KEEPS_ENDED` | `pickTag` | expired/cancelled orders of the last day keep their tag | `RightOrder` |
| `G_TAG_KEEPS_DELIVERED` | `pickTag` | delivered orders of the last day keep their tag | `RightOrder` |
| `G_WATCH_ENDED` | `orders.watchable` | expired and unpaid-cancelled orders of the last day are still watched | nothing alone (strays then reports the payment); with `G_STRAY_ANY` too: `LateNeverDropped` |
| `G_LATE_ALERT` | `actOnCheck` | `latepay.<id>` staff alert when a late payment has no stock | `LateNeverDropped` |
| `G_STRAY_ANY` | `strays` | still looks when there is no order of the coin from the last month | `LateNeverDropped` |

`G_TAG_KEEPS_DELIVERED` and `G_STRAY_ANY` are the fixes for the two bugs this check found on 2026-12-20; the code without them failed `RightOrder` and `LateNeverDropped`, and the tests in `test/e2e.test.js` marked "Found by verify/payments" replay both.

## Real bug or modeling error?

- **`guard ... NOT FOUND` plus a FAIL:** check whether the guard was removed or only reworded. Reworded with the same meaning: update its text in `GUARDS` in `run.js`. Really removed: a real bug; the printed path is the sequence of events that breaks the rule. Replay it as a test with `wallet._test.setFetch` and a fake chain (see `test/e2e.test.js`) before fixing.
- **FAIL with every guard found:** either the code changed in a way the model doesn't describe (a new status in `pickTag`'s or `watchable`'s lists, a different window, a new place that calls `prov.check`), or it is a new bug. Compare the functions in the coverage list to the matching actions in `Payments.tla`. A trace where a day passes while a loop still had work is a modeling error in `LoopsDue`. Never weaken a rule to make it pass.
- **Exit 2 "MODEL OUT OF DATE":** a covered function was renamed or moved. Update `FN` in `run.js`, then re-read that function against the model.

## Updating the model for an intended change

1. Change the matching definition in `Payments.tla` (`Open`, `Watched`, `Matches`, `CanClaim`, `Sees`, `Act`, `Strays`).
2. If the change adds or moves a guard, add or update its constant and its entry in `GUARDS`.
3. Run `npm run verify:payments`, then prove the guard matters with `VERIFY_DROP` (or by deleting it), and restore it.
4. Update the coverage record below.

## Coverage record

Last confirmed that the model describes the code at commit `eb58207` (branch `verify-more-flows`). Move this forward only after re-reading the functions below at the new commit and confirming the model still matches them.

- `src/payments/wallet.js`: `pickTag`, `taggedUnits`, `matches`, `claim`, `checkEvm`, `checkSol`, `strays`, `wallet.create` (where it calls `claimAmount`)
- `src/db.js`: `orders.watchable`
- `src/features/shop.js`: `toCheck`, `pollPayments`, `actOnCheck` (what it does with the answer), `reportStrays`

To see what changed in covered code since the last sync: `git diff eb58207 -- src/payments/wallet.js src/db.js src/features/shop.js`.
