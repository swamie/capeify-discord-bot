---- MODULE Split ----
EXTENDS Integers

CONSTANTS
  G_RELEASE_UNPAID,
  G_NO_RERESERVE_CREDIT,
  G_FULFILL_NEEDS_RESERVED,
  G_TX_IDEMPOTENT

VARIABLES
  avail,       \* buyer available credit
  res,         \* buyer reserved credit
  ordStatus,   \* "pending" | "expired" | "delivered" | "paid_no_stock"
  creditState, \* "reserved" | "captured" | "released"
  cryptoPaid,  \* TRUE when crypto confirms on-chain
  paySeen,     \* TRUE when crypto is spotted (stops expiry)
  txDone,
  last

vars == <<avail, res, ordStatus, creditState, cryptoPaid, paySeen, txDone, last>>

CreditAmt == 6

Init ==
  /\ avail = 0
  /\ res = CreditAmt
  /\ ordStatus = "pending"
  /\ creditState = "reserved"
  /\ cryptoPaid = FALSE
  /\ paySeen = FALSE
  /\ txDone = {"ord-res"}
  /\ last = <<"Start", "">>

\* Crypto payment is seen in mempool (stops expiry timer)
CryptoSeen ==
  /\ ~paySeen
  /\ paySeen' = TRUE
  /\ UNCHANGED <<avail, res, ordStatus, creditState, cryptoPaid, txDone>>
  /\ last' = <<"CryptoSeen", "">>

\* Crypto payment confirms on-chain
CryptoConfirms ==
  /\ ~cryptoPaid
  /\ cryptoPaid' = TRUE
  /\ paySeen' = TRUE
  /\ UNCHANGED <<avail, res, ordStatus, creditState, txDone>>
  /\ last' = <<"CryptoConfirms", "">>

\* Order expires (races with CryptoSeen / CryptoConfirms)
Expire ==
  /\ ordStatus = "pending"
  /\ (~G_RELEASE_UNPAID \/ ~paySeen)
  /\ (~G_TX_IDEMPOTENT \/ "ord-rel" \notin txDone)
  /\ ordStatus' = "expired"
  /\ creditState' = "released"
  /\ res' = res - CreditAmt
  /\ avail' = avail + CreditAmt
  /\ txDone' = txDone \cup {"ord-rel"}
  /\ UNCHANGED <<cryptoPaid, paySeen>>
  /\ last' = <<"Expire", "">>

\* Late crypto tries to rereserve an expired split order
LateRereserve ==
  /\ ordStatus = "expired"
  /\ cryptoPaid
  /\ ~G_NO_RERESERVE_CREDIT
  /\ ordStatus' = "pending"
  /\ UNCHANGED <<avail, res, creditState, cryptoPaid, paySeen, txDone>>
  /\ last' = <<"LateRereserve", "">>

\* Deliver when crypto confirmed
Deliver ==
  /\ ordStatus = "pending"
  /\ cryptoPaid
  /\ (~G_FULFILL_NEEDS_RESERVED \/ (creditState = "reserved" /\ res >= CreditAmt))
  /\ (~G_TX_IDEMPOTENT \/ "ord-cap" \notin txDone)
  /\ ordStatus' = "delivered"
  /\ creditState' = "captured"
  /\ res' = res - CreditAmt
  /\ txDone' = txDone \cup {"ord-cap"}
  /\ UNCHANGED <<avail, cryptoPaid, paySeen>>
  /\ last' = <<"Deliver", "">>

\* Late crypto on expired split order goes to paid_no_stock (staff refunds crypto)
LateNoStock ==
  /\ ordStatus = "expired"
  /\ cryptoPaid
  /\ G_NO_RERESERVE_CREDIT
  /\ ordStatus' = "paid_no_stock"
  /\ UNCHANGED <<avail, res, creditState, cryptoPaid, paySeen, txDone>>
  /\ last' = <<"LateNoStock", "">>

Next ==
  \/ CryptoSeen
  \/ CryptoConfirms
  \/ Expire
  \/ LateRereserve
  \/ Deliver
  \/ LateNoStock

Spec == Init /\ [][Next]_vars

\* ---- Invariants ----
NeverNegative == avail >= 0 /\ res >= 0

DeliveredNeedsBothParts ==
  ordStatus = "delivered" => (cryptoPaid /\ creditState = "captured")

ReleasedCreditNeverReused ==
  ("ord-rel" \in txDone) => ~("ord-cap" \in txDone)

ReservedSpentOrReleased ==
  ~("ord-cap" \in txDone /\ "ord-rel" \in txDone)

====
