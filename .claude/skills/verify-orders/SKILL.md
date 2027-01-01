---
name: verify-orders
description: Model-check the Capeify order and code lifecycle (TLA+/TLC) after any change to how orders end, refill, deliver or get paid. Use when touching orders.release/rereserve/topUp/fulfill in src/db.js, pollPayments/expireOrders/expire/deliver/holdForStaff or the order:cancel/order:force buttons in src/features/shop.js, or /order deliver|cancel in src/commands.js.
---

# Verify the order lifecycle

## What it proves

The bot's payment poller, expiry loop, buyer buttons and staff commands all run in one Node process and take turns at every `await`. `verify/orders/Orders.tla` models each stretch of code between two awaits as one step, and TLC tries every order those steps can run in. Five rules must hold in all of them:

| Rule | Plain words | Harm if broken |
|---|---|---|
| `DeliveredOnce` | a paid order's codes go out once | a buyer gets a second set of codes for one payment |
| `NoOverDelivery` | an order never gets more codes than it was for | suppliers are paid for codes nobody bought |
| `CodeSoldOnce` | a code is sold once, to one order | two buyers get the same code |
| `DeliveredStays` | a delivered order stays delivered | it can expire and be delivered again |
| `PaidOrderKept` | the expiry timer or a buyer's cancel never ends an order whose payment was already seen | a paid order's codes go back on sale |

Scope: one order for one code, three codes on the shelf, plus "another buyer takes a code from the shelf". Up to 2 deliveries and 2 sales per code are explored (past that a rule is already broken). Whole state space, about 66,000 states, about 4 seconds.

Not covered: `expireOrders` also waits until the payment was checked after the hold ran out (the model lets it expire any time, so it checks more than can happen; `test/launch.test.js` covers it), two full orders at once (too big to search; the shared shelf is modeled by the "another buyer" step), `screenOrder`/`swapBad` swapping a failed code (the model assumes codes pass the check), the website store's own paths in `src/store/server.js`, order quantities above 1, and liveness ("a paid order is eventually delivered or a staff alert goes out"). Prices, fees and supplier money are not in the model.

## Run it

```bash
npm run verify:orders
```

Needs Java 11+ (`sudo apt install openjdk-21-jre-headless`) and `~/.cache/capeify-tla/tla2tools-1.7.4.jar`; the script prints the download command, with the checksum it checks, if the jar is missing. Exit 0: all rules hold. 1: a rule breaks (it prints each broken rule and its shortest path). 2: the model no longer matches the code, or Java/TLC can't run.

Read every result, pass or fail, with the pstack `/statechart` skill on `verify/orders/Orders.tla`: on a failure it gives each broken rule's shortest path in plain words, on a pass it draws how an order moves between states. Use a config like the one `run.js` writes (it prints which guards it found).

## How the model stays tied to the code

`verify/orders/run.js` looks for each guard by exact text inside its function, and sets the matching `G_*` constant TRUE only if it is there:

| Constant | Function | Text it looks for |
|---|---|---|
| `G_RELEASE_PENDING` | `orders.release` (src/db.js) | `WHERE id = ? AND status = 'pending'` |
| `G_RELEASE_UNPAID` | `orders.release`, `expire`, shop `handle` (order:cancel) | the `pay_seen_at IS NULL ... check_hold` clause, and both callers passing `{ unpaid: true }` |
| `G_REFILL_ENDED` | `orders.rereserve` | refuses unless expired/cancelled/paid_no_stock with no reserved codes |
| `G_FULFILL_ONCE` | `orders.fulfill` | `if (!o \|\| o.status === 'delivered') return null;` |
| `G_POLL_REREAD` | `actOnCheck` (src/features/shop.js) | `let o = orders.get(id);` and the status skip after it |
| `G_NOSTOCK_GUARD` | `actOnCheck` | `paid_no_stock' WHERE id = ? AND status IN ('expired', 'cancelled')` |
| `G_TAKE_AVAILABLE` | `orders.rereserve`, `orders.topUp` | `WHERE id = ? AND status = 'available'` on the reserve UPDATE |

Five guards carry the rules: deleting `G_RELEASE_PENDING`, `G_REFILL_ENDED` or `G_NOSTOCK_GUARD` from the real code breaks `DeliveredOnce`, `NoOverDelivery` and `DeliveredStays`; deleting `G_RELEASE_UNPAID` breaks `PaidOrderKept`; deleting `G_TAKE_AVAILABLE` breaks `CodeSoldOnce`. Each was confirmed by deleting it from the code and running the check. `G_FULFILL_ONCE` and `G_POLL_REREAD` are backups: with all the others in place, removing either alone breaks nothing in this model. Keep them anyway.

## Real bug or modeling error?

- **`guard ... NOT FOUND` plus a FAIL:** first check whether the guard was really removed or only reworded. Reworded but same meaning: update the text in `GUARDS` in `run.js`, rerun. Really removed: it is a real bug; the printed path is the sequence of events in the code that breaks the rule. Replay it as a test (see `test/audit2.test.js` for how these races are reproduced) before fixing.
- **FAIL with every guard found:** either the code changed in a way the model doesn't describe (a new `await` between two steps that used to run together, a new caller of `release`/`rereserve`, a new status), or it is a new bug. Open the functions in the coverage list below and compare them to the matching actions in `Orders.tla` (each action's comment names its function). Fix the model only where it no longer describes the code; never weaken a rule to make it pass.
- **Exit 2 "MODEL OUT OF DATE":** a covered function was renamed or moved. Update `FN` in `run.js`, then re-read that function against the model.

## Updating the model for an intended change

1. Change the action in `Orders.tla` that describes the code you changed, keeping one action per stretch between awaits. A new await means a new step and a new `pc` value.
2. If the change adds or moves a guard, add or update its constant and its entry in `GUARDS`.
3. Run `npm run verify:orders`. Then prove the guard still matters: delete it from the real code, rerun, see the rule fail, and restore it.
4. Update the coverage record below.

## Coverage record

Last confirmed that the model describes the code at commit `5aff0a7` (branch `ames-requests`). Move this forward only after re-reading the functions below at the new commit and confirming the model still matches them.

- `src/db.js`: `orders.reserve` (initial state only), `orders.release`, `orders.rereserve`, `orders.topUp`, `orders.fulfill`, `orders.watchable`, `orders.expired`
- `src/features/shop.js`: `pollPayments`, `applyCheck` and `actOnCheck` (what it does with the answer; `recheck` calls the same code, one at a time per order), `expire`, `expireOrders`, `deliver`, `holdForStaff`, `handle` actions `cancel` and `force`
- `src/commands.js`: `/order deliver`, `/order cancel`, `/order recheck`

To see what changed in covered code since the last sync: `git diff 5aff0a7 -- src/db.js src/features/shop.js src/commands.js`.
