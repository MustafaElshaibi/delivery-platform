# Runbook: support and finance procedures (T-OPS-008)

Step by step for staff, using the screens and routes that exist today. It states what the system allows and records. It is **not** a policy: who gets money back, how much, and how fast people must answer are owner decisions.

Nobody has walked through these steps with real staff yet.

## Contacts and times

| Item | Value |
|---|---|
| Operations lead (name, phone) | TO BE FILLED BY THE OWNER |
| Finance lead (name, phone) | TO BE FILLED BY THE OWNER |
| Technical on call (name, phone) | TO BE FILLED BY THE OWNER |
| Safety or police contact | TO BE FILLED BY THE OWNER |
| Customer support phone and hours | TO BE FILLED BY THE OWNER |
| Response time targets | TO BE FILLED BY THE OWNER |

## Rules for every procedure

- Sign in to the admin console with your own account and second factor. Never share it. Some actions ask you to confirm your sign-in again.
- Write reasons and notes that another person can check. They are kept in the audit log. Never write a password, a code, a card number or a full address in a note.
- "Two people" means two different accounts. The system refuses your own proposal.
- Money is never "fixed" by editing data. Corrections are new, reversing records.
- Never ask a customer for their password, sign-in code or delivery code.
- If a button is missing, you do not have the permission. Ask the role named in the procedure; do not borrow an account.

Roles: **Operations** (`OPS_ADMIN`), **Support** (`SUPPORT`), **Finance** (`FINANCE`). A super admin holds every staff permission.

## 1. Find an order

**Who:** Operations, Support, Finance (`orders.read`).

1. Open **Orders**. Search by the order reference (the `#…` code the customer sees) or the customer's phone number, and filter by status if needed.
2. Open the order. It shows the customer's contact and address, items, payment, delivery, history, any cancellation record and its support tickets.

**Customer sees:** nothing. **Never:** open an order without a reason (every view is audited, D-023), or read out another person's details. Confirm who is calling before you give information.

**Escalate:** the caller cannot be identified, or asks about someone else's order.

## 2. Cancel an order

**Who:** Operations, Support (`orders.cancel`). Before pickup only.

1. Open the order (procedure 1). Use **Cancel this order**.
2. Choose the reason and write what happened and who asked.
3. After the store accepted, choose what happens to the goods: **Back on sale (still usable)** or **Remove from stock (prepared, spoiled or damaged)**. Ask the store first.
4. Confirm. The delivery is cancelled, a courier holding it is released, and the cash to collect is voided. A captured online payment is refunded automatically.

**Customer sees:** the order as cancelled, with a notification; with an online payment, the refund status.

**Never:** cancel after pickup (the system refuses; use procedure 3); choose "Back on sale" for goods the store says are not usable; promise compensation. The record only marks it for review.

**Escalate:** the order shows "Online payment: to be resolved by finance" (Finance, procedure 12), or the courier already has the goods.

## 3. Failed delivery and return

**Who:** Operations, Support (`deliveries.manage`). The store confirms a return in the merchant portal.

The courier reports the failure in the courier app. The courier keeps the delivery, gets no new work, and the cash stays expected until someone resolves it.

1. Open **Deliveries**, then **Failed deliveries** (tab Open). Read the cause, the courier's note and the contact attempts.
2. Contact the courier, the customer and the store to find where the goods are.
3. Choose the **Outcome** and the **Responsible party**, and write the resolution note:

| Outcome | Use it only when | Result |
|---|---|---|
| Returned to the store | The branch has confirmed on its order board that the goods are back | Order fails; cash not collected; stock is not put back automatically |
| Disposed of, or Lost | The goods will not come back | Order fails; cash not collected |
| Delivered later | The courier really handed the goods over. Enter the cash the courier kept | Order completes; pay and cash are recorded |

4. Press **Resolve**.

**Customer sees:** "Delivery problem" while the incident is open; then "Delivery failed", or "Delivered".

**Never:** choose "Delivered later" to close a case; pick a responsible party you have not checked. "Customer" counts towards the customer's cash-order block (two in 30 days, D-021). An online-paid order gets **no automatic refund** when delivery fails (see procedure 6).

**Lifting a cash-order block** (Operations, `customers.cash_block.lift`): **Customers**, open the customer, write what the review found, **Lift the block**.

**Escalate:** a safety incident (safety contact first), lost or damaged goods, a courier who cannot be reached.

## 4. Confirm a handover without the code

**Who:** Operations, Support (`deliveries.manage`).

1. Open **Deliveries**, **Delivery codes**. The list shows the code state (not opened, shown, expired, locked).
2. Verify the customer another way, for example by calling the phone number on the order.
3. Write how you verified them and press **Confirm handover**.
4. The courier then records the cash as usual.

**Customer sees:** the code is no longer needed.

**Never:** confirm on the courier's word alone; tell the courier the code (nobody can read it); treat this as proof that cash was paid.

**Escalate:** the customer says they did not receive the goods, or the courier and customer disagree.

## 5. Cash refund

**Who:** Support or Finance propose (`refunds.propose`); Finance approves (`refunds.approve`) and pays out (`refunds.disburse`).

Cash refunds are **an overpayment the courier kept** (below) or an approved item claim (section 5a). The first is money the customer paid beyond the total and got no change for, after the courier has handed that cash in. A cash refund of goods on a completed order (D-032) and repaying a failed online refund in cash (D-031) are refused.

1. Open the order. Under **Refunds**, **Can still be refunded** shows the kept overpayment that has no refund yet. Choose **Propose a cash refund**, enter the amount and a note, and **Send for approval**. No button means nothing can be proposed. A proposal waiting for approval does not lower the figure: check the list of proposals first.
2. A different person opens **Finance**, **Refunds** (or **Open in Refunds** on the order) and presses **Approve** or **Reject**. The proposer may **Cancel proposal** while it is undecided.
3. Before paying, check under **Cash refunds** that the refund says "Approved, not yet paid" and shows no recorded payment.
4. Hand over the money or make the bank transfer and keep the proof. Press **Record the payment**, choose how it was paid (the screen shows the amount; cash by hand is rounded up to the market's cash unit), attach the proof and **Record payment**.
5. A different person presses **Open proof**, then **Confirm payment** or **Reject payment**. Only then does it read "Refunded".

A rejected payment leaves the refund failed and still owed: **Propose again** on that row, and repeat from step 2.

**Customer sees:** nothing in the app, and no notification. Tell them yourself.

**Never:** hand over money before the approval; pay twice (step 3); confirm what you recorded.

**Escalate:** the amount is disputed, or money was handed over and then rejected.

## 5a. Wrong or missing item (T-PAYMENT-009)

**Who:** Support or Finance propose (`refunds.propose`); a different Finance person approves (`refunds.approve`); Operations review a courier (`deliveries.manage`).

The customer reports it in the app on the delivered cash order, with a photo (24 hours for food, 3 days otherwise, unless the market changed it). Offered only where the policy **Claims for wrong or missing items** is switched on. These are development rules; **refunds from claims are refused in production** until an accountant confirms them.

1. Open **Finance**, **Item claims**. Open the photo and read both answers. Until both answered or their time ended, no result can be proposed.
2. The store may offer to send the item. If the customer accepts, record **what happened** once it arrives or fails; a delivered replacement ends the claim with no refund. The platform records no courier pay or entry for the second trip: tell Finance.
3. Choose **Propose a result**: store at fault, platform or its courier at fault, not proved, or cause unknown. Goodwill (cause unknown) needs a limit set for the market and is never given where the store's own courier delivered. The system computes the amounts.
4. A different person **Approves** or **Rejects**. Approval books the refund; pay it under **Refunds** as in section 5.
5. Where the platform or its courier was at fault, a courier review may be proposed and confirmed by two people. It records a finding only; nothing is charged to the courier.

**Customer sees:** the claim's status and the amount in the app, and a notification.

**Never:** promise an amount before the approval; charge a courier or ask a store for cash.

**Escalate:** the customer disputes a "not proved" result, or the same customer reports often.

## 6. Online refund

Card payments cannot be enabled outside the test environment, so this applies to testing only today.

**Who:** Support or Finance propose (`refunds.propose`); Finance approves (`refunds.approve`).

Refunds for a cancellation, a rejection, an expiry, an order revision or a late payment are **automatic**. A manual refund is for a completed order, or a closed order with a captured payment (for example a failed delivery).

1. Open the order and read its **Refunds** card: every refund with its state (automatic ones too), earlier proposals, open payment cases and **Can still be refunded**.
2. Choose **Propose an online refund**: amount, reason and note, then **Send for approval**. An amount above **Can still be refunded** is refused. No button means nothing can be proposed.
3. A different person opens **Finance**, **Refunds** and presses **Approve** or **Reject** (a reason is required to reject). For a completed order the system asks who bears the refund (D-032 is not decided): Finance types every part, 0 where nothing applies.
4. The provider confirms it later. Read the order's **Refunds** card again: do not tell the customer it is paid until the refund says "Refunded" ("Being confirmed" is not paid). A refund that fails opens a case under **Payment cases**; it stays owed and is retried there with **Propose again**.

**Customer sees:** for a cancelled or rejected order, "refund in progress", then refunded or failed. No change for a completed order.

**Never:** refund in the provider's dashboard by hand; mark a refund as done without the provider's confirmation; refund before completion (cancel instead).

**Escalate:** a refund stays unknown or fails (procedure 12).

## 7. Compensation

**Who:** Finance proposes and approves (`compensation.manage`, two people). Operations and Support can read.

For a courier or a merchant, after a **resolved** failed delivery with a determined responsible party. There is no customer compensation and no automatic amount; no rates are approved.

1. Open **Compensation**, choose the incident, the beneficiary, the amount and the reason, and **Send for review**.
2. A different person presses **Approve** or **Reject**. The decision is final.
3. An approved amount is posted to what the platform owes the beneficiary. It is paid with their next statement and payout. (The page still says "Approved, not paid".)

**Customer sees:** nothing.

**Never:** compensate the responsible party (refused); use compensation to correct a cash or posting error; enter an amount nobody can justify.

**Escalate:** no approved rule covers the case: Operations and Finance leads decide whether to propose anything.

## 8. Courier cash and shortages

**Who:** Finance records and reviews (`courier_cash.record`, two people for a review). Operations and Support can read.

1. Open **Courier cash** and enter the courier ID (**Cash reconciliation** lists a market's couriers).
2. Tick the orders the courier hands in now (**Select all** for everything), count the cash and press **Record hand-in**. The total is the sum of the ticked orders. If they brought less than the newest ticked order, enter what they brought: that order stays partly open. Print the receipt and have both sign it.
   To settle everything, enter the amount counted under **Close cash**. If it is less than the cash in hand, give a reason: the rest is recorded as a shortage for review, not as courier debt.
   The courier confirms the amount in the app. **Disputed** and long-unanswered hand-ins are on **Cash reconciliation**; a person who did not record the hand-in talks to both and marks it reviewed with a note. That changes no money: a real error is corrected by a ledger adjustment.
3. Under **Differences to review** (here or on **Cash reconciliation**), choose **Courier responsible (owes it)** or **Write off**, give the reason and **Propose**.
4. A different person presses **Approve** or **Reject**.

**Customer sees:** nothing. A customer who paid too little is **not** charged again automatically.

**Never:** enter an amount you did not count; write off your own courier or cash; deduct from a courier's pay outside the approved adjustment (D-038). "Customer paid more" is settled by a cash refund (procedure 5).

**Escalate:** repeated shortages, suspected theft, or a disputed collection. An open shortage still counts towards the courier's cash limit.

**Office cash** (**Finance**, **Office cash**; two people for every record, and only the flows the market
enabled). A deposit is recorded when the cash leaves and confirmed by another person with the bank's
slip; if the bank counts short, confirm what it counted and review the shortage. Count the office
cash with **New record**, **Office count**. A courier who brings missing cash before the review:
**Record cash brought**. One who repays a reviewed debt: **Courier debt repaid in cash**. Never
keep a surplus as income, never record a confirmed tip, and never delete a mistake: **Reverse** it.

## 9. Support tickets

**Who:** Operations, Support (`support.manage`); Finance reads (`support.read`).

Customers, couriers and merchant members open tickets themselves (the customer app: account area or an order; the courier app: the work screen or the current delivery; the merchant portal: **Support**). Your public reply reaches them there, with a notification (the merchant portal shows it on the Support pages only). Internal notes are never shown to them. Tickets you open for someone who has not installed or signed in still need a phone call or another channel.

1. **Support** lists tickets. Start one from an order (**New ticket / note**) so that it is linked to it.
2. Choose whether you write an **Internal note** (staff only) or a **Reply** (stored for the requester, with a notification; they cannot read it in an app today).
3. Assign it, set the priority and status, and write a resolution note when you resolve it. A resolved ticket closes by itself after the reopening window; a closed ticket cannot change.

**Never:** treat a ticket as having done anything. A ticket never changes an order, payment or delivery: use the other procedures.

**Escalate:** complaints about safety, staff conduct, privacy or money you cannot explain.

## 10. Lost or locked delivery code

**Who:** Operations, Support (`deliveries.manage`).

1. Ask the customer to open the order in the app: it can show a new code (by default 3 codes per courier, 30 minutes each, 5 wrong tries; the values are configurable).
2. If the code is locked, the limit is used up or the customer cannot open the app, use procedure 4.

**Never:** read, guess or ask for a code; ask the courier to skip it (they cannot).

## 11. Courier to be suspended while holding a delivery

**Who:** Operations (`couriers.manage`, `users.suspend`, `deliveries.manage`).

The **Couriers** page refuses to suspend a courier with an active delivery. **Suspending the user account is not refused**: it signs the courier out at once and leaves the delivery with them. Deal with the delivery first.

1. Open the courier in **Courier directory** and find the active delivery.
2. **Before pickup:** ask the courier to give the delivery back in the courier app (it then looks for another courier). Staff have no release button. If the courier cannot or will not, cancel the order (procedure 2).
3. **After pickup:** arrange the physical handover of the goods to another courier, then on the order page use **Change courier after pickup** and record how you verified it. Missing location updates alone never justify a transfer. If the goods cannot be recovered, ask the courier to report the failure, then use procedure 3.
4. Count the courier's cash (procedure 8).
5. Suspend on the **Couriers** page, with the reason.

**Customer sees:** a new courier after a change; they must ask for a new delivery code.

**Escalate:** the courier has goods or cash and cannot be reached, or there is any safety concern. If the account must be blocked at once for safety or fraud, tell the Operations lead first.

## 12. A payment in doubt

**Who:** Finance (`payments.read`, `payments.reconcile`). Operations and Support can read. Two people to declare "not found".

For an online payment or refund with no confirmed outcome, follow [`payment-reconciliation.md`](payment-reconciliation.md). The system checks with the provider by itself and escalates what it cannot settle.

1. Open **Finance**, **Payment cases**, filter **Needs a person**, and open the case. Read **What was seen**.
2. **Ask the provider now.** Only what the provider answers is applied.
3. Only when the provider holds nothing (check its dashboard too): **Propose “not found at the provider”** and write what you checked. The system refuses a case that is too recent or not checked often enough. A **different** person opens the case and presses **Approve “not found”** (it cannot be undone) or **Reject proposal**.
4. A failed refund stays owed: **Propose again** on its case (procedure 6).

For a **cash** dispute (the customer says they paid, the courier recorded less or marked it disputed), use procedure 8.

**Customer sees:** for an online order not yet paid, "completing payment" until the outcome is known.

**Never:** mark a payment as succeeded or failed yourself; ask the customer to pay again while an outcome is unknown; accept a screenshot as proof of payment.

**Escalate:** a case marked `ESCALATED`, an amount mismatch or a dispute: Finance lead, then the technical contact.

## 13. A payout in doubt

**Who:** Finance (`settlements.read`; `payouts.execute`, `payouts.reconcile`). Two people.

1. Open **Finance**, **Payouts**, and the payout. **Cases** lists what waits for a person.
2. **Manual payout** (bank or cash) with no clear result: **Report outcome unknown**. Then a person **other than the sender** uses **Confirm it arrived** with the bank statement line or receipt, or **Report failed** with the bank's rejection. A failure from "unknown" is only accepted after a waiting period (48 hours by default).
3. **Provider payout** (test provider only today): **Check again now**; if the provider has nothing, **Propose "not found"**, and a different person approves it.
4. **Bank returned the money:** **Propose bank return** with evidence; a different person approves. The amount is due again in the next statement. The account must be verified again before the next payout (D-052): on **Destinations**, check it with the party, then **Verify** it again (not the person who proposed it), or retire it and record the new one. A market that turned `settlement.destination_after_return` off keeps the account verified; check it before the next payout.

**Payee sees:** the statement as "Payout outcome unknown", then paid or failed.

**Never:** prepare a second payment while one is unknown (the system refuses); send money outside the system "to be safe"; assume failure because nothing arrived yet.

**Escalate:** an amount mismatch or contradictory evidence (nothing is posted and there is no screen to resolve it, D-050): Finance lead and the accountant.

## 14. Outgoing money is held

**Who:** Finance; Operations may only stop. Page: **Finance**, **Outgoing money** (`/finance/outgoing-money`).

- **To stop refunds and payouts** (a doubt, an incident, a restore): write why and press **Stop now**. One person is enough. Calls already on the way still finish.
- **To release:** compare the provider's reports with the refunds and payouts in the console. One Finance user proposes, writing what was compared, the dates and the result. A different Finance user approves. Waiting refunds and payouts are then sent by the worker.
- **Held with no one having stopped it:** the database may have been restored or moved. Follow [the restore runbook](backup-and-restore.md), step 6a.

**Customer sees:** a refund still in progress. Card payments keep working.

**Never:** release without comparing; send the refund or payout outside the system while it waits.

**Escalate:** any difference with the provider, or a hold nobody can explain: Finance lead and the technical contact.

## 14. A lost second factor

**Who:** super administrator only (`users.mfa_reset`). Never for your own account: ask another super administrator.

Use it when a person has lost their authenticator **and** their recovery codes. Someone who still has a recovery code signs in with it and gets new codes.

1. **Check who is asking**, with one of these. A phone call, a message or an email asking for a reset proves nothing.
   - **Seen in person** (staff).
   - **Confirmed by their known manager**, contacted by you on a number you already hold (staff).
   - **Checked against the documents held at onboarding** (merchants and couriers).
2. Open **Users**, find the account, and check the name and roles.
3. Under **Lost second factor**, choose the check you made, write the reason, and press **Reset second factor**. Confirm your own identity if asked.
4. Tell the person to sign in with their password. Staff and merchant owners must set up a new authenticator before they can do anything else.

The system removes the factor and recovery codes, signs the account out everywhere, writes the audit record and notifies the person.

**Never:** write identity document numbers, codes or passwords in the reason; reset on the strength of a request alone; reset if the person could still use a recovery code.

**Escalate:** the person did not ask for it, or says their password may be known to someone else: suspend the account and tell the Operations lead. A password reset does not remove the second factor.

## 15. Signing everyone out

For an incident only: a signing key, a database copy or many accounts may be in other hands. One account is ended from the console instead (Users → end sessions).

1. Agree who decided it and why. The reason is written to the audit log.
2. On the API host, with the API's environment: `pnpm --filter @dp/api sessions:revoke-all -- --reason "<why>" --yes` (in the container: `node dist/cli/revoke-all-sessions.js --reason "<why>" --yes`).
3. Every staff member, merchant, courier and customer must sign in again. Couriers on a delivery sign in and continue; warn them first where you can.
4. If the signing key leaked, rotate it as well ([key rotation](key-rotation.md)). Ending sessions does not change the key.

