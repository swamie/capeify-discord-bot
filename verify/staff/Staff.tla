---------------------------- MODULE Staff ----------------------------
(***************************************************************************)
(* Who may do what to an order or a supplier payout, and what happens when *)
(* two staff press buttons on the same one at once.                         *)
(*                                                                         *)
(* Actors: the order's buyer, another member, two staff (isStaff: the      *)
(* staff role or Administrator). mod1 is one of the two payout owners      *)
(* (guild.js PAYERS); mod2 is an admin who is not one. Discord's own       *)
(* command permissions can be loosened in Server Settings, so the model    *)
(* lets anyone run any command or press any button: only the checks in     *)
(* the code stand in the way.                                              *)
(*                                                                         *)
(* As in orders/Orders.tla, each stretch of a handler between two awaits   *)
(* is one step: Force and Mark paid await deferUpdate, /order deliver      *)
(* awaits its first reply, deliver() awaits the code check, the payout      *)
(* buttons await the chain check and the quote.                            *)
(*                                                                         *)
(* The supplier payout is paid by a person outside the bot (staff send the  *)
(* coins from their own wallet). CoinsSent and ChainShows model that: the  *)
(* coins are sent at some moment, and the chain API shows them a little    *)
(* later.                                                                   *)
(*                                                                         *)
(* The G_* constants are guards in the real code. verify/staff/run.js      *)
(* reads src/ and sets each one TRUE only if its guard is in the code.     *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
  G_ISSTAFF,          \* guild.js isStaff: Administrator, or the staff role; nobody else
  G_OWNER_OR_STAFF,   \* shop.js handle: order buttons other than Reveal answer "not yours" unless owner or staff
  G_REVEAL_OWNER,     \* shop.js handle: Reveal only for the buyer (staff never see codes)
  G_FORCE_STAFF,      \* shop.js handle: Force is staff only
  G_PAID_STAFF,       \* shop.js handle: Mark paid is staff only
  G_ORDER_STAFF,      \* commands.js run: /order is staff only, checked in code
  G_FUNDS_STAFF,      \* funds.js command + handle: staff only
  G_TRUST_STAFF,      \* trust.js command + handle (listing reviews, reports): staff only
  G_TOKENS_ADMIN,     \* tokens.js command + handle: admins only
  G_PAYOUT_PAYERS,    \* suppliers.js handle: Approve & pay / New quote / Mark paid / Reject are for the payout owners only
  G_REFUND_PAYERS,    \* trust.js handle: a report's Refund and Replace buttons are for the payout owners only
  G_DELIVER_ONCE,     \* shop.js deliver: gives up if the order is already delivered; db.js fulfill does nothing to a delivered order
  G_TOPUP_PENDING,    \* db.js topUp: refuses an order that is not 'pending', so deliver() stops there
  G_APPROVE_OPEN,     \* db.js approvePayout: only a payout still requested or approved
  G_RESOLVE_OPEN,     \* db.js resolvePayout: only a payout still requested or approved
  G_REJECT_CHECKS,    \* suppliers.js: Reject (and New quote) refuse when the chain shows the payout was sent
  G_MANUAL_REJECT_REFUND, \* suppliers.js + db.js: Reject on an approved payout does not auto-refund balance in default manual mode
  G_WATCH_REREAD      \* suppliers.js watchPayouts: re-reads the payout after the chain check, skips it if it changed

Actors == {"buyer", "other", "mod1", "mod2"}
Staff == IF G_ISSTAFF THEN {"mod1", "mod2"} ELSE Actors   \* who guild.isStaff() says yes to
Admins == {"mod2"}
\* One of the two payout owners is enough: the Approve-then-Reject race needs only one person.
Payers == {"mod1"}
MaxQuote == 2

VARIABLES
  st, held, seen,   \* the order: pending | cancelled | delivered; on hold for staff (paid, code check failed); payment seen
  dels,             \* how many times orders.fulfill sold the order's codes
  pc,               \* per actor: where their handler is (idle, or waiting at an await)
  ps, q,            \* the payout: requested | approved | paid | rejected; quote number (approvePayout sets new coin_units)
  sent, vis,        \* coins sent to the supplier for quote number `sent` (0: not sent); the chain API shows them
  refunded, resolved,  \* Reject put the amount back in their balance; how many times resolvePayout ended the payout
  wq,               \* watchPayouts: quote it is checking (0: idle)
  bad,              \* history: which rule an effect broke (someone did what they may not)
  last

vars == <<st, held, seen, dels, pc, ps, q, sent, vis, refunded, resolved, wq, bad, last>>

Init ==
  /\ st = "pending" /\ held \in BOOLEAN /\ seen = held
  /\ dels = 0 /\ pc = [a \in Actors |-> "idle"]
  /\ ps = "requested" /\ q = 0 /\ sent = 0 /\ vis = FALSE /\ refunded = FALSE /\ resolved = 0 /\ wq = 0
  /\ bad = [staff |-> FALSE, payer |-> FALSE, admin |-> FALSE, cancel |-> FALSE, reveal |-> FALSE] /\ last = <<"Start", "">>

Owner(a) == a = "buyer"
OrderVars == <<st, held, seen, dels>>
PayVars == <<ps, q, sent, vis, refunded, resolved, wq>>
Idle(a) == pc[a] = "idle"
Go(a, at) == pc' = [pc EXCEPT ![a] = at]
\* Records an effect: kind k done by actor a ("bot" for the bot's own watcher)
Did(a, k) == bad' = [bad EXCEPT
  !.staff = @ \/ (k \in {"deliver", "payout", "funds", "trust", "refund"} /\ a \notin {"mod1", "mod2", "bot"}),
  !.payer = @ \/ (k \in {"payout", "refund"} /\ a \notin Payers \cup {"bot"}),
  !.admin = @ \/ (k = "tokens" /\ a \notin Admins),
  !.cancel = @ \/ (k = "cancel" /\ a \notin {"buyer", "mod1", "mod2"}),
  !.reveal = @ \/ (k = "reveal" /\ a # "buyer")]

\* orders.fulfill, after deliver()'s own "already delivered" check
Fulfill(a) ==
  IF G_DELIVER_ONCE /\ st = "delivered" THEN UNCHANGED <<st, held, seen, dels, bad>>
  ELSE IF G_TOPUP_PENDING /\ st # "pending" THEN UNCHANGED <<st, held, seen, dels, bad>>   \* topUp refuses: "short", held for staff
  ELSE /\ st' = "delivered" /\ dels' = dels + 1 /\ Did(a, "deliver") /\ UNCHANGED <<held, seen>>

------------------------------------------------------------------------
(* Order buttons (shop.js handle) *)

\* order:cancel: owner or staff; refused once a payment was seen; release(..., { unpaid: true })
PressCancel(a) ==
  /\ Idle(a) /\ (G_OWNER_OR_STAFF => (Owner(a) \/ a \in Staff))
  /\ st = "pending" /\ ~seen /\ ~held
  /\ st' = "cancelled" /\ Did(a, "cancel")
  /\ UNCHANGED <<held, seen, dels, pc, PayVars>>

\* order:reveal: shows the codes (ephemeral) to whoever pressed it
PressReveal(a) ==
  /\ Idle(a) /\ (G_REVEAL_OWNER => Owner(a)) /\ st = "delivered"
  /\ Did(a, "reveal")
  /\ UNCHANGED <<OrderVars, pc, PayVars>>

\* order:force: staff, not delivered, then await deferUpdate
PressForce(a) ==
  /\ Idle(a) /\ (G_OWNER_OR_STAFF => (Owner(a) \/ a \in Staff)) /\ (G_FORCE_STAFF => a \in Staff)
  /\ st # "delivered" /\ Go(a, "force")
  /\ UNCHANGED <<OrderVars, PayVars, bad>>

\* deliver(force): topUp and fulfill in one go
ForceRuns(a) == pc[a] = "force" /\ Go(a, "idle") /\ Fulfill(a) /\ UNCHANGED PayVars

\* order:paid (manual payments): staff, await deferUpdate, then deliver() with its code check
PressPaid(a) ==
  /\ Idle(a) /\ (G_OWNER_OR_STAFF => (Owner(a) \/ a \in Staff)) /\ (G_PAID_STAFF => a \in Staff)
  /\ Go(a, "paid")
  /\ UNCHANGED <<OrderVars, PayVars, bad>>

\* deliver(): returns 'done' if delivered, else topUp, then awaits the code check
DeliverStarts(a, from) ==
  /\ pc[a] = from
  /\ IF G_DELIVER_ONCE /\ st = "delivered" THEN Go(a, "idle") ELSE Go(a, "screen")
  /\ UNCHANGED <<OrderVars, PayVars, bad>>

\* the code check answers: fulfill, or hold for staff
DeliverEnds(a) ==
  /\ pc[a] = "screen" /\ Go(a, "idle")
  /\ \/ Fulfill(a)
     \/ (st = "pending" /\ held' = TRUE /\ seen' = TRUE /\ UNCHANGED <<st, dels, bad>>)
  /\ UNCHANGED PayVars

------------------------------------------------------------------------
(* Commands *)

\* /order deliver: staff; already delivered -> reply; ended -> rereserve; await the "Delivering." reply
OrderDeliver(a) ==
  /\ Idle(a) /\ (G_ORDER_STAFF => a \in Staff) /\ st # "delivered"
  /\ \/ (st = "pending" /\ UNCHANGED st)
     \/ (st = "cancelled" /\ st' = "pending")   \* rereserve found stock
  /\ Go(a, "odeliver")
  /\ UNCHANGED <<held, seen, dels, PayVars, bad>>

\* then deliver(..., { force }): straight to fulfill with force:true, else topUp and the code check first
OrderDeliverRuns(a) ==
  /\ pc[a] = "odeliver"
  /\ \/ (Go(a, "idle") /\ Fulfill(a))
     \/ (Go(a, IF G_DELIVER_ONCE /\ st = "delivered" THEN "idle" ELSE "screen") /\ UNCHANGED <<OrderVars, bad>>)
  /\ UNCHANGED PayVars

\* /order cancel: staff; status read and release(id, 'cancelled') in the same tick
OrderCancel(a) ==
  /\ Idle(a) /\ (G_ORDER_STAFF => a \in Staff) /\ st = "pending"
  /\ st' = "cancelled" /\ Did(a, "cancel")
  /\ UNCHANGED <<held, seen, dels, pc, PayVars>>

\* /funds, funds: buttons; /vet, vet: and rep: buttons (refund: a report's Refund or Replace); /tokens, tokens: buttons
StaffTool(a, k) ==
  /\ Idle(a)
  /\ CASE k = "funds" -> (G_FUNDS_STAFF => a \in Staff)
       [] k = "trust" -> (G_TRUST_STAFF => a \in Staff)
       [] k = "refund" -> (G_TRUST_STAFF => a \in Staff) /\ (G_REFUND_PAYERS => a \in Payers)
       [] k = "tokens" -> (G_TOKENS_ADMIN => a \in Admins)
  /\ Did(a, k)
  /\ UNCHANGED <<OrderVars, pc, PayVars>>

------------------------------------------------------------------------
(* Supplier payout card (suppliers.js handle) and its watcher *)

\* sup:payok (Approve & pay, or New quote once approved): a payout owner, still open; await deferUpdate (+ chain check if approved)
PressApprove(a) ==
  /\ Idle(a) /\ (G_PAYOUT_PAYERS => a \in Payers) /\ ps \in {"requested", "approved"}
  /\ Go(a, IF ps = "approved" THEN "approve_check" ELSE "approve_quote")
  /\ UNCHANGED <<OrderVars, PayVars, bad>>

\* the chain answers: if the payout shows as sent, stop ("already sent")
ApproveChecked(a) ==
  /\ pc[a] = "approve_check"
  /\ Go(a, IF G_REJECT_CHECKS /\ vis /\ sent = q THEN "idle" ELSE "approve_quote")
  /\ UNCHANGED <<OrderVars, PayVars, bad>>

\* the quote answers: approvePayout(pid, units) -> a new coin amount to send
ApproveQuoted(a) ==
  /\ pc[a] = "approve_quote" /\ Go(a, "idle") /\ q < MaxQuote
  /\ IF ~G_APPROVE_OPEN \/ ps \in {"requested", "approved"}
     THEN ps' = "approved" /\ q' = q + 1 /\ Did(a, "payout")
     ELSE UNCHANGED <<ps, q, bad>>
  /\ UNCHANGED <<OrderVars, sent, vis, refunded, resolved, wq>>

\* resolvePayout(pid, paid, txid, { refund })
Resolve(a, paid) ==
  IF G_RESOLVE_OPEN /\ ps \notin {"requested", "approved"} THEN UNCHANGED <<ps, refunded, resolved, bad>>
  ELSE /\ ps' = IF paid THEN "paid" ELSE "rejected"
       /\ refunded' = (refunded \/ (~paid /\ (ps = "requested" \/ ~G_MANUAL_REJECT_REFUND)))
       /\ resolved' = resolved + 1
       /\ Did(a, "payout")

\* sup:refund: after rejecting an approved payout in manual mode, a payout owner confirms no coins were sent and credits balance back
PressManualRefund(a) ==
  /\ Idle(a) /\ (G_PAYOUT_PAYERS => a \in Payers)
  /\ ps = "rejected" /\ ~refunded /\ sent = 0
  /\ refunded' = TRUE /\ Did(a, "payout")
  /\ UNCHANGED <<OrderVars, pc, ps, q, sent, vis, resolved, wq>>

\* sup:paid / sup:reject: a payout owner; an approved payout awaits deferUpdate and the chain check, else it resolves now
PressResolve(a, paid) ==
  /\ Idle(a) /\ (G_PAYOUT_PAYERS => a \in Payers)
  /\ IF ps = "approved"
     THEN Go(a, IF paid THEN "paid_check" ELSE "reject_check") /\ UNCHANGED <<ps, refunded, resolved, bad>>
     ELSE UNCHANGED pc /\ Resolve(a, paid)
  /\ UNCHANGED <<OrderVars, q, sent, vis, wq>>

\* the chain answers: Reject stops if the payout shows as sent; otherwise resolvePayout
ResolveChecked(a) ==
  /\ pc[a] \in {"paid_check", "reject_check"} /\ Go(a, "idle")
  /\ LET paid == pc[a] = "paid_check" IN
     IF ~paid /\ G_REJECT_CHECKS /\ vis /\ sent = q THEN UNCHANGED <<ps, refunded, resolved, bad>>
     ELSE Resolve(a, paid)
  /\ UNCHANGED <<OrderVars, q, sent, vis, wq>>

\* watchPayouts reads the approved payouts and awaits payouts.check
WatchReads ==
  /\ wq = 0 /\ ps = "approved" /\ wq' = q
  /\ UNCHANGED <<OrderVars, pc, ps, q, sent, vis, refunded, resolved, bad>>

\* the check answers: paid -> finishPayout (resolvePayout paid), if the payout is still the one it read
WatchAnswers ==
  /\ wq # 0 /\ wq' = 0
  /\ IF vis /\ sent = wq /\ (G_WATCH_REREAD => (ps = "approved" /\ q = wq))
     THEN Resolve("bot", TRUE)
     ELSE UNCHANGED <<ps, refunded, resolved, bad>>
  /\ UNCHANGED <<OrderVars, pc, q, sent, vis>>

\* a staff member sends the coins the card shows, from their own wallet
CoinsSent ==
  /\ ps = "approved" /\ sent = 0 /\ sent' = q
  /\ UNCHANGED <<OrderVars, pc, ps, q, vis, refunded, resolved, wq, bad>>

\* the chain API starts showing them
ChainShows ==
  /\ sent # 0 /\ ~vis /\ vis' = TRUE
  /\ UNCHANGED <<OrderVars, pc, ps, q, sent, refunded, resolved, wq, bad>>

------------------------------------------------------------------------

Step(name, a) == last' = <<name, a>>

Next ==
  \/ (WatchReads /\ Step("WatchReads", ""))
  \/ (WatchAnswers /\ Step("WatchAnswers", ""))
  \/ (CoinsSent /\ Step("CoinsSent", ""))
  \/ (ChainShows /\ Step("ChainShows", ""))
  \/ \E a \in Actors :
       \/ (PressCancel(a) /\ Step("PressCancel", a))
       \/ (PressReveal(a) /\ Step("PressReveal", a))
       \/ (PressForce(a) /\ Step("PressForce", a))
       \/ (ForceRuns(a) /\ Step("ForceRuns", a))
       \/ (PressPaid(a) /\ Step("PressPaid", a))
       \/ (DeliverStarts(a, "paid") /\ Step("DeliverStarts", a))
       \/ (DeliverEnds(a) /\ Step("DeliverEnds", a))
       \/ (OrderDeliver(a) /\ Step("OrderDeliver", a))
       \/ (OrderDeliverRuns(a) /\ Step("OrderDeliverRuns", a))
       \/ (OrderCancel(a) /\ Step("OrderCancel", a))
       \/ (\E k \in {"funds", "trust", "refund", "tokens"} : StaffTool(a, k) /\ Step("StaffTool", a))
       \/ (PressApprove(a) /\ Step("PressApprove", a))
       \/ (ApproveChecked(a) /\ Step("ApproveChecked", a))
       \/ (ApproveQuoted(a) /\ Step("ApproveQuoted", a))
       \/ (PressResolve(a, TRUE) /\ Step("PressMarkPaid", a))
       \/ (PressResolve(a, FALSE) /\ Step("PressReject", a))
       \/ (ResolveChecked(a) /\ Step("ResolveChecked", a))
       \/ (PressManualRefund(a) /\ Step("PressManualRefund", a))

Spec == Init /\ [][Next]_vars

------------------------------------------------------------------------
(* The rules *)

\* Only staff deliver an order by hand, run order or money tools, or approve, pay or reject a payout (the bot's own watcher aside).
StaffOnly == ~bad.staff
\* Only the two payout owners approve, pay or reject a payout, or refund or replace a reported code.
PayersOnly == ~bad.payer
\* Only admins manage the checker's Microsoft tokens.
AdminOnly == ~bad.admin
\* A member can never cancel someone else's order (only its buyer or staff can).
OwnOrderOnly == ~bad.cancel
\* Codes are shown to the buyer only, never to staff or other members.
CodesBuyerOnly == ~bad.reveal
\* Two staff on one order give one result: it is delivered at most once, and a delivered order stays delivered.
OneOrderResult == dels <= 1 /\ (dels > 0 => st = "delivered")
\* Two staff on one payout give one result: it is paid or rejected once, never both.
PayoutEndsOnce == resolved <= 1
\* ...and the supplier is never both sent the coins and refunded to their balance (which they could cash out again).
NeverPaidAndRefunded == ~(sent # 0 /\ refunded)
=============================================================================
