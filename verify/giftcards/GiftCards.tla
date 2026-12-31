---- MODULE GiftCards ----
EXTENDS Integers

CONSTANTS
  G_ATOMIC_CLAIM,
  G_CANCEL_ONLY_RECEIVED,
  G_CREDIT_ONLY_CLAIMER,
  G_IDEMPOTENT_MINT,
  G_WIPE_CODE

VARIABLES
  status,      \* "received" | "claimed" | "credited" | "rejected" | "cancelled"
  claimedBy,   \* "none" | "O1" | "O2"
  codeEnc,     \* TRUE while encrypted code exists, FALSE once wiped
  creditCount, \* number of times credit was minted for this card
  txDone,
  botUp,
  last

vars == <<status, claimedBy, codeEnc, creditCount, txDone, botUp, last>>

Owners == {"O1", "O2"}

Init ==
  /\ status = "received"
  /\ claimedBy = "none"
  /\ codeEnc = TRUE
  /\ creditCount = 0
  /\ txDone = {}
  /\ botUp = TRUE
  /\ last = <<"Start", "">>

\* Owner presses Start (claims card)
OwnerClaim(o) ==
  /\ botUp
  /\ (~G_ATOMIC_CLAIM \/ status = "received")
  /\ status' = "claimed"
  /\ claimedBy' = o
  /\ UNCHANGED <<codeEnc, creditCount, txDone, botUp>>
  /\ last' = <<"OwnerClaim", o>>

\* Claiming owner gives card back to queue
OwnerGiveBack(o) ==
  /\ botUp
  /\ status = "claimed"
  /\ claimedBy = o
  /\ status' = "received"
  /\ claimedBy' = "none"
  /\ UNCHANGED <<codeEnc, creditCount, txDone, botUp>>
  /\ last' = <<"OwnerGiveBack", o>>

\* Owner confirms Redeemed (mints credit once and wipes encrypted code)
OwnerCredit(o) ==
  /\ botUp
  /\ (~G_CREDIT_ONLY_CLAIMER \/ (status = "claimed" /\ claimedBy = o))
  /\ (~G_IDEMPOTENT_MINT \/ "gc-credit" \notin txDone)
  /\ status' = "credited"
  /\ codeEnc' = IF G_WIPE_CODE THEN FALSE ELSE codeEnc
  /\ creditCount' = creditCount + 1
  /\ txDone' = txDone \cup {"gc-credit"}
  /\ UNCHANGED <<claimedBy, botUp>>
  /\ last' = <<"OwnerCredit", o>>

\* Owner marks Already Used or Invalid (wipes encrypted code)
OwnerReject(o) ==
  /\ botUp
  /\ status = "claimed"
  /\ claimedBy = o
  /\ status' = "rejected"
  /\ codeEnc' = IF G_WIPE_CODE THEN FALSE ELSE codeEnc
  /\ UNCHANGED <<claimedBy, creditCount, txDone, botUp>>
  /\ last' = <<"OwnerReject", o>>

\* Buyer cancels on web page (only allowed while 'received')
BuyerCancel ==
  /\ botUp
  /\ (~G_CANCEL_ONLY_RECEIVED \/ status = "received")
  /\ status' = "cancelled"
  /\ codeEnc' = IF G_WIPE_CODE THEN FALSE ELSE codeEnc
  /\ UNCHANGED <<claimedBy, creditCount, txDone, botUp>>
  /\ last' = <<"BuyerCancel", "buyer">>

\* Bot crashes and restarts at any point (SQLite state persists)
Crash ==
  /\ botUp
  /\ botUp' = FALSE
  /\ UNCHANGED <<status, claimedBy, codeEnc, creditCount, txDone>>
  /\ last' = <<"Crash", "">>

Restart ==
  /\ ~botUp
  /\ botUp' = TRUE
  /\ UNCHANGED <<status, claimedBy, codeEnc, creditCount, txDone>>
  /\ last' = <<"Restart", "">>

Next ==
  \/ \E o \in Owners : OwnerClaim(o)
  \/ \E o \in Owners : OwnerGiveBack(o)
  \/ \E o \in Owners : OwnerCredit(o)
  \/ \E o \in Owners : OwnerReject(o)
  \/ BuyerCancel
  \/ Crash
  \/ Restart

Spec == Init /\ [][Next]_vars

\* ---- Invariants ----
CreditedAtMostOnce == creditCount <= 1

CancelAndCreditExclusive ==
  ~(status = "cancelled" /\ creditCount > 0)

SingleClaimer ==
  status = "claimed" => claimedBy \in Owners

CodeWipedWhenResolved ==
  status \in {"credited", "rejected", "cancelled"} => ~codeEnc

====
