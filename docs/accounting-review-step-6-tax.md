# Accounting review, step 6: tax and documents

> **Draft written by an AI assistant. It is not an accountant's approval, and it is not tax or legal advice.** A licensed accountant must confirm every point before real money is used. Nothing here changes the system: no account, posting rule, setting or screen was added or changed. All posting rules remain development rules.

Prepared 2026-12-25 for the first market, Aden, Yemen.

**Steps 1 to 5 are not in this file.** Their full text was produced in a separate chat and is not in the project's records. This step is based on what the records hold: the choices the owner made from steps 1 to 5 ([D-074a to D-074n](open-decisions.md)), the session notes, the design documents and the posting rules as they exist in the software. Where steps 1 to 5 said something that was not recorded, it is not reflected here. The older [review package](accounting-review-package.md) is partly out of date.

## How to read this file

- The platform is a delivery marketplace. A customer orders from a **store** (restaurant, grocery, other). A **courier** delivers: the platform's own courier, or the store's own courier.
- The customer pays cash on delivery. Online card payment is built for testing only and is switched off for real markets.
- A **rule** is a fixed journal entry the software makes automatically, named like `cash.delivery_collected.platform_courier`. An **account** is named like `merchant_payable`. The software has 23 accounts and 36 rules.
- Amounts are whole numbers of the smallest unit: 100 units = 1 rial. Cash is rounded to whole rials.
- **The software calculates no tax today.** Orders and receipts have a tax field that is always zero. The delivery and online-completion rules refuse to record an order with a tax or service fee above zero, because no tax account has been approved. There is no tax account and no tax invoice.

## 0. What we could find about Yemeni tax

**The legal texts could not be opened from the environment this draft was written in.** The points below come from search-engine summaries of the linked pages. Treat each one as a lead to check, not as a statement of law.

| Point | What the summaries report | Source |
| ----- | ------------------------- | ------ |
| Sales tax law | General Sales Tax Law No. 19 of 2001, amended later, including by Law No. 42 of 2005 | [National Information Center, Law 19/2001](https://yemen-nic.info/db/laws_ye/detail.php?ID=11733), [Law 42/2005](http://www.yemen-nic.info/db/laws_ye/detail.php?ID=19343) |
| General rate | 5% of sales of goods and services. One summary reported a published text with 10%, possibly an older version | [Doing Business in Yemen, 2013](https://s3.amazonaws.com/rgi-documents/08a440da36e307c1870155bbc590d283f86b7f2d.pdf), [Arabic Wikipedia, not authoritative](https://ar.wikipedia.org/wiki/%D8%A7%D9%84%D8%B6%D8%B1%D8%A7%D8%A6%D8%A8_%D9%81%D9%8A_%D8%A7%D9%84%D9%8A%D9%85%D9%86) |
| Registration threshold | Yearly sales of YER 50 million, for goods and services together (amendment of 2005). Voluntary registration below it | [Law 42/2005](http://www.yemen-nic.info/db/laws_ye/detail.php?ID=19343), [Tax Authority registration guide](https://tax.gov.ye/images/03/tasjeel.pdf) |
| Invoices and records | The Tax Authority lists a guide to invoices and records; its contents were not seen | [Sales tax guides](https://taxauthority-ye.tax/en/sales-tax-guides/) |
| Aden | The Aden tax office's page lists Law 19/2001 and its amendments. No instruction on delivery or online platforms was found | [ltuaden.com](https://ltuaden.com/laws-and-legislation/) |
| Income tax | Summaries of Law No. 17 of 2010 disagree on rates, so none is given here | questions 20 and 21 |

It was not established which authority's texts and instructions bind a business in Aden today (lawyer question L1).

## 1. Money flows that could carry tax

"Books today" is what the software records. "Tax question" numbers refer to section 5.

### 1.1 Commission charged to the store

The platform's charge for bringing the order: a percentage of the goods after the store's own offer, before any platform code, delivery fee or tax.

| Case | Rule | Books today |
| ---- | ---- | ----------- |
| Cash, platform courier | `cash.delivery_collected.platform_courier` | Credit `revenue_commission`; the store is credited in `merchant_payable` with goods less commission |
| Cash, store's courier | `cash.delivery_collected.merchant_courier` | The store keeps the cash. Debit `merchant_receivable` (commission plus the cash rounding), credit `revenue_commission` |
| Online, platform courier | `online.order_completed.platform_courier` | Same split as cash, taken from `customer_prepayments` |
| Online, store's courier | `online.order_completed.merchant_courier` | Rule written, **not in use** |
| Corrections | `adjustment.commission_undercharged`, `adjustment.commission_overcharged` | Moves the difference between `merchant_payable` and `revenue_commission`, two people |

No tax is added to the commission and no invoice is issued for it. Questions 4, 7, 14.

### 1.2 Delivery fee paid by the customer

| Case | Books today |
| ---- | ----------- |
| Platform courier | Credit `revenue_delivery_fee` (the two platform-courier delivery rules) |
| Store's courier | **No entry.** The fee is the store's money. It is inside the cash the store keeps, or for online orders inside the store's share in the unused rule |
| Store courier unavailable, platform courier takes over | The customer's total does not change. The fee becomes the platform's and is credited to `revenue_delivery_fee`; the change of owner is recorded and shown on the store statement |

Who supplies the delivery is therefore known only at delivery, not at the time of order. Questions 3, 8.

### 1.3 Discounts: platform codes and store offers

- **Store offer** (the store pays): it lowers the price of the goods. Nothing is booked for the discount itself; commission and the store's share are calculated on the lower price.
- **Platform code** (the platform pays): the store is paid as if there were no code. Today the whole amount is a debit to `expense_platform_discount`, inside the delivery rules.
- **Owner's choice D-074a, not yet built:** a platform code reduces the platform's income on that order down to zero, and only the excess is a marketing expense. This needs your confirmation before the entries change.
- **D-074b, built:** platform codes are refused at stores that may use their own courier. Orders placed earlier keep their discount.

Only one discount applies to an order. Questions 9, 10.

### 1.4 Courier pay

| What | Rule | Books today |
| ---- | ---- | ----------- |
| Pay per delivery | `courier.payout_accrued` | Debit `expense_courier_cost`, credit `courier_payable` |
| Waiting time, return trip, bonus | `courier.addition_accrued.cost` | Same accounts |
| Failed-delivery pay | `courier.addition_accrued.compensation` | Debit `expense_courier_compensation`, credit `courier_payable` |
| Recovering a reviewed debt from pay | `adjustment.courier_receivable_recovery` (off by default) | Debit `courier_payable`, credit `courier_receivable` |
| Correcting wrong pay | `adjustment.courier_pay_reduction` (blocked until you confirm, D-074m) | Debit `courier_payable`, credit `expense_courier_cost` |
| Tips | none | No entry: the courier keeps a tip the customer confirms (D-074g) |

Nothing is withheld from courier pay. Whether couriers are employees or contractors is not settled in the records. Questions 20, 22.

### 1.5 Orders delivered by the store's courier

The platform never holds this money. The books show only what the store owes the platform (commission and rounding, in `merchant_receivable`) or is owed (`merchant_payable`). The store's sale and its delivery fee are not in the platform's books. Courier pay rules above do not apply to the store's courier. Money a store pays is recorded by `settlement.collection_received.bank` or `.cash`; a statement's two sides are offset by `settlement.normalised.merchant`.

### 1.6 Refunds

| What | Rule | Books today |
| ---- | ---- | ----------- |
| Online order cancelled before delivery | `refund.liability.prepayment`, then `refund.disbursed` | `customer_prepayments` to `refunds_payable`, then paid from `payment_provider_clearing` |
| Online order, after delivery | `refund.liability.completed`, then `refund.disbursed` | A person states how much each side bears: `merchant_payable`, `revenue_commission`, `revenue_delivery_fee`, `expense_merchant_compensation`; any platform code part is credited back to `expense_platform_discount`; credit `refunds_payable` |
| Cash overpayment returned | `refund.liability.cash_overpayment`, then `refund.disbursed.cash` | `cash_overpayment_suspense` to `refunds_payable`, then `platform_cash` or `bank_clearing`; rounding up goes to `cash_rounding_result` |
| Late or unmatched card money | `online.unapplied_capture`, `online.unapplied_receipt`, `refund.liability.unapplied_receipt` | Held in `refunds_payable` or `unapplied_provider_receipts`; not a sale |
| **Delivered cash order, wrong or missing item** | **none** | No refund route and no entry yet. The owner's choices D-074c and D-074j wait for your entries |

No refund rule has a tax line. Questions 12, 13.

### 1.7 Compensation and goodwill

| What | Rule | Books today |
| ---- | ---- | ----------- |
| Approved compensation to a store | `compensation.accrued.merchant` | Debit `expense_merchant_compensation`, credit `merchant_payable` |
| Approved compensation to a courier | `compensation.accrued.courier` | Debit `expense_courier_compensation`, credit `courier_payable` |
| Goodwill credit | `adjustment.merchant_goodwill_credit`, `adjustment.courier_goodwill_credit` | Same pairs, two people |

Question 15.

### 1.8 Payment fees and payout fees

| What | Rule | Books today |
| ---- | ---- | ----------- |
| Card provider's fee (test only) | `online.provider_fee` | Debit `expense_processing_fees`, credit `payment_provider_clearing` |
| Fee on paying a store or courier | `payout.fee.platform` | Debit `expense_processing_fees`, credit `bank_clearing` |

The platform bears both; the customer pays no service or card fee. A card provider is likely to be outside Yemen. Question 16.

### 1.9 Other entries that may matter

| What | Rule or account | Question |
| ---- | --------------- | -------- |
| Cash rounding on an order (gain or loss) | `cash_rounding_result` | 11 |
| Customer paid less than due | `cash_collection_suspense`; after review `cash.discrepancy_resolved` to `courier_receivable` or `expense_cash_loss` | 17 |
| Customer paid more and it is never claimed | stays in `cash_overpayment_suspense`; no rule | 18 |

The remaining rules only move money the platform already recorded and, on their face, create no sale: `cash.handover_received`, `cash.remittance_shortage`, `payout.settled.bank`, `payout.settled.provider`, `payout.settled.cash`, `online.captured` (money received before delivery; see question 6) and `provider.payout_settled` (not in use).

## 2. Principal or agent

This decides what the platform's turnover is, and so whether and when it must register, what it declares and what it invoices. The draft of steps 1 to 5 took the view below; it is not confirmed (D-013), and the store contract must say the same thing.

| Component | Draft view | If so, for tax | If the opposite were true |
| --------- | ---------- | -------------- | ------------------------- |
| Goods | **Agent.** The store sells to the customer | Tax on the goods is the store's. The goods are not the platform's turnover | The platform would buy and resell: full goods value is its sale, with tax on it and a purchase from each store |
| Commission | **Principal**, a service to the store | The platform's own taxable supply, if services of this kind are taxable and the platform is registered | n/a |
| Delivery fee, platform courier | **Principal**, a service to the customer | The platform's own supply to the customer | If only arranging the courier's service: only a margin would be the platform's |
| Delivery fee, store's courier | **Neither.** The store's own service | The store's. Nothing for the platform to declare | If the platform were seller of delivery, the books would need the gross fee and a payable to the store |
| Platform code | The platform pays part of the price for the customer (today), or reduces its own income (D-074a) | Affects the value the store is taxed on, and the platform's taxable income | If it is the platform's marketing expense, commission is not reduced |
| Courier's work | The platform buys a service from the courier, or employs them | Contractor: possible tax on the courier's service and withholding. Employee: payroll tax | n/a |
| Card fee | The platform buys a service | Possible tax on imported services | n/a |

Even as an agent, the law may make an intermediary account for the principal's tax, especially for stores below the threshold. That is question 2.

## 3. Documents

"Issuer" is the proposed answer, to be confirmed (question 23).

| Document | From → to | What the system produces today | What is missing |
| -------- | --------- | ------------------------------ | --------------- |
| Order receipt | Store (seller of goods), issued through the platform; platform for its delivery fee → customer | A receipt for delivered orders, Arabic and English, in the customer app and printable in the store portal: seller names, who delivered, items, discount, delivery fee, rounding, amount paid, refunds, support contact. It states that it is not a tax invoice | Unique number; tax numbers and addresses; rate and tax amount; split between the store's supply and the platform's; it is built each time it is opened, not stored as a fixed document, so it changes when a refund is added |
| Commission invoice | Platform → store | **Nothing.** The commission appears only as lines in the store statement | The whole document |
| Store statement | Platform → store | Weekly or manual statements in the store portal and admin console, with a two-person approval: amounts from the books, per order, brought-forward balance, payouts, delivery-fee ownership changes; CSV export for finance | No human statement number; not an invoice; no tax totals |
| Courier earnings statement | Platform → courier | Statements in the courier app with the same approval | No human statement number; no withholding or payroll detail; no invoice from the courier |
| Cash hand-in receipt | Platform → courier | Numbered `CR-000123`, printable, lists the orders covered; numbers may have gaps | Nothing for tax; it is a custody record |
| Refund or credit note | Issuer of the original → customer or store | **Nothing numbered.** A succeeded refund is listed on the order receipt; a cash refund has uploaded proof; commission corrections are two-person adjustments | Credit note and debit note with their own numbers, pointing to the original document |
| Payout or collection proof | Payer → payee | The record holds the bank reference or signed cash receipt number; payouts show on the statement | No document generated by the system |

**The order number is unique, but it is not an invoice number.** Since 2026-12-25 every order has an 8-digit number that the database keeps unique (D-078, ADR-0050). The numbers are scrambled on purpose, so they do not run in sequence. Whether an invoice needs its own sequential number is a question for the accountant (D-077).

## 4. What the system would need if tax applies

Options, not an approved design.

### 4.1 How far to go

| Option | What is built | When it fits |
| ------ | ------------- | ------------ |
| A | Nothing changes; tax is calculated outside the system from reports | The platform is not registered and no invoice is required |
| B | Tax on the platform's own supplies only (commission, platform delivery fee): rates, tax account, invoices, credit notes | Agent view confirmed and the platform must, or chooses to, register |
| C | B, plus the platform calculates and collects tax on the stores' goods and pays it over or passes it on | Only if the law or the Tax Authority requires platforms to do so |

**Recommendation:** get written answers to questions 1 to 6 first. Until then keep option A. If tax applies, build B, with every tax setting off until a named person turns it on, and keep the structure able to reach C.

### 4.2 Rates

- Kept as dated settings per market: tax type, what it applies to (commission, delivery, goods category), rate, start date, and whether prices include it. A new rate is a new dated entry; an old one is never edited.
- Each order, commission charge and document keeps its own copy of the rate, base and tax amount. A later rate change does not alter them, and a refund uses the original rate.
- Each party needs a tax registration status, number and effective date. The system stores a tax certificate as an uploaded file today, not as a number.
- Which date picks the rate (order, delivery or payment) is question 6.

### 4.3 Rounding

- Calculate in whole smallest units with the rate in hundredths of a percent; never with decimal fractions.
- Two possible levels: per line (simple refunds, small differences on the total) or once per document per rate, then shared over lines by largest remainder, as commission is shared today. **Recommended:** per document per rate, half up.
- Cash rounding to whole rials stays a separate step after tax and is not itself taxed (question 11).

Illustration only, at a rate of 5% that you have not confirmed: a delivery fee of 80,000 units gives 4,000 of tax if tax is added on top, or 3,810 if the 80,000 already includes it. A commission of 36,743 gives 1,837 added on top.

### 4.4 Accounts and rules

- New accounts would be needed for: tax owed on the platform's sales; tax paid on purchases that may be recovered; and, under option C only, tax held for stores. None exists, and no name is reserved.
- With tax on commission added on top, the store's share falls by the tax: less is credited to `merchant_payable`, or more debited to `merchant_receivable`, and the tax goes to the new account.
- With tax inside the delivery fee, `revenue_delivery_fee` receives the fee without tax.
- Rules that have been used are never edited. Tax means new versions of the delivery rules, `refund.liability.completed`, the commission adjustments, and possibly compensation and accrual rules. Old entries keep their old version.
- Short payments and unpaid orders must not reduce the tax silently; treatment follows question 17.

### 4.5 Numbering and documents

- One series per issuer, market and document type (invoice, credit note, debit note), for example a market code, year and running number. A number is assigned once, inside the same database transaction that creates the document, and is unique by a database constraint.
- **Without gaps** (a locked counter) or **with gaps allowed** (a database sequence, as for cash hand-in receipts). Recommended: without gaps for tax documents, pending question 24.
- A tax document is stored as issued and never changed; corrections are credit or debit notes.
- Arabic is mandatory or not, currency, required fields and how long to keep copies: questions 24 and 25.
- Separately from tax, every order now has a unique order number (D-078, done).

## 5. Questions for the accountant

The recommended answers are the AI assistant's drafts, not facts. Please correct or confirm each.

| # | Question | Recommended draft answer | Accountant's answer |
| - | -------- | ------------------------ | ------------------- |
| 1 | Does the general sales tax apply in Aden today, under which text and amendments, and at what rate for commission, delivery and goods? Is any of them exempt or at a special rate? | Assume it applies until shown otherwise; confirm the rate (reported as 5%, see section 0) and exemptions from the official amended text | |
| 2 | Must a platform account for tax on stores' sales, or collect or withhold anything for them, including unregistered stores? | No, if the platform is an agent; confirm there is no special rule for intermediaries | |
| 3 | Do you agree: agent for goods, principal for commission, principal for delivery by our courier, nothing for delivery by the store's courier? | Yes, if the contracts and the receipt say so | |
| 4 | Which amount counts towards the registration threshold: commission and delivery fees only, or the full order value? When must the platform register, and should it register voluntarily? | Commission and delivery fees only; take advice on voluntary registration after estimating input tax | |
| 5 | Are prices shown to customers, and the commission rate in store contracts, tax-inclusive? | Customer prices include tax; the store contract states commission plus tax | |
| 6 | When does tax fall due: order, payment, delivery, or invoice? What about card money received before delivery? | At delivery; prepaid money is not a sale until then | |
| 7 | Must the platform invoice each commission, or may one invoice per statement period cover them? | One invoice per period, listing the orders | |
| 8 | When a platform courier replaces the store's courier, is the delivery fee the platform's taxable supply although the order showed the store's delivery? | Yes, taxed according to who actually delivered | |
| 9 | Confirm the entries for D-074a: platform code as a reduction of the platform's income to zero, the rest marketing. Against which income line: commission first, delivery first, or in proportion? | Commission first, then delivery fee; shown as its own reduction line, not netted | |
| 10 | With a platform code, is the store's taxable sale the full price or the reduced price? With a store offer? | Full price with a platform code (the platform pays part for the customer); reduced price with a store offer | |
| 11 | Is cash rounding outside the tax base, and is `cash_rounding_result` the right place for it? | Yes to both | |
| 12 | Refunds: which document reverses tax, at which rate, and may tax of an earlier period be adjusted in the current return? | A numbered credit note at the original rate, adjusted in the current period | |
| 13 | For a delivered cash order with a wrong or missing item: confirm the entries for the four results in D-074c and the returned delivery fee in D-074j | Store at fault: reduce `merchant_payable` and the matching commission; platform at fault: platform expense, delivery fee revenue reversed | |
| 14 | Are commission corrections made through adjustments to be shown as credit or debit notes? | Yes, linked to the invoice they correct | |
| 15 | Is compensation or goodwill paid to a store or courier outside the scope of sales tax, and is it deductible for income tax? | Outside sales tax when it is damages rather than a price; deductible with evidence | |
| 16 | Are card provider fees and other foreign services subject to tax the platform must account for itself? Can it recover the tax? | Ask; nothing to do while card payment is off | |
| 17 | When a customer pays less than due, or a shortage is written off, is tax still due on the full price? Is the write-off deductible? | Tax on the price charged; write-off deductible after documented review | |
| 18 | What happens to an overpayment nobody claims: income, taxable, or held? | Keep it as a liability until a lawyer states the limitation period | |
| 19 | Do tips the courier keeps have any tax consequence for the platform? | None, as the platform never receives them | |
| 20 | Are couriers employees or contractors for tax, and must the platform withhold from their pay? | Decide with the lawyer's answer on their status; withhold nothing until a rule is confirmed | |
| 21 | What income tax applies to the platform's profit, and must it withhold on payments to stores (paying over their sale money, or other payments)? | No withholding on passing a store its own sale money; confirm the rates and any withholding from the official text | |
| 22 | Are the platform's payments to couriers deductible without an invoice from the courier? What proof is needed? | The approved earnings statement and payment proof; confirm it is enough | |
| 23 | Who issues each document in section 3, and may the platform issue receipts in the store's name? | As in section 3, with a written authorisation in the store contract | |
| 24 | What must a tax invoice and a credit note contain, in which language and currency, with what numbering? May numbers have gaps? | Both tax numbers, names, addresses, date, sequential number without gaps, lines, rate, tax, total; Arabic; rials | |
| 25 | How long must documents and books be kept, and are electronic copies accepted? Which returns are due, and how often? | Keep everything until confirmed; assume monthly returns until confirmed | |

### For the owner

| # | Question | Recommended draft answer | Answer |
| - | -------- | ------------------------ | ------ |
| O1 | Who is the legal entity that runs the platform, and is it registered for tax? | Settle the entity and ask the accountant about registration before launch | |
| O2 | If tax applies, do customers pay more, or does the platform absorb tax inside its delivery fee? | Prices shown include tax; decide the amounts after question 1 | |
| O3 | Is tax on commission added to the agreed rate or included in it? | Added, and written so in the store contract | |
| O4 | Should the order receipt get a unique order number now, independently of tax? | Yes; it is a small change and can be done before launch | **Yes (owner, 2026-12-25). Done** (D-078) |
| O5 | May the system issue receipts and invoices in a store's name? | Yes, once the store contract authorises it | |

### For a lawyer in Aden

| # | Question | Recommended draft answer | Answer |
| - | -------- | ------------------------ | ------ |
| L1 | Which authority's tax laws and instructions bind a business operating in Aden, and where is the current official text? | Rely only on a copy the lawyer certifies as current | |
| L2 | Do the planned store, customer and courier agreements make the platform an agent for goods and the provider of delivery? | Write this expressly in all three | |
| L3 | Are couriers employees or independent contractors under labour law? | Do not assume contractors; decide before launch | |
| L4 | Is a licence needed to hold stores' money, or for the set-off between what a store owes and is owed? | Confirm the Central Bank licence question already raised by the draft review, and put set-off in the store contract | |
| L5 | Are electronic receipts and invoices valid evidence, and must any be printed, stamped or in Arabic? | Arabic as the governing language; keep a printable copy | |
| L6 | How long may a customer claim an overpayment, and what happens to it then? | Keep it owed until the lawyer states a period | |
| L7 | Do any consumer rules require a particular refund or credit document? | Give the customer a numbered credit note for every refund | |
