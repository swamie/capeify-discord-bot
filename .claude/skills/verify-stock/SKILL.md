---
name: verify-stock
description: Model-check where Capeify cape codes can be (TLA+/TLC) after any change to how codes are reserved, released, swapped, sold, pulled, reviewed, replaced or forgotten. Use when touching orders.release/rereserve/topUp/swapBad/fulfill, codes.pull/pullIds/forget, trust.decideReview/requeue/pullCodes/ban or the codes_guard_* triggers in src/db.js, recheckOne in src/features/trust.js, or replaceById in src/features/shop.js.
---

# Verify the stock and code inventory

## What it proves

Every SQL helper that moves codes runs inside `tx()`, so each is one step in `verify/stock/Stock.tla`. The one await that matters for the shelf is the code check (codecheck reads an order's code, waits for Microsoft, and `swapBad` acts on the answer later), so that is two steps. TLC tries every order of every step for 2 orders and 3 codes on 2 capes. Six rules must hold:

| Rule | Plain words | Harm if broken |
|---|---|---|
| `EndedGivesBack` | an expired or cancelled order holds no codes | its codes are stuck, off sale for good |
| `HeldCodeKept` | a code held for an open order is never taken by another order, a staff tool or a supplier action (only that order's own code check may swap it) | two buyers get the same code, or a paying buyer's code vanishes |
| `CodeAccounted` | reserved only for a pending order, sold only to a delivered one, on the shelf or in review only with no order, removed only if pulled or failed | codes are lost or sold from nowhere |
| `BadStaysOff` | a code that failed a check never goes back on sale or to a buyer | a used code is sold |
| `PulledStaysOff` | a code a supplier pulled, or staff banned or rejected, never goes back on the shelf | a pulled or banned supplier's code is sold |
| `NoOverfill` | an order holds at most its one code, and only of its cape | a buyer gets more, or the wrong cape |

Stock counts are row counts (`products.stock()`: `COUNT(*) ... status = 'available'`), so "stock never goes negative" holds by construction; `NoOverfill` and `HeldCodeKept` are the real overselling rules.

Scope: 2 orders (order 1 for cape A, order 2 for either), 3 codes that start on the shelf (2 of cape A, 1 of cape B), quantity 1. About 716,000 states, about 18 seconds.

Not covered: a website cart with several capes in one order (`orders.items`: the helpers fill, swap and count per cape; `test/cart.test.js` tests that), quantities above 1, prices and the overpay check (a refill may take any code on the shelf of the right cape), which supplier a code belongs to (a pull or ban is per code), `codes.reprice` (prices only), the website store's own reserve path (it calls the same `orders.reserve`), and which caller runs a helper (`orders/Orders.tla` checks that). `StaffForgets` ends a code's life in the model: re-listing it would be a new row. The `codes_guard_*` triggers are `CREATE TRIGGER IF NOT EXISTS`, so changing their text in `src/db.js` does not change them in an existing database.

## Run it

```bash
npm run verify:stock
```

Needs Java 11+ (`sudo apt install openjdk-21-jre-headless`) and `~/.cache/capeify-tla/tla2tools-1.7.4.jar` (as the `capeify` user, set `TLA2TOOLS` to it); the script prints the download command, with the checksum it checks, if the jar is missing. Exit 0: all rules hold. 1: a rule breaks (it prints each broken rule and its shortest path, in the code's words). 2: the model no longer matches the code, or Java/TLC can't run. `npm run verify` runs this and the other four checks.

Read every result, pass or fail, with the pstack `/statechart` skill on `verify/stock/Stock.tla`: on a failure it gives each broken rule's shortest path in plain words, on a pass it draws how codes move between states. Use a config like the one `verify/tlc.js` writes (it prints which guards it found).

Options (environment): `VERIFY_DROP=G_X,G_Y` runs as if those guards were gone; `VERIFY_RULES=A,B` checks only those rules; `VERIFY_FIRST=1` on a failure prints only the first broken rule (faster).

## How the model stays tied to the code

`verify/stock/run.js` looks for each guard by exact text inside its function (see `FN` and `GUARDS` there) and sets the `G_*` constant TRUE only if it is there:

| Constant | Where | What it guards | Dropping it alone breaks |
|---|---|---|---|
| `G_RELEASE_PENDING` | `orders.release` | only ends a pending order | `CodeAccounted` |
| `G_RELEASE_RESERVED` | `orders.release` | frees only `status = 'reserved'` codes | `BadStaysOff` |
| `G_RELEASE_PULL` | `orders.release` | `pull_on_release` codes go to removed | `PulledStaysOff` |
| `G_TOPUP_PENDING` | `orders.topUp` | only fills a pending order | `EndedGivesBack` |
| `G_REFILL_ENDED` | `orders.rereserve` | only refills an ended order with no codes | `NoOverfill` |
| `G_SWAP_PENDING` | `orders.swapBad` | STALE once the order isn't pending | nothing (backup for `G_SWAP_RESERVED`) |
| `G_SWAP_RESERVED` | `orders.swapBad` | only if still reserved for this order | `HeldCodeKept` |
| `G_FULFILL_RESERVED` | `orders.fulfill` | sells only reserved codes | `BadStaysOff` |
| `G_PULL_FREE_ONLY` | `codes.pull`, `codes.pullIds`, `trust.pullCodes`, `trust.ban` | remove only shelf/review codes | `HeldCodeKept` |
| `G_PULL_FLAG` | `codes.pull`, `trust.pullCodes`, `trust.ban` | flag reserved ones `pull_on_release` | `PulledStaysOff` |
| `G_REVIEW_ONLY` | `trust.decideReview`, `recheckOne` | move only `status = 'review'` codes | `PulledStaysOff` |
| `G_REQUEUE_AVAILABLE` | `trust.requeue` | requeue only shelf codes | `PulledStaysOff` |
| `G_REPLACE_SHELF` | `replaceById` | replacement comes off the shelf | nothing alone (the trigger backs it) |
| `G_TRIG_SELL` | `codes_guard_sell`, `codes_guard_sold` | sold only off the shelf or to the holding order | nothing alone; with `G_REPLACE_SHELF` dropped too: `HeldCodeKept`, `BadStaysOff` |
| `G_FORGET_FREE` | `codes.forget` | never deletes a reserved code (the code also keeps sold ones; the model allows deleting those, so it checks more than can happen) | `HeldCodeKept` |

Each was confirmed by `VERIFY_DROP`, and `G_RELEASE_RESERVED` also by deleting it from the real code (the check printed the `NOT FOUND` line and the `BadStaysOff` path: a code fails the check, the order expires, the bad code is back on the shelf).

## Real bug or modeling error?

- **`guard ... NOT FOUND` plus a FAIL:** check whether the guard was removed or only reworded. Reworded with the same meaning: update its text in `GUARDS` in `run.js` and rerun. Really removed: it is a real bug, and the printed path is the sequence of events in the code that breaks the rule. Replay it as a test (see `test/audit2.test.js` and `test/e2e.test.js`) before fixing.
- **FAIL with every guard found:** either the code changed in a way the model doesn't describe (a new await inside a helper, a new caller that moves codes, a new code status), or it is a new bug. Open the functions in the coverage list and compare them to the matching actions in `Stock.tla` (each action's comment names its function). Fix the model only where it no longer describes the code; never weaken a rule to make it pass.
- **Exit 2 "MODEL OUT OF DATE":** a covered function was renamed or moved. Update `FN` in `run.js`, then re-read that function against the model.

## Updating the model for an intended change

1. Change the action in `Stock.tla` that describes the code you changed. A helper that stops running in one `tx()`, or a new await between reading codes and changing them, needs its own step.
2. If the change adds or moves a guard, add or update its constant and its entry in `GUARDS`.
3. Run `npm run verify:stock`. Then prove the guard still matters: `VERIFY_DROP=G_NEW npm run verify:stock` (or delete it from the code), see a rule fail, restore it.
4. Update the coverage record below.

## Coverage record

Last confirmed that the model describes the code at commit `eb58207` (branch `verify-more-flows`). Move this forward only after re-reading the functions below at the new commit and confirming the model still matches them.

- `src/db.js`: `orders.reserve` (as `BuyerOpens`), `orders.release`, `orders.rereserve`, `orders.topUp`, `orders.swapBad`, `orders.fulfill`, `codes.pull`, `codes.pullIds`, `codes.forget`, `trust.decideReview`, `trust.requeue`, `trust.pullCodes`, `trust.ban`, triggers `codes_guard_sell`, `codes_guard_sold`
- `src/features/trust.js`: `recheckOne`
- `src/features/shop.js`: `replaceById`, and `screenOrder`/`deliver` only for where they call the helpers

To see what changed in covered code since the last sync: `git diff eb58207 -- src/db.js src/features/trust.js src/features/shop.js`.
