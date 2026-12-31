---- MODULE Conversion ----
EXTENDS Integers

CONSTANTS
  G_ATOMIC_TX,
  G_CHECK_EARNINGS,
  G_IDEMPOTENT_CONV,
  G_REJECT_CRYPTO_ONLY

VARIABLES
  earnings,      \* supplier available earnings (cents)
  creditBal,     \* buyer credit wallet balance (cents)
  cryptoPayout,  \* 0 | requested crypto payout cents
  cryptoPaid,    \* total crypto paid out
  convDone,      \* whether conversion txKey committed
  last

vars == <<earnings, creditBal, cryptoPayout, cryptoPaid, convDone, last>>

InitEarnings == 50
ConvCredit == 20
ConvCrypto == 30

Init ==
  /\ earnings = InitEarnings
  /\ creditBal = 0
  /\ cryptoPayout = 0
  /\ cryptoPaid = 0
  /\ convDone = FALSE
  /\ last = <<"Start", "">>

\* Supplier requests split conversion ($20 credit + $30 crypto)
SplitConvert ==
  /\ (~G_IDEMPOTENT_CONV \/ ~convDone)
  /\ (~G_CHECK_EARNINGS \/ earnings >= ConvCredit + ConvCrypto)
  /\ G_ATOMIC_TX
  /\ earnings' = earnings - (ConvCredit + ConvCrypto)
  /\ creditBal' = creditBal + ConvCredit
  /\ cryptoPayout' = cryptoPayout + ConvCrypto
  /\ convDone' = TRUE
  /\ UNCHANGED <<cryptoPaid>>
  /\ last' = <<"SplitConvert", "">>

\* Concurrent full crypto payout ($50) races with SplitConvert
FullCryptoPayout ==
  /\ (~G_CHECK_EARNINGS \/ earnings >= InitEarnings)
  /\ earnings' = earnings - InitEarnings
  /\ cryptoPayout' = cryptoPayout + InitEarnings
  /\ UNCHANGED <<creditBal, cryptoPaid, convDone>>
  /\ last' = <<"FullCryptoPayout", "">>

\* Crypto payout is paid on-chain
PayCrypto ==
  /\ cryptoPayout > 0
  /\ cryptoPaid' = cryptoPaid + cryptoPayout
  /\ cryptoPayout' = 0
  /\ UNCHANGED <<earnings, creditBal, convDone>>
  /\ last' = <<"PayCrypto", "">>

\* Crypto payout is rejected -> returns ONLY cryptoPayout to earnings, never touches creditBal
RejectCrypto ==
  /\ cryptoPayout > 0
  /\ G_REJECT_CRYPTO_ONLY
  /\ earnings' = earnings + cryptoPayout
  /\ cryptoPayout' = 0
  /\ UNCHANGED <<creditBal, cryptoPaid, convDone>>
  /\ last' = <<"RejectCrypto", "">>

Next ==
  \/ SplitConvert
  \/ FullCryptoPayout
  \/ PayCrypto
  \/ RejectCrypto

Spec == Init /\ [][Next]_vars

\* ---- Invariants ----
EarningsNeverNegative == earnings >= 0 /\ creditBal >= 0

NoDoubleCashout ==
  earnings + creditBal + cryptoPayout + cryptoPaid = InitEarnings

CreditNeverBecomesEarnings ==
  convDone => creditBal = ConvCredit

====
