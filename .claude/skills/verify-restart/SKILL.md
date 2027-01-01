---
name: verify-restart
description: Model-check what a Capeify bot restart or crash at any await does to an order, and that a paid buyer always ends up with their codes (TLA+/TLC, with liveness). Use when touching openOrderNow, deliver, sendPrivately, sendCodesToBuyer, clearHalfOpened or pollPayments in src/features/shop.js, the ClientReady startup in src/index.js, orders.watchable/halfOpened/fulfill in src/db.js, or /order deliver in src/commands.js.
---

# Verify crash and restart recovery

## What it proves

SQLite keeps what was committed; everything in memory is lost when the process stops (handlers waiting at an await never finish; `holdRetry`, `lastLook`, `polling`, `opening` start empty). `verify/restart/Restart.tla` follows one order through `openOrder` (reserve, code check, ticket, payment, order card) and `deliver` (top up, code check, `orders.fulfill`, card edit, DM, delivered card with the Reveal button), with one crash allowed at any await and up to two Discord sends that fail (DMs closed, a send error). Two safety rules and two "eventually" rules:

| Rule | Plain words | Harm if broken |
|---|---|---|
| `CodesOnce` | the order's codes are sold once: a restart never sends a second set | a buyer gets two sets for one payment |
| `SoldBeforeSent` | codes never reach the buyer before they are marked sold | a crash in between lets them be sold again |
| `PaidGetsCodes` | eventually a paid buyer has their codes (DM or Reveal button), or staff are told there is no stock | a buyer paid and has nothing, with no way to get it |
| `HalfOpenEnds` | eventually an order stuck half set up is cancelled or finished | its code stays off sale |

The "eventually" rules assume: once up, the bot runs its loops (poll, expiry, its own awaits); staff eventually press Force on a held order and run `/order deliver` on one the buyer says is stuck. A crash, a buyer opening an order or paying may never happen.

Scope: 1 order, 1 crash, 2 failed sends, default delivery mode (`both`: DM plus Reveal button). About 780 states, under 2 seconds.

Not covered: `finishDeliveries` at start, which sends the same codes again by itself (the model relies on staff doing it, so it checks the harder case; `test/launch.test.js` covers it), two deliveries of one order at once (`orders/Orders.tla`), delivery modes `ticket` and `dm`, website orders (their codes are on the order page), the 24 hour watch window and late payments (`payments/Payments.tla`), the bot staying down longer than the payment watch window. The vouch message isn't modeled either: it goes out only after the codes are sold and sent (`test/vouchask.test.js`).

## Run it

```bash
npm run verify:restart
```

Needs Java 11+ and `~/.cache/capeify-tla/tla2tools-1.7.4.jar` (as the `capeify` user, set `TLA2TOOLS`). Exit 0: all rules hold. 1: a rule breaks; for an "eventually" rule the path ends with "...and then nothing more ever happens" or "goes back to step N and repeats forever". 2: the model no longer matches the code, or Java/TLC can't run.

Read every result, pass or fail, with the pstack `/statechart` skill on `verify/restart/Restart.tla`: on a failure it gives the broken rule's path in plain words, on a pass it draws how an order moves through a crash and restart. Use a config like the one `verify/tlc.js` writes (this spec has fairness, so liveness rules go under PROPERTIES).

Options (environment): `VERIFY_DROP=G_X,G_Y`, `VERIFY_RULES=A,B`, `VERIFY_FIRST=1` (see `verify/tlc.js`).

## How the model stays tied to the code

`verify/restart/run.js` looks for each guard by exact text inside its function (some as "text a comes before text b") and sets the `G_*` constant TRUE only if it is there:

| Constant | Where | What it guards | Dropping it alone breaks |
|---|---|---|---|
| `G_SAVE_BEFORE_CARD` | `openOrderNow` | `payment_id` is saved before the order card shows the address | `PaidGetsCodes` (a crash between: the buyer pays an order nothing watches) |
| `G_SOLD_BEFORE_DM` | `deliver` | `orders.fulfill` before `sendPrivately` | `SoldBeforeSent` |
| `G_WATCH_PENDING` | `orders.watchable` | pending orders are watched however old | `PaidGetsCodes` |
| `G_CLEAR_HALF` | `index.js` ClientReady, `clearHalfOpened`, `orders.halfOpened` | cancel orders that never got a ticket | nothing alone: `expireOrders` also ends them |
| `G_RESEND` | `commands.js` `/order deliver` | on a delivered order, `sendCodesToBuyer` sends the same codes again, to the buyer only | `PaidGetsCodes` |

`G_RESEND` is the fix for the bug this check found on 2026-12-20: after `orders.fulfill`, a crash, or a failed DM followed by a failed ticket note (`ch.send(...).catch`), left a paid buyer with no codes, and `/order deliver` only answered "Already delivered." The test "/order deliver on a delivered order sends the same codes to the buyer again" in `test/e2e.test.js` replays it.

## Real bug or modeling error?

- **`guard ... NOT FOUND` plus a FAIL:** check whether the code was removed, reordered, or only reworded. Reworded: update its text in `GUARDS` in `run.js`. Really removed or reordered: a real bug; the printed path shows where the crash or failed send lands.
- **FAIL with every guard found:** a new await or a new place that commits state (a new `orders.update` between two awaits, a send moved before `fulfill`), or a new bug. Compare `openOrderNow` and `deliver` line by line with the steps in `Restart.tla`. A liveness failure that needs something outside the stated assumptions (staff never act, Discord fails forever) is a modeling question: say so rather than changing the rule.
- **Exit 2 "MODEL OUT OF DATE":** a covered function was renamed or moved. Update `FN` in `run.js`, then re-read it against the model.

## Updating the model for an intended change

1. Add or move the step in `Restart.tla` for the await you added or moved. Every await is a place a crash can land.
2. If the change adds or moves a guard, add or update its constant and its entry in `GUARDS`.
3. Run `npm run verify:restart`, prove a new guard matters with `VERIFY_DROP` (or by deleting it), and restore it.
4. Update the coverage record below.

## Coverage record

Last confirmed that the model describes the code at commit `eb58207` (branch `verify-more-flows`). Move this forward only after re-reading the functions below at the new commit and confirming the model still matches them.

- `src/features/shop.js`: `openOrderNow`, `deliver`, `sendPrivately`, `sendCodesToBuyer`, `clearHalfOpened`, `actOnCheck` (where `pollPayments` starts `deliver`)
- `src/index.js`: the `ClientReady` handler
- `src/db.js`: `orders.watchable`, `orders.halfOpened`, `orders.fulfill`
- `src/commands.js`: `/order deliver`

To see what changed in covered code since the last sync: `git diff eb58207 -- src/features/shop.js src/index.js src/db.js src/commands.js`.
