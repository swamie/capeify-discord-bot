---------------------------- MODULE Restart ----------------------------
(***************************************************************************)
(* One order while the bot can stop at any moment and start again.          *)
(*                                                                         *)
(* The database (SQLite, every helper in a tx) keeps what was committed.   *)
(* Everything in memory is lost when the process stops: a handler waiting  *)
(* at an await never finishes, and holdRetry, lastLook, `polling` and      *)
(* `opening` start empty. So a crash can land at every await in            *)
(* openOrder() and deliver(), and those awaits are the steps here:         *)
(*   openOrder: reserve -> screenOrder -> openTicket -> provider.create ->  *)
(*              orders.update(payment, channel) -> channel.send(order card) *)
(*   deliver:   topUp -> screenOrder -> orders.fulfill -> editOrderCard ->  *)
(*              sendPrivately (DM) -> ch.send(delivered card, Reveal)       *)
(* Discord calls can also just fail (DMs closed, a send error).            *)
(* Two deliveries of one order at once are orders/Orders.tla's job; here   *)
(* one delivery runs at a time.                                            *)
(*                                                                         *)
(* Liveness: the rules marked "eventually" assume the bot gets to run its  *)
(* loops once it is up, and that staff eventually act on an order a buyer  *)
(* says is stuck (Force, /order deliver). Up to MaxCrash restarts and      *)
(* MaxFails failed Discord sends happen; past that the bot stays up and    *)
(* Discord answers.                                                        *)
(*                                                                         *)
(* The G_* constants are guards in the real code. verify/restart/run.js    *)
(* reads src/ and sets each one TRUE only if its guard is in the code.     *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS MaxCrash, MaxFails,
  G_SAVE_BEFORE_CARD, \* shop.js openOrderNow: payment_id (what pollPayments watches) is saved before the order card shows the address
  G_SOLD_BEFORE_DM,   \* shop.js deliver: orders.fulfill() marks the codes sold before they are DMed
  G_WATCH_PENDING,    \* db.js orders.watchable: pending orders with a payment id are watched, however old
  G_CLEAR_HALF,       \* index.js -> shop.js clearHalfOpened: at start, orders that never got a ticket are cancelled
  G_RESEND            \* commands.js /order deliver on a delivered order sends its codes to the buyer again

VARIABLES
  up, crashes, fails,
  st,          \* order status: none | pending | expired | cancelled | paid_no_stock | delivered
  chan, payid, \* channel_id saved; payment_id saved (the order is watchable)
  card,        \* the order card with the address is in the ticket: the buyer can pay
  seen, hold,  \* pay_seen_at; last_status = check_hold
  chain,       \* unpaid | paid
  opc, dpc, rpc,  \* openOrder / deliver / staff re-send: where each is (idle, or waiting at an await)
  dm, reveal,  \* the buyer has the codes in a DM; a Reveal button for them is in the ticket
  sets,        \* how many times a set of codes was sold to the order (orders.fulfill)
  last

vars == <<up, crashes, fails, st, chan, payid, card, seen, hold, chain, opc, dpc, rpc, dm, reveal, sets, last>>

Init ==
  /\ up = TRUE /\ crashes = 0 /\ fails = 0
  /\ st = "none" /\ chan = FALSE /\ payid = FALSE /\ card = FALSE /\ seen = FALSE /\ hold = FALSE
  /\ chain = "unpaid" /\ opc = "idle" /\ dpc = "idle" /\ rpc = "idle"
  /\ dm = FALSE /\ reveal = FALSE /\ sets = 0
  /\ last = "Start"

Ended == {"expired", "cancelled"}
\* A Discord send that may fail (up to MaxFails in all).
Sends(ok) == \/ (ok' = TRUE /\ UNCHANGED fails)
             \/ (fails < MaxFails /\ fails' = fails + 1 /\ UNCHANGED ok)

------------------------------------------------------------------------
(* The process *)

Crash ==
  /\ up /\ crashes < MaxCrash
  /\ up' = FALSE /\ crashes' = crashes + 1
  /\ opc' = "idle" /\ dpc' = "idle" /\ rpc' = "idle"
  /\ UNCHANGED <<fails, st, chan, payid, card, seen, hold, chain, dm, reveal, sets>>

\* systemd starts it again; ClientReady runs clearHalfOpened (an order with no ticket, past its 3 minute grace)
Restart ==
  /\ ~up /\ up' = TRUE
  /\ IF G_CLEAR_HALF /\ st = "pending" /\ ~chan /\ ~seen /\ ~hold THEN st' = "cancelled" ELSE UNCHANGED st
  /\ UNCHANGED <<crashes, fails, chan, payid, card, seen, hold, chain, opc, dpc, rpc, dm, reveal, sets>>

------------------------------------------------------------------------
(* openOrder *)

BuyerOpens ==
  /\ up /\ st = "none" /\ st' = "pending" /\ opc' = "screen"
  /\ UNCHANGED <<up, crashes, fails, chan, payid, card, seen, hold, chain, dpc, rpc, dm, reveal, sets>>

\* screenOrder answers: go on, or release(..., 'cancelled') if the codes failed
OpenScreened ==
  /\ up /\ opc = "screen"
  /\ \/ opc' = "ticket" /\ UNCHANGED st
     \/ opc' = "idle" /\ st' = IF st = "pending" THEN "cancelled" ELSE st
  /\ UNCHANGED <<up, crashes, fails, chan, payid, card, seen, hold, chain, dpc, rpc, dm, reveal, sets>>

\* guild.openTicket made the channel (not saved yet), then await provider.create
OpenTicketMade ==
  /\ up /\ opc = "ticket" /\ opc' = "pay"
  /\ UNCHANGED <<up, crashes, fails, st, chan, payid, card, seen, hold, chain, dpc, rpc, dm, reveal, sets>>

\* provider.create answered: orders.update(payment_id, address, channel_id), then await channel.send(order card)
\* (without G_SAVE_BEFORE_CARD: the card goes out first, the update after)
OpenPaymentMade ==
  /\ up /\ opc = "pay"
  /\ IF G_SAVE_BEFORE_CARD
     THEN chan' = TRUE /\ payid' = TRUE /\ opc' = "card" /\ UNCHANGED card
     ELSE card' = TRUE /\ opc' = "save" /\ UNCHANGED <<chan, payid>>
  /\ UNCHANGED <<up, crashes, fails, st, seen, hold, chain, dpc, rpc, dm, reveal, sets>>

OpenCardSent ==
  /\ up /\ opc \in {"card", "save"} /\ opc' = "idle"
  /\ IF opc = "card" THEN card' = TRUE /\ UNCHANGED <<chan, payid>> ELSE chan' = TRUE /\ payid' = TRUE /\ UNCHANGED card
  /\ UNCHANGED <<up, crashes, fails, st, seen, hold, chain, dpc, rpc, dm, reveal, sets>>

------------------------------------------------------------------------
(* The buyer, the timer, staff *)

BuyerPays ==
  /\ card /\ chain = "unpaid" /\ chain' = "paid"
  /\ UNCHANGED <<up, crashes, fails, st, chan, payid, card, seen, hold, opc, dpc, rpc, dm, reveal, sets>>

\* expireOrders (any pending order past its 30 minutes, ticket or not), or liveOpenOrder cancelling one with no ticket
Expire ==
  /\ up /\ st = "pending" /\ ~seen /\ ~hold /\ opc = "idle"
  /\ st' \in Ended
  /\ UNCHANGED <<up, crashes, fails, chan, payid, card, seen, hold, chain, opc, dpc, rpc, dm, reveal, sets>>

\* Force on a held order: await deferUpdate, then deliver(force) = topUp + fulfill in one go
StaffForce ==
  /\ up /\ hold /\ st = "pending" /\ dpc = "idle"
  /\ st' = "delivered" /\ sets' = sets + 1 /\ dpc' = "card"
  /\ UNCHANGED <<up, crashes, fails, chan, payid, card, seen, hold, chain, opc, rpc, dm, reveal>>

\* /order deliver on a delivered order: with G_RESEND, shop.sendCodesToBuyer (DM, then the Reveal note); else "Already delivered."
StaffResends ==
  /\ up /\ st = "delivered" /\ rpc = "idle" /\ G_RESEND /\ rpc' = "dm"
  /\ UNCHANGED <<up, crashes, fails, st, chan, payid, card, seen, hold, chain, opc, dpc, dm, reveal, sets>>

ResendDM ==
  /\ up /\ rpc = "dm" /\ rpc' = "note" /\ Sends(dm)
  /\ UNCHANGED <<up, crashes, st, chan, payid, card, seen, hold, chain, opc, dpc, reveal, sets>>

ResendNote ==
  /\ up /\ rpc = "note" /\ rpc' = "idle" /\ Sends(reveal)
  /\ UNCHANGED <<up, crashes, st, chan, payid, card, seen, hold, chain, opc, dpc, dm, sets>>

------------------------------------------------------------------------
(* pollPayments -> deliver *)

\* the poll sees the payment: refill an ended order (rereserve) or mark it paid_no_stock; then deliver(): topUp, await the code check
Poll ==
  /\ up /\ dpc = "idle" /\ chain = "paid" /\ payid
  /\ \/ st = "pending" /\ G_WATCH_PENDING
     \/ st = "expired" \/ (st = "cancelled" /\ ~seen)
  /\ IF st # "pending"
     THEN \/ st' = "pending" /\ seen' = TRUE /\ dpc' = "screen"
          \/ st' = "paid_no_stock" /\ seen' = TRUE /\ UNCHANGED dpc
     ELSE seen' = TRUE /\ dpc' = "screen" /\ UNCHANGED st
  /\ UNCHANGED <<up, crashes, fails, chan, payid, card, hold, chain, opc, rpc, dm, reveal, sets>>

\* the code check answers: orders.fulfill (sold, delivered), or holdForStaff
\* (without G_SOLD_BEFORE_DM the DM would go out before fulfill: modeled as DM first, then a step that sells)
DeliverScreened ==
  /\ up /\ dpc = "screen"
  /\ \/ /\ IF ~G_SOLD_BEFORE_DM THEN dpc' = "dm" /\ UNCHANGED <<st, sets>>
           ELSE st' = "delivered" /\ sets' = sets + 1 /\ dpc' = "card"
        /\ UNCHANGED hold
     \/ hold' = TRUE /\ dpc' = "idle" /\ UNCHANGED <<st, sets>>
  /\ UNCHANGED <<up, crashes, fails, chan, payid, card, seen, chain, opc, rpc, dm, reveal>>

\* editOrderCard answered: await sendPrivately (users.fetch + user.send)
DeliverCardEdited ==
  /\ up /\ dpc = "card" /\ dpc' = "dm"
  /\ UNCHANGED <<up, crashes, fails, st, chan, payid, card, seen, hold, chain, opc, rpc, dm, reveal, sets>>

DeliverDM ==
  /\ up /\ dpc = "dm" /\ Sends(dm)
  /\ IF ~G_SOLD_BEFORE_DM /\ st # "delivered"
     THEN dpc' = "sell" /\ UNCHANGED <<st, sets>>
     ELSE dpc' = "note" /\ UNCHANGED <<st, sets>>
  /\ UNCHANGED <<up, crashes, chan, payid, card, seen, hold, chain, opc, rpc, reveal>>

DeliverSells ==
  /\ up /\ dpc = "sell" /\ st' = "delivered" /\ sets' = sets + 1 /\ dpc' = "note"
  /\ UNCHANGED <<up, crashes, fails, chan, payid, card, seen, hold, chain, opc, rpc, dm, reveal>>

\* ch.send(delivered card with the Reveal button)
DeliverNote ==
  /\ up /\ dpc = "note" /\ dpc' = "idle" /\ Sends(reveal)
  /\ UNCHANGED <<up, crashes, st, chan, payid, card, seen, hold, chain, opc, rpc, dm, sets>>

------------------------------------------------------------------------

Step(name) == last' = name

Next ==
  \/ (Crash /\ Step("Crash")) \/ (Restart /\ Step("Restart"))
  \/ (BuyerOpens /\ Step("BuyerOpens")) \/ (OpenScreened /\ Step("OpenScreened"))
  \/ (OpenTicketMade /\ Step("OpenTicketMade")) \/ (OpenPaymentMade /\ Step("OpenPaymentMade")) \/ (OpenCardSent /\ Step("OpenCardSent"))
  \/ (BuyerPays /\ Step("BuyerPays")) \/ (Expire /\ Step("Expire"))
  \/ (StaffForce /\ Step("StaffForce")) \/ (StaffResends /\ Step("StaffResends"))
  \/ (ResendDM /\ Step("ResendDM")) \/ (ResendNote /\ Step("ResendNote"))
  \/ (Poll /\ Step("Poll")) \/ (DeliverScreened /\ Step("DeliverScreened")) \/ (DeliverCardEdited /\ Step("DeliverCardEdited"))
  \/ (DeliverDM /\ Step("DeliverDM")) \/ (DeliverSells /\ Step("DeliverSells")) \/ (DeliverNote /\ Step("DeliverNote"))

\* The bot runs its steps once it is up; staff eventually press Force on a held order and run /order deliver.
\* (No fairness for Crash, BuyerOpens or BuyerPays: those may never happen.)
Fairness ==
  /\ WF_vars(Restart /\ Step("Restart"))
  /\ WF_vars(OpenScreened /\ Step("OpenScreened")) /\ WF_vars(OpenTicketMade /\ Step("OpenTicketMade"))
  /\ WF_vars(OpenPaymentMade /\ Step("OpenPaymentMade")) /\ WF_vars(OpenCardSent /\ Step("OpenCardSent"))
  /\ WF_vars(Poll /\ Step("Poll")) /\ WF_vars(DeliverScreened /\ Step("DeliverScreened"))
  /\ WF_vars(DeliverCardEdited /\ Step("DeliverCardEdited")) /\ WF_vars(DeliverDM /\ Step("DeliverDM"))
  /\ WF_vars(DeliverSells /\ Step("DeliverSells")) /\ WF_vars(DeliverNote /\ Step("DeliverNote"))
  /\ WF_vars(Expire /\ Step("Expire"))   \* expireOrders runs every minute
  /\ SF_vars(StaffForce /\ Step("StaffForce"))   \* the poll's retries can keep taking the order, so staff need a strong promise
  /\ WF_vars(StaffResends /\ Step("StaffResends")) /\ WF_vars(ResendDM /\ Step("ResendDM")) /\ WF_vars(ResendNote /\ Step("ResendNote"))

Spec == Init /\ [][Next]_vars /\ Fairness

------------------------------------------------------------------------
(* The rules *)

\* No code is sent twice: the order's codes are sold once, so a restart never sends a second set.
CodesOnce == sets <= 1
\* Codes never reach the buyer before they are marked sold (a crash in between would let them be sold again).
SoldBeforeSent == (dm \/ reveal) => st = "delivered"
\* Eventually: a paid order's buyer gets their codes (a DM or a Reveal button), or staff are told there is no stock.
PaidGetsCodes == (chain = "paid") ~> (dm \/ reveal \/ st = "paid_no_stock")
\* Eventually: an order stuck half set up (no ticket saved) is cancelled or finished, so its code goes back.
HalfOpenEnds == (st = "pending" /\ ~chan) ~> (st # "pending" \/ chan)
=============================================================================
