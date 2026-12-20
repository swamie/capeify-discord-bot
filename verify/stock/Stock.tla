---------------------------- MODULE Stock ----------------------------
(***************************************************************************)
(* Where every cape code is while orders, suppliers and staff all change   *)
(* the shelf at the same time.                                              *)
(*                                                                         *)
(* Each SQL helper in src/db.js that moves codes (reserve, release,        *)
(* rereserve, topUp, swapBad, fulfill, pull, decideReview, requeue,        *)
(* forget) runs inside tx(), and replaceById in src/features/shop.js does  *)
(* too, so each is one step here. The only await that matters for the      *)
(* shelf is the code check: codecheck.checkOrder() reads an order's codes, *)
(* waits for Microsoft, and swapBad() acts on the answer later, so that is *)
(* two steps (CheckStarts, then CheckFails/CheckPasses).                   *)
(*                                                                         *)
(* Who calls a helper does not matter for the shelf (orders/Orders.tla     *)
(* checks that), so the order steps may run whenever the code would let    *)
(* them: deliver() can reach topUp/fulfill from a stale Force button on    *)
(* any order that is not delivered.                                        *)
(*                                                                         *)
(* The G_* constants are the guards in the real code that keep the rules   *)
(* true. verify/stock/run.js reads src/ and sets each one TRUE only if its *)
(* guard is still in the code.                                             *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Orders, Codes,
  G_RELEASE_PENDING,   \* db.js orders.release: only ends an order whose status is still 'pending'
  G_RELEASE_RESERVED,  \* db.js orders.release: frees only the order's codes that are still 'reserved' (not swapped-out bad ones)
  G_RELEASE_PULL,      \* db.js orders.release: a code flagged pull_on_release goes to 'removed', not back on the shelf
  G_TOPUP_PENDING,     \* db.js orders.topUp: only fills an order that is 'pending'
  G_REFILL_ENDED,      \* db.js orders.rereserve: only refills an ended order that holds no codes
  G_SWAP_PENDING,      \* db.js orders.swapBad: does nothing once the order is no longer 'pending'
  G_SWAP_RESERVED,     \* db.js orders.swapBad: only marks the code bad if it is still reserved for this order
  G_FULFILL_RESERVED,  \* db.js orders.fulfill: sells only the order's codes that are still 'reserved'
  G_PULL_FREE_ONLY,    \* db.js codes.pull/pullIds, trust.pullCodes/ban: take off sale only codes on the shelf or in review
  G_PULL_FLAG,         \* ...and flag reserved ones pull_on_release instead, so they leave when their order lets go
  G_REVIEW_ONLY,       \* db.js trust.decideReview, trust.js recheckHeld: move only codes still in 'review'
  G_REQUEUE_AVAILABLE, \* db.js trust.requeue: moves only codes on the shelf back into review
  G_REPLACE_SHELF,     \* shop.js replaceById: the replacement comes off the shelf (status = 'available')
  G_TRIG_SELL,         \* db.js codes_guard_sell/codes_guard_sold triggers: a code can be sold only off the shelf or to the order holding it
  G_FORGET_FREE        \* db.js codes.forget: never deletes a reserved code

None == 0
Capes == {"A", "B"}
CapeOf(c) == IF c = 3 THEN "B" ELSE "A"   \* codes 1 and 2 are one cape, code 3 is another
Ended == {"expired", "cancelled", "paid_no_stock"}
Gone == {"bad", "removed"}

VARIABLES
  cs,       \* code rows: [s: unlisted|review|available|reserved|sold|bad|removed, o: order_id, pull: pull_on_release]
  os,       \* order rows: [st: none|pending|expired|cancelled|paid_no_stock|delivered, cape]
  chk,      \* code check in flight per order: the code it read, or None
  why,      \* per code, why it may be off sale: "" | "pulled" (supplier pull, ban, rejected review) | "failed" (checker or staff found it bad)
  robbed,   \* history: a code was taken from an open order by something other than its own code check
  last      \* <<step name, order or code>> of the step that led here, for reading traces

vars == <<cs, os, chk, why, robbed, last>>

Init ==
  /\ cs = [c \in Codes |-> [s |-> "available", o |-> None, pull |-> FALSE]]   \* listed by codes.add, on the shelf
  /\ os = [o \in Orders |-> [st |-> "none", cape |-> "A"]]   \* order 1 is for cape A; order 2 may be for either
  /\ chk = [o \in Orders |-> None]
  /\ why = [c \in Codes |-> ""]
  /\ robbed = FALSE
  /\ last = <<"Start", 0>>

\* Codes start on the shelf; a strike's requeue puts them in review, which covers new listings that wait for review.

Held(d, o) == {c \in Codes : d[c].s = "reserved" /\ d[c].o = o}
Shelf(d, cape) == {c \in Codes : d[c].s = "available" /\ CapeOf(c) = cape}
Take(d, c, o) == [d EXCEPT ![c] = [s |-> "reserved", o |-> o, pull |-> FALSE]]
Pulled(c) == why[c] # ""
Failed(c) == why[c] = "failed"
MarkPulled(c) == why' = [why EXCEPT ![c] = IF @ = "failed" THEN @ ELSE "pulled"]
MarkFailed(c) == why' = [why EXCEPT ![c] = "failed"]

------------------------------------------------------------------------
(* Suppliers and staff *)

\* trust.decideReview (staff) or recheckHeld (checker) settles a listing: on the shelf, or removed
StaffReviews(c, ok) ==
  /\ IF G_REVIEW_ONLY THEN cs[c].s = "review" ELSE cs[c].s # "unlisted"
  /\ cs' = [cs EXCEPT ![c].s = IF ok THEN "available" ELSE "removed"]   \* order_id is left as it was
  /\ IF ok THEN UNCHANGED why ELSE MarkPulled(c)
  /\ UNCHANGED <<os, chk>>

\* trust.requeue after a strike: the supplier's shelf goes back into review
Requeue(c) ==
  /\ IF G_REQUEUE_AVAILABLE THEN cs[c].s = "available" ELSE cs[c].s # "unlisted"
  /\ cs' = [cs EXCEPT ![c].s = "review"]
  /\ UNCHANGED <<os, chk, why>>

\* codes.pull / codes.pullIds (supplier), trust.pullCodes / trust.ban (staff)
SupplierPulls(c) ==
  /\ cs[c].s # "unlisted"
  /\ MarkPulled(c)
  /\ cs' = [cs EXCEPT ![c] =
        IF (IF G_PULL_FREE_ONLY THEN @.s \in {"available", "review"} ELSE TRUE) THEN [@ EXCEPT !.s = "removed"]
        ELSE IF G_PULL_FLAG /\ @.s = "reserved" THEN [@ EXCEPT !.pull = TRUE]
        ELSE @]
  /\ UNCHANGED <<os, chk>>

\* /codes forget: deletes the row (listing it again would be a new row, so the model stops following it)
StaffForgets(c) ==
  /\ cs[c].s # "unlisted" /\ (G_FORGET_FREE => cs[c].s # "reserved")
  /\ cs' = [cs EXCEPT ![c] = [s |-> "unlisted", o |-> None, pull |-> FALSE]]
  /\ why' = [why EXCEPT ![c] = ""]
  /\ UNCHANGED <<os, chk>>

\* /order replace (shop.js replaceById): the sold code goes bad, the next one is sold to the same order, all in one tx
StaffReplaces(o, c) ==
  /\ os[o].st = "delivered" /\ cs[c].s = "sold" /\ cs[c].o = o
  /\ LET d1 == [cs EXCEPT ![c].s = "bad"]
         cands == {n \in Codes : n # c /\ CapeOf(n) = os[o].cape /\ (IF G_REPLACE_SHELF THEN d1[n].s = "available" ELSE d1[n].s # "unlisted")}
     IN \/ /\ cands = {}          \* "Marked bad, but there is no other code": the tx still commits the bad mark
           /\ cs' = d1 /\ MarkFailed(c)
        \/ \E n \in cands :
             IF G_TRIG_SELL /\ ~(d1[n].s = "available" \/ (d1[n].s \in {"reserved", "sold"} /\ d1[n].o = o))
             THEN UNCHANGED <<cs, why>>   \* the trigger aborts the whole tx
             ELSE cs' = [d1 EXCEPT ![n] = [@ EXCEPT !.s = "sold", !.o = o]] /\ MarkFailed(c)
  /\ UNCHANGED <<os, chk>>

------------------------------------------------------------------------
(* Orders *)

\* orders.reserve: the order is made with the cheapest code of its cape
BuyerOpens(o) ==
  /\ os[o].st = "none"
  /\ \E cape \in (IF o = 1 THEN {"A"} ELSE Capes), c \in Codes :
       /\ c \in Shelf(cs, cape)
       /\ os' = [os EXCEPT ![o] = [st |-> "pending", cape |-> cape]]
       /\ cs' = Take(cs, c, o)
  /\ UNCHANGED <<chk, why>>

\* codecheck.checkOrder reads the order's reserved codes, then awaits the checker
CheckStarts(o) ==
  /\ os[o].st = "pending" /\ chk[o] = None
  /\ \E c \in Held(cs, o) : chk' = [chk EXCEPT ![o] = c]
  /\ UNCHANGED <<cs, os, why>>

CheckPasses(o) ==
  /\ chk[o] # None /\ chk' = [chk EXCEPT ![o] = None]
  /\ UNCHANGED <<cs, os, why>>

\* the checker says the code is used (status 'bad') or its record is no longer valid ('removed'): orders.swapBad
CheckFails(o) ==
  /\ chk[o] # None /\ chk' = [chk EXCEPT ![o] = None]
  /\ LET c == chk[o] IN
     IF (G_SWAP_PENDING /\ os[o].st # "pending") \/ (G_SWAP_RESERVED /\ ~(cs[c].s = "reserved" /\ cs[c].o = o))
     THEN UNCHANGED <<cs, why>>   \* STALE
     ELSE \E bad \in Gone :
            LET d1 == [cs EXCEPT ![c].s = bad] IN   \* order_id is left on the bad code
            /\ MarkFailed(c)
            /\ \/ cs' = d1                                            \* no stock to swap in (or it would overpay)
               \/ \E n \in Shelf(d1, os[o].cape) : cs' = Take(d1, n, o)
  /\ UNCHANGED os

\* orders.release(id, 'expired' | 'cancelled'): expiry loop, buyer Cancel, /order cancel, a deleted ticket
Release(o) ==
  /\ os[o].st # "none" /\ (G_RELEASE_PENDING => os[o].st = "pending")
  /\ \E st \in {"expired", "cancelled"} : os' = [os EXCEPT ![o].st = st]
  /\ cs' = [c \in Codes |->
        IF cs[c].o = o /\ (G_RELEASE_RESERVED => cs[c].s = "reserved")
        THEN [s |-> IF G_RELEASE_PULL /\ cs[c].pull THEN "removed" ELSE "available", o |-> None, pull |-> FALSE]
        ELSE cs[c]]
  /\ UNCHANGED <<chk, why>>

\* orders.rereserve: a late payment refills an ended order and opens it again
LateRefill(o) ==
  /\ os[o].st # "none"
  /\ IF G_REFILL_ENDED THEN os[o].st \in Ended /\ Held(cs, o) = {} ELSE TRUE
  /\ \E c \in Shelf(cs, os[o].cape) : cs' = Take(cs, c, o)
  /\ os' = [os EXCEPT ![o].st = "pending"]
  /\ UNCHANGED <<chk, why>>

\* pollPayments: paid after it ended and rereserve found nothing on the shelf
PaidNoStock(o) ==
  /\ os[o].st \in {"expired", "cancelled"} /\ Shelf(cs, os[o].cape) = {}
  /\ os' = [os EXCEPT ![o].st = "paid_no_stock"]
  /\ UNCHANGED <<cs, chk, why>>

\* deliver() -> orders.topUp: fill the order back up to one code
TopUp(o) ==
  /\ os[o].st \notin {"none", "delivered"} /\ (G_TOPUP_PENDING => os[o].st = "pending")
  /\ Held(cs, o) = {}
  /\ \E c \in Shelf(cs, os[o].cape) : cs' = Take(cs, c, o)
  /\ UNCHANGED <<os, chk, why>>

\* deliver() -> orders.fulfill: sell the order's codes and mark it delivered (or hold it for staff if short)
Fulfill(o) ==
  /\ os[o].st \notin {"none", "delivered"}
  /\ LET rows == {c \in Codes : cs[c].o = o /\ (G_FULFILL_RESERVED => cs[c].s = "reserved")} IN
     /\ rows # {}
     /\ cs' = [c \in Codes |-> IF c \in rows THEN [cs[c] EXCEPT !.s = "sold"] ELSE cs[c]]
     /\ os' = [os EXCEPT ![o].st = "delivered"]
  /\ UNCHANGED <<chk, why>>

------------------------------------------------------------------------

\* Did an open order (other than `own`, whose code check may swap its code) lose a code it was holding?
Robs(own) == \E o \in Orders \ {own} : os[o].st = "pending" /\ os'[o].st = "pending" /\ ~(Held(cs, o) \subseteq Held(cs', o))

Step(name, x, own) == /\ last' = <<name, x>>
                      /\ robbed' = (robbed \/ Robs(own))

Next ==
  \/ \E c \in Codes :
       \/ (\E ok \in BOOLEAN : StaffReviews(c, ok) /\ Step(IF ok THEN "StaffApproves" ELSE "StaffRejects", c, None))
       \/ (Requeue(c) /\ Step("Requeue", c, None))
       \/ (SupplierPulls(c) /\ Step("SupplierPulls", c, None))
       \/ (StaffForgets(c) /\ Step("StaffForgets", c, None))
  \/ \E o \in Orders :
       \/ (BuyerOpens(o) /\ Step("BuyerOpens", o, None))
       \/ (CheckStarts(o) /\ Step("CheckStarts", o, None))
       \/ (CheckPasses(o) /\ Step("CheckPasses", o, None))
       \/ (CheckFails(o) /\ Step("CheckFails", o, o))
       \/ (Release(o) /\ Step("Release", o, None))
       \/ (LateRefill(o) /\ Step("LateRefill", o, None))
       \/ (PaidNoStock(o) /\ Step("PaidNoStock", o, None))
       \/ (TopUp(o) /\ Step("TopUp", o, None))
       \/ (Fulfill(o) /\ Step("Fulfill", o, None))
       \/ (\E c \in Codes : StaffReplaces(o, c) /\ Step("StaffReplaces", o, None))

Spec == Init /\ [][Next]_vars

------------------------------------------------------------------------
(* The rules *)

\* An expired or cancelled order always gives its codes back: it holds none.
EndedGivesBack == \A o \in Orders : os[o].st \in Ended => Held(cs, o) = {}
\* A code held for an open order stays with it: no other order, staff tool or supplier action takes it
\* (only the order's own code check may swap it, and only the order ending or delivering lets it go).
HeldCodeKept == ~robbed
\* Every code is somewhere that makes sense: reserved only for an open order, sold only to a delivered one,
\* on the shelf or in review only when no order holds it, and removed only if someone pulled it or it failed a check.
CodeAccounted == \A c \in Codes :
  /\ cs[c].s = "reserved" => os[cs[c].o].st = "pending"
  /\ cs[c].s = "sold" => os[cs[c].o].st = "delivered"
  /\ cs[c].s \in {"available", "review"} => cs[c].o = None
  /\ cs[c].s = "removed" => Pulled(c)
\* A code that failed a check never goes back on sale or to a buyer.
BadStaysOff == \A c \in Codes : Failed(c) => cs[c].s \in Gone
\* A code a supplier pulled (or staff banned or rejected) never goes back on the shelf; one that was already in an open order may still be sold to it.
PulledStaysOff == \A c \in Codes : Pulled(c) => (cs[c].s \in Gone \cup {"sold"} \/ (cs[c].s = "reserved" /\ cs[c].pull))
\* An order holds at most the one code it was for, and only codes of its own cape.
NoOverfill == \A o \in Orders :
  /\ Cardinality({c \in Codes : cs[c].o = o /\ cs[c].s \in {"reserved", "sold"}}) <= 1
  /\ \A c \in Codes : (cs[c].o = o /\ cs[c].s \in {"reserved", "sold"}) => CapeOf(c) = os[o].cape
=============================================================================
