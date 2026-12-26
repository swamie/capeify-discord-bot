---------------------------- MODULE Payments ----------------------------
(***************************************************************************)
(* How payments on a shared address (ETH, the tokens, SOL) are matched to  *)
(* orders, from src/payments/wallet.js and pollPayments in                 *)
(* src/features/shop.js.                                                    *)
(*                                                                         *)
(* Every order of a coin pays to the same address, so the only thing that  *)
(* tells payments apart is the amount: wallet.create() gives each order a  *)
(* unique "tag" in the last shown digits (pickTag). A payment matches an   *)
(* order if it is at least the order's amount and less than one shown      *)
(* digit above it (matches). wallet_seen records which order took each     *)
(* transaction (claim).                                                    *)
(*                                                                         *)
(* Amounts here are in half digits: an order with tag t wants 2t, so its   *)
(* window is [2t, 2t+2). A payment can be exact (2t; a little over is the *)
(* same window), a little under (2t-1: for tag 1 that is far short), or    *)
(* one digit over (2t+2).                                                  *)
(*                                                                         *)
(* Time: the watch window is "the last 24 hours" in the code; here it is   *)
(* the current day, and DayPasses moves to the next. Each payment records  *)
(* which orders already existed when it was sent, so "only transactions    *)
(* from after the order was made" can be checked.                          *)
(*                                                                         *)
(* One poll of one order (prov.check, then the code after it) is one step. *)
(* orders/Orders.tla checks what can happen between them; this model is    *)
(* about which payment goes to which order.                                *)
(*                                                                         *)
(* The G_* constants are guards in the real code. verify/payments/run.js   *)
(* reads src/ and sets each one TRUE only if its guard is in the code.     *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS Orders, TxIds, MaxDay,
  G_CLAIM_ONCE,       \* wallet.js claim(): a txid already in wallet_seen counts only for the order that claimed it
  G_MATCH_WINDOW,     \* wallet.js matches(): got >= want && got < want + one shown digit
  G_SINCE,            \* wallet.js checkEvm/checkSol: only transactions from after the order was made
  G_TAG_KEEPS_ENDED,  \* wallet.js pickTag(): amounts of orders that expired or were cancelled in the last 24h stay taken, not only pending ones
  G_TAG_KEEPS_DELIVERED, \* ...and so do amounts of orders delivered in the last 24h
  G_WATCH_ENDED,      \* db.js orders.watchable(): expired, and cancelled-with-no-payment, orders of the last 24h are still watched
  G_LATE_ALERT,       \* shop.js pollPayments: a payment seen after the order ended, with no stock to hold, is logged for staff
  G_STRAY_ANY         \* shop.js reportStrays / wallet.js strays(): looks for unmatched payments even when no recent order is open

CONSTANT None   \* "no order": a model value
Tags == 1..Cardinality(Orders)
Ended == {"expired", "cancelled", "paid_no_stock"}
Kinds == {"exact", "under", "digit"}
Amount(kind, tag) == CASE kind = "exact" -> 2 * tag
                       [] kind = "under" -> 2 * tag - 1
                       [] kind = "digit" -> 2 * tag + 2

VARIABLES
  day,
  os,        \* orders: [st: none|pending|expired|cancelled|paid_no_stock|delivered, tag, born: day made, seen: pay_seen_at, alert: staff were told]
  tx,        \* transactions into the shop address: [sent, amt, kind, for: order the buyer meant, after: orders made before it, day, final]
  claimed,   \* wallet_seen: txid -> order (None if no row)
  credited,  \* history: <<tx, order>> pairs where check() counted the tx for the order
  reported,  \* txs posted to staff as unmatched (stray.<txid>)
  dropped,   \* txs that nothing will ever see again: never matched, never reported
  last

vars == <<day, os, tx, claimed, credited, reported, dropped, last>>

Init ==
  /\ day = 0
  /\ os = [o \in Orders |-> [st |-> "none", tag |-> 0, born |-> 0, seen |-> FALSE, alert |-> FALSE]]
  /\ tx = [t \in TxIds |-> [sent |-> FALSE, amt |-> 0, kind |-> "exact", for |-> None, after |-> {}, day |-> 0, final |-> FALSE]]
  /\ claimed = [t \in TxIds |-> None]
  /\ credited = {} /\ reported = {} /\ dropped = {}
  /\ last = <<"Start", 0>>

Min(S) == CHOOSE x \in S : \A y \in S : x <= y
Recent(o) == os[o].born = day

\* orders.watchable()
Watched(o) == \/ os[o].st = "pending"
              \/ (G_WATCH_ENDED /\ Recent(o) /\ (os[o].st = "expired" \/ (os[o].st = "cancelled" /\ ~os[o].seen)))

\* wallet.js matches(got, want, coin)
Matches(a, o) == IF G_MATCH_WINDOW THEN a >= 2 * os[o].tag /\ a < 2 * os[o].tag + 2 ELSE a > 0
\* wallet.js claim(txid, orderId)
CanClaim(t, o) == claimed[t] = None \/ ~G_CLAIM_ONCE \/ claimed[t] = o
\* the rows.find(...) condition in checkEvm / the loop in checkSol
Sees(t, o) == tx[t].sent /\ Matches(tx[t].amt, o) /\ (G_SINCE => o \in tx[t].after) /\ CanClaim(t, o)

------------------------------------------------------------------------
(* Buyers, staff and the chain *)

\* wallet.create -> claimAmount -> pickTag: the smallest tag no pending or recent order uses
Open(o) ==
  /\ os[o].st = "none"
  /\ LET keeps(x) == \/ os[x].st = "pending"
                     \/ (os[x].st \in Ended /\ G_TAG_KEEPS_ENDED /\ Recent(x))
                     \/ (os[x].st = "delivered" /\ G_TAG_KEEPS_DELIVERED /\ Recent(x))
         used == {os[x].tag : x \in {x \in Orders : keeps(x)}}
         free == Tags \ used
     IN /\ free # {}
        /\ os' = [os EXCEPT ![o] = [st |-> "pending", tag |-> Min(free), born |-> day, seen |-> FALSE, alert |-> FALSE]]
  /\ UNCHANGED <<day, tx, claimed, credited, reported, dropped>>

\* the expiry loop or the buyer's Cancel (both refuse once a payment was seen or staff hold it)
EndsUnpaid(o) ==
  /\ os[o].st = "pending" /\ ~os[o].seen /\ ~os[o].alert
  /\ \E st \in {"expired", "cancelled"} : os' = [os EXCEPT ![o].st = st]
  /\ UNCHANGED <<day, tx, claimed, credited, reported, dropped>>

\* /order cancel after a payment was seen: staff are told to refund it by hand (before that, it is like the buyer's Cancel)
StaffCancels(o) ==
  /\ os[o].st = "pending" /\ os[o].seen
  /\ os' = [os EXCEPT ![o].st = "cancelled", ![o].alert = TRUE]
  /\ UNCHANGED <<day, tx, claimed, credited, reported, dropped>>

\* someone sends coins meant for order o
BuyerSends(t, o, kind) ==
  /\ ~tx[t].sent /\ os[o].st # "none"
  /\ tx' = [tx EXCEPT ![t] = [sent |-> TRUE, amt |-> Amount(kind, os[o].tag), kind |-> kind, for |-> o,
                               after |-> {x \in Orders : os[x].st # "none"}, day |-> day, final |-> FALSE]]
  /\ UNCHANGED <<day, os, claimed, credited, reported, dropped>>

Confirms(t) ==
  /\ tx[t].sent /\ ~tx[t].final /\ tx' = [tx EXCEPT ![t].final = TRUE]
  /\ UNCHANGED <<day, os, claimed, credited, reported, dropped>>

\* What the bot's loops always get to before a day goes by (pollPayments runs every few seconds: every open order, then the 10
\* ended ones it looked at longest ago, so 400 ended orders take it about 14 minutes; reportStrays runs every 2 minutes):
\* a watched order taking a payment nobody has, and posting an unmatched payment of today.
StraysMay == G_STRAY_ANY \/ \E x \in Orders : Recent(x) /\ os[x].st \notin {"none", "delivered"}   \* `if (!mine.length) continue;`
Reportable(t) == tx[t].sent /\ tx[t].day = day /\ claimed[t] = None /\ t \notin reported
LoopsDue == \/ \E o \in Orders, t \in TxIds : Watched(o) /\ Sees(t, o) /\ claimed[t] = None
            \/ (StraysMay /\ \E t \in TxIds : Reportable(t))

\* 24 hours go by. A transaction from the day that ends is never looked at again unless an open order can still take it.
DayPasses ==
  /\ day < MaxDay /\ ~LoopsDue /\ day' = day + 1
  /\ \E o \in Orders : os[o].st # "none"   \* (days with no orders change nothing)
  /\ dropped' = dropped \cup {t \in TxIds : tx[t].sent /\ tx[t].day = day /\ claimed[t] = None /\ t \notin reported
                                           /\ ~\E o \in Orders : os[o].st = "pending" /\ Sees(t, o)}
  /\ UNCHANGED <<os, tx, claimed, credited, reported>>

------------------------------------------------------------------------
(* pollPayments, one order *)

\* what pollPayments does with the answer (status) for order o
Act(o, r) ==
  LET s == os[o]
      ended == s.st # "pending"
  IN IF ~s.seen /\ ended /\ r # "paid" THEN
       \/ os' = [os EXCEPT ![o].st = "pending", ![o].seen = TRUE]   \* rereserve found stock: open again, timer stopped
       \/ os' = [os EXCEPT ![o].alert = G_LATE_ALERT]               \* no stock: latepay.<id> staff alert
     ELSE IF r # "paid" THEN os' = [os EXCEPT ![o].seen = TRUE]
     ELSE IF ended THEN
       \/ os' = [os EXCEPT ![o].st = "delivered", ![o].seen = TRUE]                         \* rereserve, then deliver()
       \/ os' = [os EXCEPT ![o].st = "paid_no_stock", ![o].seen = TRUE, ![o].alert = TRUE]   \* paid_no_stock, staff alert
     ELSE
       \/ os' = [os EXCEPT ![o].st = "delivered", ![o].seen = TRUE]                         \* deliver()
       \/ os' = [os EXCEPT ![o].seen = TRUE, ![o].alert = TRUE]                             \* deliver() holds it for staff

\* prov.check(snap) finds a matching transaction (claiming it) and the loop acts on it
Poll(o) ==
  /\ Watched(o)
  /\ \E t \in TxIds :
       /\ Sees(t, o)
       /\ claimed' = [claimed EXCEPT ![t] = IF @ = None THEN o ELSE @]
       /\ credited' = credited \cup {<<t, o>>}
       /\ Act(o, IF tx[t].final THEN "paid" ELSE "confirming")
  /\ UNCHANGED <<day, tx, reported, dropped>>

\* reportStrays -> strays(): an incoming tx of the last day that no order claimed is posted to staff once
Strays ==
  /\ StraysMay
  /\ \E t \in TxIds : Reportable(t) /\ reported' = reported \cup {t}
  /\ UNCHANGED <<day, os, tx, claimed, credited, dropped>>

Step(name, x) == last' = <<name, x>>

Next ==
  \/ (DayPasses /\ Step("DayPasses", day + 1))
  \/ (Strays /\ Step("Strays", 0))
  \/ \E o \in Orders :
       \/ (Open(o) /\ Step("Open", o))
       \/ (EndsUnpaid(o) /\ Step("EndsUnpaid", o))
       \/ (StaffCancels(o) /\ Step("StaffCancels", o))
       \/ (Poll(o) /\ Step("Poll", o))
  \/ \E t \in TxIds :
       \/ (Confirms(t) /\ Step("Confirms", t))
       \/ \E o \in Orders, k \in Kinds : BuyerSends(t, o, k) /\ Step("BuyerSends", t)

Spec == Init /\ [][Next]_vars

\* Orders are interchangeable, and so are payments: TLC checks one of each mirror-image state.
Symmetry == Permutations(Orders) \cup Permutations(TxIds)

------------------------------------------------------------------------
(* The rules *)

\* Each payment counts for at most one order.
OnePaymentOneOrder == \A t \in TxIds : Cardinality({o \in Orders : <<t, o>> \in credited}) <= 1
\* An order is only delivered after a payment of at least its amount was counted for it.
PaidInFull == \A o \in Orders : os[o].st = "delivered" => \E t \in TxIds : <<t, o>> \in credited /\ tx[t].amt >= 2 * os[o].tag
\* A payment of the right amount, sent within a day of its order being made, never completes a different order.
RightOrder == \A t \in TxIds, o \in Orders :
  (<<t, o>> \in credited /\ tx[t].kind = "exact" /\ tx[t].day = os[tx[t].for].born) => tx[t].for = o
\* A payment is never silently dropped: it is matched to an order, or posted to staff as unmatched; and an
\* order that took a payment it can't deliver (ended, no stock) has staff told.
LateNeverDropped ==
  /\ dropped = {}
  /\ \A t \in TxIds, o \in Orders : <<t, o>> \in credited => (os[o].st \in {"pending", "delivered"} \/ os[o].alert)
=============================================================================
