---- MODULE Credit ----
EXTENDS Integers, FiniteSets

CONSTANTS
  G_TX_IDEMPOTENT,
  G_NON_NEGATIVE,
  G_CAPTURE_RESERVED,
  G_RELEASE_RESERVED,
  G_REFUND_CAP,
  G_DAILY_LIMIT

VARIABLES
  avail,       \* [u \in {"A", "B"} -> Nat]
  res,         \* [u \in {"A", "B"} -> Nat]
  ordState,    \* "none" | "reserved" | "captured" | "released" | "refunded"
  ordCredit,   \* credit held in order:<id> account
  payUsed,     \* A's rolling 24h /pay total
  txDone,      \* set of committed txKeys
  refundCount, \* number of refunds executed on order
  last

vars == <<avail, res, ordState, ordCredit, payUsed, txDone, refundCount, last>>

Users == {"A", "B"}
MaxPay == 25
InitBal == 30
OrdAmt == 10
PayAmt == 15

Init ==
  /\ avail = [u \in Users |-> IF u = "A" THEN InitBal ELSE 0]
  /\ res = [u \in Users |-> 0]
  /\ ordState = "none"
  /\ ordCredit = 0
  /\ payUsed = 0
  /\ txDone = {}
  /\ refundCount = 0
  /\ last = <<"Start", "">>

\* Buyer A reserves OrdAmt for an order
ReserveOrder ==
  /\ ordState = "none"
  /\ (~G_TX_IDEMPOTENT \/ "ord-res" \notin txDone)
  /\ (~G_NON_NEGATIVE \/ avail["A"] >= OrdAmt)
  /\ avail' = [avail EXCEPT !["A"] = @ - OrdAmt]
  /\ res' = [res EXCEPT !["A"] = @ + OrdAmt]
  /\ ordState' = "reserved"
  /\ txDone' = txDone \cup {"ord-res"}
  /\ UNCHANGED <<ordCredit, payUsed, refundCount>>
  /\ last' = <<"ReserveOrder", "A">>

\* Order capture (fulfill) races with cancel/release
CaptureOrder ==
  /\ (~G_CAPTURE_RESERVED \/ (ordState = "reserved" /\ res["A"] >= OrdAmt))
  /\ (~G_TX_IDEMPOTENT \/ "ord-cap" \notin txDone)
  /\ res' = [res EXCEPT !["A"] = @ - OrdAmt]
  /\ ordCredit' = ordCredit + OrdAmt
  /\ ordState' = "captured"
  /\ txDone' = txDone \cup {"ord-cap"}
  /\ UNCHANGED <<avail, payUsed, refundCount>>
  /\ last' = <<"CaptureOrder", "A">>

\* Order cancel/release races with capture
ReleaseOrder ==
  /\ (~G_RELEASE_RESERVED \/ (ordState = "reserved" /\ res["A"] >= OrdAmt))
  /\ (~G_TX_IDEMPOTENT \/ "ord-rel" \notin txDone)
  /\ res' = [res EXCEPT !["A"] = @ - OrdAmt]
  /\ avail' = [avail EXCEPT !["A"] = @ + OrdAmt]
  /\ ordState' = "released"
  /\ txDone' = txDone \cup {"ord-rel"}
  /\ UNCHANGED <<ordCredit, payUsed, refundCount>>
  /\ last' = <<"ReleaseOrder", "A">>

\* Order refund after capture (must happen at most once)
RefundOrder ==
  /\ ordState \in {"captured", "refunded"}
  /\ (~G_REFUND_CAP \/ ordCredit >= OrdAmt)
  /\ (~G_TX_IDEMPOTENT \/ "ord-ref" \notin txDone)
  /\ ordCredit' = ordCredit - OrdAmt
  /\ avail' = [avail EXCEPT !["A"] = @ + OrdAmt]
  /\ ordState' = "refunded"
  /\ refundCount' = refundCount + 1
  /\ txDone' = txDone \cup {"ord-ref"}
  /\ UNCHANGED <<res, payUsed>>
  /\ last' = <<"RefundOrder", "A">>

\* Two concurrent /pay commands from A to B (keys p1 and p2)
Pay(k) ==
  /\ (~G_TX_IDEMPOTENT \/ k \notin txDone)
  /\ (~G_NON_NEGATIVE \/ avail["A"] >= PayAmt)
  /\ (~G_DAILY_LIMIT \/ payUsed + PayAmt <= MaxPay)
  /\ avail' = [avail EXCEPT !["A"] = @ - PayAmt, !["B"] = @ + PayAmt]
  /\ payUsed' = payUsed + PayAmt
  /\ txDone' = txDone \cup {k}
  /\ UNCHANGED <<res, ordState, ordCredit, refundCount>>
  /\ last' = <<"Pay", k>>

Next ==
  \/ ReserveOrder
  \/ CaptureOrder
  \/ ReleaseOrder
  \/ RefundOrder
  \/ Pay("p1")
  \/ Pay("p2")

Spec == Init /\ [][Next]_vars

\* ---- Invariants ----
NeverNegative ==
  /\ \A u \in Users : avail[u] >= 0 /\ res[u] >= 0
  /\ ordCredit >= 0

ConservationOfCredit ==
  avail["A"] + avail["B"] + res["A"] + res["B"] + ordCredit = InitBal

ReservedSpentOrReleasedNeverBoth ==
  ~("ord-cap" \in txDone /\ "ord-rel" \in txDone)

RefundAtMostOnce ==
  refundCount <= 1

PayLimitRespected ==
  payUsed <= MaxPay

====
