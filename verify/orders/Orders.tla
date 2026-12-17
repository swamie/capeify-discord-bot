---------------------------- MODULE Orders ----------------------------
(***************************************************************************)
(* How orders and their codes change while the bot's background loops and *)
(* staff buttons run at the same time.                                     *)
(*                                                                         *)
(* The bot is one Node process: code between two `await`s runs without     *)
(* interruption, and every `await` is a point where another loop or a      *)
(* button press can run first. Each action below is one such stretch of    *)
(* code, named after the function it comes from. Every SQL helper the      *)
(* actions call (release, rereserve, topUp, fulfill) runs inside tx() in   *)
(* src/db.js, so each is one step here.                                    *)
(*                                                                         *)
(* The G_* constants are the guards in the real code that keep the rules   *)
(* true. verify/orders/run.js reads src/ and sets each one TRUE only if    *)
(* its guard is still in the code, so a change that drops a guard shows up *)
(* here as a counterexample.                                               *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Orders, Codes,
  G_RELEASE_PENDING,   \* db.js orders.release: only ends an order whose status is still 'pending'
  G_RELEASE_UNPAID,    \* db.js orders.release({unpaid}): ...and only if no payment was seen and it isn't held for staff
  G_REFILL_ENDED,     \* db.js orders.rereserve: only refills an ended order (expired/cancelled/paid_no_stock) that holds no codes
  G_FULFILL_ONCE,      \* db.js orders.fulfill: does nothing to an order that is already delivered
  G_POLL_REREAD,       \* shop.js pollPayments: reads the order again after the chain lookup, skips it unless pending/expired/cancelled
  G_NOSTOCK_GUARD,     \* shop.js pollPayments: marks paid_no_stock only WHERE status IN ('expired','cancelled')
  G_TAKE_AVAILABLE     \* db.js rereserve/topUp: UPDATE codes SET status = 'reserved' ... WHERE id = ? AND status = 'available'

Qty == 1                       \* every order is for one code
None == 0
Ended == {"expired", "cancelled", "paid_no_stock"}

VARIABLES
  db,          \* [st: order -> status, cd: code -> [s, o], seen: pay_seen_at set, hold: last_status = check_hold]
  chain,       \* what the blockchain shows for each order's payment: unpaid -> confirming -> paid
  timer,       \* the order's 30 minute hold has run out
  pp, psnap, pres,  \* pollPayments: where it is per order, the order row it read, what the chain lookup answered
  ep,          \* expireOrders: idle | listed (order is in the expired() list it read)
  sd,          \* staff /order deliver: idle | reply (awaiting the "Delivering." reply) | screen (awaiting the code check)
  fp,          \* staff Force button: idle | deferred
  deliveries, soldN, codeSales, everDel, lostPaid,  \* history for the rules
  last         \* <<step name, order>> of the step that led here, for reading traces

vars == <<db, chain, timer, pp, psnap, pres, ep, sd, fp, deliveries, soldN, codeSales, everDel, lostPaid, last>>

Init ==
  /\ db = [st |-> [o \in Orders |-> "pending"],
           cd |-> [c \in Codes |-> IF c \in Orders THEN [s |-> "reserved", o |-> c] ELSE [s |-> "available", o |-> None]],
           seen |-> [o \in Orders |-> FALSE],
           hold |-> [o \in Orders |-> FALSE]]
  /\ chain = [o \in Orders |-> "unpaid"]
  /\ timer = [o \in Orders |-> FALSE]
  /\ pp = [o \in Orders |-> "idle"] /\ psnap = [o \in Orders |-> "pending"] /\ pres = [o \in Orders |-> "unpaid"]
  /\ ep = [o \in Orders |-> "idle"] /\ sd = [o \in Orders |-> "idle"] /\ fp = [o \in Orders |-> "idle"]
  /\ deliveries = [o \in Orders |-> 0] /\ soldN = [o \in Orders |-> 0]
  /\ codeSales = [c \in Codes |-> 0] /\ everDel = [o \in Orders |-> FALSE] /\ lostPaid = [o \in Orders |-> FALSE]
  /\ last = <<"Start", None>>

------------------------------------------------------------------------
(* The SQL helpers in src/db.js, as functions from one database to the next. *)

ReservedFor(d, o) == {c \in Codes : d.cd[c].s = "reserved" /\ d.cd[c].o = o}
\* Codes a refill can take: on the shelf only, unless the 'available' guard on the UPDATE is gone.
Avail(d) == {c \in Codes : IF G_TAKE_AVAILABLE THEN d.cd[c].s = "available" ELSE d.cd[c].s # "reserved"}
Cheapest(S) == CHOOSE c \in S : \A x \in S : c <= x

\* orders.release(id, status, { unpaid }): may it end this order?
CanRelease(d, o, unpaid) ==
  /\ G_RELEASE_PENDING => d.st[o] = "pending"
  /\ (unpaid /\ G_RELEASE_UNPAID) => (~d.seen[o] /\ ~d.hold[o])
Release(d, o, s) ==
  [d EXCEPT !.st[o] = s,
            !.cd = [c \in Codes |-> IF d.cd[c].s = "reserved" /\ d.cd[c].o = o THEN [s |-> "available", o |-> None] ELSE d.cd[c]]]

\* orders.rereserve(id): refill an ended order and open it again. [ok, d]
Rereserve(d, o) ==
  IF (G_REFILL_ENDED => (d.st[o] \in Ended /\ ReservedFor(d, o) = {})) /\ Avail(d) # {}
  THEN [ok |-> TRUE, d |-> [d EXCEPT !.cd[Cheapest(Avail(d))] = [s |-> "reserved", o |-> o], !.st[o] = "pending"]]
  ELSE [ok |-> FALSE, d |-> d]

\* orders.topUp(id): fill a pending order back up to its quantity. [ok, d]
TopUp(d, o) ==
  IF d.st[o] # "pending" THEN [ok |-> FALSE, d |-> d]
  ELSE IF Cardinality(ReservedFor(d, o)) >= Qty THEN [ok |-> TRUE, d |-> d]
  ELSE IF Avail(d) = {} THEN [ok |-> FALSE, d |-> d]
  ELSE [ok |-> TRUE, d |-> [d EXCEPT !.cd[Cheapest(Avail(d))] = [s |-> "reserved", o |-> o]]]

\* holdForStaff: last_status = 'check_hold', pay_seen_at set
Hold(d, o) == [d EXCEPT !.hold[o] = TRUE, !.seen[o] = TRUE]

\* orders.fulfill(id) as one step, with the history it leaves. Sells every reserved code of the order.
Fulfill(o) ==
  LET rows == ReservedFor(db, o) IN
  IF G_FULFILL_ONCE /\ db.st[o] = "delivered" THEN UNCHANGED <<db, deliveries, soldN, codeSales, everDel>>
  ELSE IF Cardinality(rows) < Qty THEN db' = Hold(db, o) /\ UNCHANGED <<deliveries, soldN, codeSales, everDel>>
  ELSE /\ db' = [db EXCEPT !.st[o] = "delivered",
                   !.cd = [c \in Codes |-> IF c \in rows THEN [s |-> "sold", o |-> o] ELSE db.cd[c]]]
       /\ deliveries' = [deliveries EXCEPT ![o] = @ + 1]
       /\ soldN' = [soldN EXCEPT ![o] = @ + Cardinality(rows)]
       /\ codeSales' = [c \in Codes |-> IF c \in rows THEN codeSales[c] + 1 ELSE codeSales[c]]
       /\ everDel' = [everDel EXCEPT ![o] = TRUE]

\* The first, synchronous half of shop.js deliver(): give up if delivered, else topUp or hold.
\* Returns the database after it and whether the code check (the await) comes next.
DeliverStart(d, o) ==
  IF d.st[o] = "delivered" THEN [go |-> FALSE, d |-> d]
  ELSE LET tu == TopUp(d, o) IN
       IF tu.ok THEN [go |-> TRUE, d |-> tu.d] ELSE [go |-> FALSE, d |-> Hold(d, o)]

History == <<deliveries, soldN, codeSales, everDel>>

------------------------------------------------------------------------
(* The world *)

BuyerPays(o) ==
  /\ chain[o] # "paid"
  /\ chain' = [chain EXCEPT ![o] = IF @ = "unpaid" THEN "confirming" ELSE "paid"]
  /\ UNCHANGED <<db, timer, pp, psnap, pres, ep, sd, fp, History, lostPaid>>

\* Another buyer's order (not modeled in detail) is paid and fulfilled: one code on the shelf is sold to them.
\* This is how the shelf is shared between orders; a second full order would make the search far too big.
OtherOrderSells(o) ==
  /\ \E c \in Codes :
       /\ db.cd[c].s = "available"
       /\ db' = [db EXCEPT !.cd[c] = [s |-> "sold", o |-> None]]
       /\ codeSales' = [codeSales EXCEPT ![c] = @ + 1]
  /\ UNCHANGED <<chain, timer, pp, psnap, pres, ep, sd, fp, deliveries, soldN, everDel, lostPaid>>

HoldRunsOut(o) ==
  /\ ~timer[o] /\ timer' = [timer EXCEPT ![o] = TRUE]
  /\ UNCHANGED <<db, chain, pp, psnap, pres, ep, sd, fp, History, lostPaid>>

------------------------------------------------------------------------
(* shop.js pollPayments, one order at a time *)

Watchable(o) == \/ db.st[o] = "pending" \/ db.st[o] = "expired"
                \/ (db.st[o] = "cancelled" /\ ~db.seen[o])

\* the loop reaches this order in its orders.watchable() list, then awaits prov.check()
PollReadsOrder(o) ==
  /\ pp[o] = "idle" /\ Watchable(o)
  /\ pp' = [pp EXCEPT ![o] = "checking"] /\ psnap' = [psnap EXCEPT ![o] = db.st[o]]
  /\ UNCHANGED <<db, chain, timer, pres, ep, sd, fp, History, lostPaid>>

\* everything after the "cancelled, but a payment showed up" log (or straight on, if there's no log)
PollActs(o, r, s) ==
  LET seenBranch == r \in {"confirming", "paid"} /\ ~db.seen[o]
      needA == seenBranch /\ s # "pending" /\ r # "paid"
      rrA == Rereserve(db, o)
      d1 == IF needA THEN rrA.d ELSE db
      d2 == IF seenBranch THEN [d1 EXCEPT !.seen[o] = TRUE] ELSE d1
      s2 == IF seenBranch THEN d2.st[o] ELSE s
      needB == s2 # "pending"
      rrB == Rereserve(d2, o)
      d3 == IF needB THEN rrB.d ELSE d2
      ds == DeliverStart(d3, o)
  IN
  IF needA /\ ~rrA.ok THEN   \* seen late, no stock to hold: staff alert, stop
    pp' = [pp EXCEPT ![o] = "idle"] /\ UNCHANGED <<db, History>>
  ELSE IF r # "paid" THEN
    db' = d2 /\ pp' = [pp EXCEPT ![o] = "idle"] /\ UNCHANGED History
  ELSE IF needB /\ ~rrB.ok THEN   \* paid late, no stock: paid_no_stock, staff alert
    /\ db' = IF ~G_NOSTOCK_GUARD \/ d2.st[o] \in {"expired", "cancelled"} THEN [d2 EXCEPT !.st[o] = "paid_no_stock"] ELSE d2
    /\ pp' = [pp EXCEPT ![o] = "idle"] /\ UNCHANGED History
  ELSE   \* deliver(): its first half runs now, the code check is the next await
    /\ db' = ds.d
    /\ pp' = [pp EXCEPT ![o] = IF ds.go THEN "screen" ELSE "idle"]
    /\ UNCHANGED History

\* prov.check() answers: the chain state now. Then the synchronous part of the loop body.
PollGetsAnswer(o) ==
  /\ pp[o] = "checking"
  /\ LET r == chain[o]
         fresh == db.st[o]
         s == IF G_POLL_REREAD THEN fresh ELSE psnap[o]
     IN /\ pres' = [pres EXCEPT ![o] = r]
        /\ IF G_POLL_REREAD /\ fresh \notin {"pending", "expired", "cancelled"}
           THEN pp' = [pp EXCEPT ![o] = "idle"] /\ UNCHANGED <<db, History, psnap>>
           ELSE IF r \in {"confirming", "paid"} /\ ~db.seen[o] /\ s = "cancelled"
           THEN pp' = [pp EXCEPT ![o] = "logging"] /\ psnap' = [psnap EXCEPT ![o] = s] /\ UNCHANGED <<db, History>>
           ELSE PollActs(o, r, s) /\ UNCHANGED psnap
  /\ UNCHANGED <<chain, timer, ep, sd, fp, lostPaid>>

\* after `await guild.log(... was cancelled, but a payment ...)`
PollAfterLog(o) ==
  /\ pp[o] = "logging"
  /\ PollActs(o, pres[o], psnap[o])
  /\ UNCHANGED <<chain, timer, psnap, pres, ep, sd, fp, lostPaid>>

\* deliver(): screenOrder() answered, then orders.fulfill()
PollDelivers(o) ==
  /\ pp[o] = "screen" /\ Fulfill(o) /\ pp' = [pp EXCEPT ![o] = "idle"]
  /\ UNCHANGED <<chain, timer, psnap, pres, ep, sd, fp, lostPaid>>

------------------------------------------------------------------------
(* shop.js expireOrders: reads orders.expired(), then expires each in turn (awaiting card edits in between) *)

ExpireLists(o) ==
  /\ ep[o] = "idle" /\ timer[o] /\ db.st[o] = "pending" /\ ~db.seen[o] /\ ~db.hold[o]
  /\ ep' = [ep EXCEPT ![o] = "listed"]
  /\ UNCHANGED <<db, chain, timer, pp, psnap, pres, sd, fp, History, lostPaid>>

ExpireRuns(o) ==
  /\ ep[o] = "listed" /\ ep' = [ep EXCEPT ![o] = "idle"]
  /\ IF CanRelease(db, o, TRUE)
     THEN /\ db' = Release(db, o, "expired")
          /\ lostPaid' = [lostPaid EXCEPT ![o] = @ \/ db.seen[o] \/ db.hold[o]]
     ELSE UNCHANGED <<db, lostPaid>>
  /\ UNCHANGED <<chain, timer, pp, psnap, pres, sd, fp, History>>

------------------------------------------------------------------------
(* Buttons and commands *)

\* order:cancel in the ticket: pending and no payment seen, then release(..., { unpaid: true })
BuyerCancels(o) ==
  /\ db.st[o] = "pending" /\ ~db.seen[o] /\ CanRelease(db, o, TRUE)
  /\ db' = Release(db, o, "cancelled")
  /\ UNCHANGED <<chain, timer, pp, psnap, pres, ep, sd, fp, History, lostPaid>>

\* /order deliver (commands.js): after deferReply, re-reserve an ended order, await the reply, then deliver()
StaffDeliverStarts(o) ==
  /\ sd[o] = "idle" /\ db.st[o] # "delivered"
  /\ IF db.st[o] = "pending" THEN sd' = [sd EXCEPT ![o] = "reply"] /\ UNCHANGED db
     ELSE LET rr == Rereserve(db, o) IN
          /\ rr.ok /\ db' = rr.d /\ sd' = [sd EXCEPT ![o] = "reply"]
  /\ UNCHANGED <<chain, timer, pp, psnap, pres, ep, fp, History, lostPaid>>

\* deliver() first half; force:true skips the code check and fulfills straight away
StaffDeliverRuns(o) ==
  /\ sd[o] = "reply"
  /\ LET ds == DeliverStart(db, o) IN
     \/ /\ db' = ds.d /\ sd' = [sd EXCEPT ![o] = IF ds.go THEN "screen" ELSE "idle"]
        /\ UNCHANGED History
     \/ /\ ds.go /\ sd' = [sd EXCEPT ![o] = "idle"]
        /\ LET rows == ReservedFor(ds.d, o) IN   \* force: fulfill in the same tick
           IF Cardinality(rows) < Qty THEN db' = Hold(ds.d, o) /\ UNCHANGED History
           ELSE /\ db' = [ds.d EXCEPT !.st[o] = "delivered", !.cd = [c \in Codes |-> IF c \in rows THEN [s |-> "sold", o |-> o] ELSE ds.d.cd[c]]]
                /\ deliveries' = [deliveries EXCEPT ![o] = @ + 1] /\ soldN' = [soldN EXCEPT ![o] = @ + Cardinality(rows)]
                /\ codeSales' = [c \in Codes |-> IF c \in rows THEN codeSales[c] + 1 ELSE codeSales[c]]
                /\ everDel' = [everDel EXCEPT ![o] = TRUE]
  /\ UNCHANGED <<chain, timer, pp, psnap, pres, ep, fp, lostPaid>>

StaffDeliverFinishes(o) ==
  /\ sd[o] = "screen" /\ Fulfill(o) /\ sd' = [sd EXCEPT ![o] = "idle"]
  /\ UNCHANGED <<chain, timer, pp, psnap, pres, ep, fp, lostPaid>>

\* order:force on a held order: status checked, await deferUpdate, then deliver(force) = topUp + fulfill in one tick
StaffPressesForce(o) ==
  /\ fp[o] = "idle" /\ db.hold[o] /\ db.st[o] # "delivered"
  /\ fp' = [fp EXCEPT ![o] = "deferred"]
  /\ UNCHANGED <<db, chain, timer, pp, psnap, pres, ep, sd, History, lostPaid>>

ForceDelivers(o) ==
  /\ fp[o] = "deferred" /\ fp' = [fp EXCEPT ![o] = "idle"]
  /\ LET ds == DeliverStart(db, o) IN
     IF ~ds.go THEN db' = ds.d /\ UNCHANGED History
     ELSE LET rows == ReservedFor(ds.d, o) IN
          /\ db' = [ds.d EXCEPT !.st[o] = "delivered", !.cd = [c \in Codes |-> IF c \in rows THEN [s |-> "sold", o |-> o] ELSE ds.d.cd[c]]]
          /\ deliveries' = [deliveries EXCEPT ![o] = @ + 1] /\ soldN' = [soldN EXCEPT ![o] = @ + Cardinality(rows)]
          /\ codeSales' = [c \in Codes |-> IF c \in rows THEN codeSales[c] + 1 ELSE codeSales[c]]
          /\ everDel' = [everDel EXCEPT ![o] = TRUE]
  /\ UNCHANGED <<chain, timer, pp, psnap, pres, ep, sd, lostPaid>>

\* /order cancel: o.status === 'pending' read, then release(id, 'cancelled') in the same tick (staff refund by hand)
StaffCancels(o) ==
  /\ db.st[o] = "pending" /\ CanRelease(db, o, FALSE)
  /\ db' = Release(db, o, "cancelled")
  /\ UNCHANGED <<chain, timer, pp, psnap, pres, ep, sd, fp, History, lostPaid>>

Step(name, o) == last' = <<name, o>>

Next == \E o \in Orders :
  \/ (BuyerPays(o) /\ Step("BuyerPays", o))
  \/ (HoldRunsOut(o) /\ Step("HoldRunsOut", o))
  \/ (OtherOrderSells(o) /\ Step("OtherOrderSells", o))
  \/ (PollReadsOrder(o) /\ Step("PollReadsOrder", o))
  \/ (PollGetsAnswer(o) /\ Step("PollGetsAnswer", o))
  \/ (PollAfterLog(o) /\ Step("PollAfterLog", o))
  \/ (PollDelivers(o) /\ Step("PollDelivers", o))
  \/ (ExpireLists(o) /\ Step("ExpireLists", o))
  \/ (ExpireRuns(o) /\ Step("ExpireRuns", o))
  \/ (BuyerCancels(o) /\ Step("BuyerCancels", o))
  \/ (StaffDeliverStarts(o) /\ Step("StaffDeliverStarts", o))
  \/ (StaffDeliverRuns(o) /\ Step("StaffDeliverRuns", o))
  \/ (StaffDeliverFinishes(o) /\ Step("StaffDeliverFinishes", o))
  \/ (StaffPressesForce(o) /\ Step("StaffPressesForce", o))
  \/ (ForceDelivers(o) /\ Step("ForceDelivers", o))
  \/ (StaffCancels(o) /\ Step("StaffCancels", o))

Spec == Init /\ [][Next]_vars

------------------------------------------------------------------------
(* The rules *)

\* A paid order's codes go out once: the buyer is never sent a second set for one payment.
DeliveredOnce == \A o \in Orders : deliveries[o] <= 1
\* An order never gets more codes than it was for (suppliers are never paid for codes nobody bought).
NoOverDelivery == \A o \in Orders : soldN[o] <= Qty
\* A code is sold once, to one order.
CodeSoldOnce == \A c \in Codes : codeSales[c] <= 1
\* A delivered order stays delivered (it is never expired, cancelled or reopened afterwards).
DeliveredStays == \A o \in Orders : everDel[o] => db.st[o] = "delivered"
\* The expiry timer never ends an order whose payment was already seen (its codes would go back on sale).
PaidOrderKept == \A o \in Orders : ~lostPaid[o]

\* keeps the search finite once a rule is already broken
Bound == /\ \A o \in Orders : deliveries[o] <= 2 /\ soldN[o] <= 3
         /\ \A c \in Codes : codeSales[c] <= 2
=============================================================================
