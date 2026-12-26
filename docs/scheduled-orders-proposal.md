# Orders for a later time: rules proposal (T-ORDER-011)

> **Status: APPROVED by the owner on 2026-12-25 (every recommendation, D-100 to D-116, [decisions](open-decisions.md)). Step 1 (T-ORDER-016) and step 2, the server (T-ORDER-011), are built; it is off everywhere until switched on. The merchant portal and admin console screens (step 3) and the customer and courier app screens (step 4) are built. Questions raised while building them: D-140, D-150 and D-151.** The other options stay here as a record. All numbers are starting values and will be settings. The questions for the accountant and the lawyer are still open. Statements under "Today" were checked against the code on 2026-12-25; file paths are relative to `apps/api/src/`.

## In short

A customer orders now and chooses when the food should arrive, for example tomorrow between 1:00 and 2:00 pm. This matters most for home kitchens, which need notice to buy and cook ([growth plan](growth-plan.md)).

The recommended first version:

- The customer picks a **one-hour window**, up to **3 days ahead**, with at least **2 hours** of notice (a store may ask for more).
- A store offers it only after it **switches it on**.
- The store **accepts or refuses soon after the order arrives**, not on the day.
- The **price is fixed** when the order is placed.
- The customer **cancels free** until the store accepts, and after that until 2 hours before the window (or the store's longer notice), if cooking has not started.
- A courier is searched for **close to the time**, not when the store accepts.
- **Cash**, for customers with at least one completed order. Stores that count stock are not included yet.

Orders for "as soon as possible" behave exactly as today.

## One order, step by step

Example: a home kitchen, Tuesday evening, lunch for Wednesday.

| When | Customer | Store | Courier |
|---|---|---|---|
| Tuesday 8:00 pm | Fills the cart, chooses "Later", picks **Wednesday 1:00–2:00 pm**, sees the total and until when cancelling is free, places the order. Screen: "Waiting for the store" | A new order appears, marked **For Wednesday 1:00–2:00 pm**, with the time left to answer | Nothing |
| Tuesday 8:10 pm | Told the store accepted. Screen: **"Scheduled for Wednesday 1:00–2:00 pm"** | Presses **Accept**. The order moves to an "Upcoming" list | Nothing |
| Wednesday 11:00 am | Can no longer cancel in the app; can contact support | The order returns to the main board: "Start by 12:00" | Nothing |
| Wednesday 12:00 | Screen: "Being prepared" | Presses **Start preparing** | Nothing |
| Wednesday about 12:20 | No change | Cooks | A courier is offered the delivery, with the window and the pay, as for any order |
| Wednesday 12:50 | "Courier assigned", then "On the way" | Presses **Ready**, hands over | Collects the food |
| Wednesday 1:15 pm | Receives it, pays the cash shown on Tuesday | Sees it completed | Records the cash and the handover, as today |

The exact times of the courier search depend on two settings (travel allowance and search lead time).

## Decisions the owner must make

Each has options and one recommendation. "Recommended" is not "decided".

### D-100 How far ahead, and the shortest notice

| Option | In practice |
|---|---|
| A. Today and tomorrow | Simple; little can change. Too short to order for a gathering on Friday |
| **B. Up to 3 days ahead; at least 2 hours' notice, and a store may require up to 24 hours (recommended)** The notice is never less than preparation plus travel | Covers "order tonight for lunch" and "order for the weekend". Prices and menus change little in 3 days |
| C. Up to 14 days | Good for large occasions, but the price is fixed long before, and more orders are forgotten or cancelled |

### D-101 Time windows or an exact time

| Option | In practice |
|---|---|
| **A. One-hour windows such as 1:00–2:00 pm (recommended)** | An honest promise: there is no reliable road-time estimate today. Easier to limit orders per window |
| B. An exact time such as 1:30 pm | Customers expect the minute; small delays become complaints |
| C. A part of the day (morning, noon, evening) | Easy for the store, too vague for a meal |

### D-102 Which stores offer it, and who switches it on

| Option | In practice |
|---|---|
| A. Every store automatically | Stores that do not watch the screen receive orders they forget |
| **B. You allow it per market and kind of store; then the store's owner or manager switches it on, off by default (recommended)** | You control where it starts (home food first); no store is surprised |
| C. Only staff switch it on, store by store | Most control, but staff work for every store |

### D-103 When the store accepts

| Option | In practice |
|---|---|
| **A. Soon after the order arrives: within 30 minutes, or 30 minutes after the store next opens, and never later than the last moment it can still be made (recommended)** | The customer knows the same evening. A time that leaves no room for an answer is not offered. No answer: the order expires, nothing is charged |
| B. On the day, shortly before cooking | A refusal at 11:00 for a 1:00 lunch leaves the customer with nothing |
| C. Accepted automatically | Fastest, but the store may never have seen it |

### D-104 Can the store refuse after accepting

Today a store can refuse only before accepting; afterwards only support or an administrator cancels, with a reason (`modules/ordering/domain/order-state.ts`).

| Option | In practice |
|---|---|
| **A. The same rule: the store asks support, which contacts the customer and cancels (recommended)** | No new power for stores; every late cancellation is recorded with a reason. Also used when an item runs out: today items can be changed only before acceptance (`modules/ordering/application/order-revisions.ts`) |
| B. The store may cancel itself until a few hours before | Less work for support, but stores may drop orders when busy |
| C. The store confirms a second time on the day; no confirmation cancels | Catches forgetful stores, adds a step and a new way to fail |

### D-105 Price and offers if they change before the time

| Option | In practice |
|---|---|
| **A. Fixed when the order is placed: items, delivery fee, commission, discount. A code or offer that ends before the delivery day still counts, and its budget is held (recommended)** | This is how every order works today: the order keeps its own copy. A store that raises prices still serves the old price; 3 days limits this |
| B. Prices of the delivery day | The customer does not know what they will pay; cash disputes at the door |
| C. Fixed, but the store may ask the customer to accept a new price | A new flow and a new source of disputes; today a total can never rise without the customer |

### D-106 Stock and daily portions for home food

Today a store that counts stock sets units aside when the order is placed; other stores only mark an item available or sold out (`modules/inventory/application/inventory.service.ts`). **Daily portions do not exist**, although the growth plan mentions them for home food.

| Option | In practice |
|---|---|
| **A. First version only for stores that do not count stock (restaurants, bakeries, home food). The limit is orders per window (D-107) (recommended)** | No stock rule changes. Supermarkets come later |
| B. Include counting stores; set units aside at once | Today's customers cannot buy goods held for Friday |
| C. Include them and set aside on the day | The store may be out on the day; a new stock rule and new cancellations |

Daily portions ("20 meals of this dish per day") are a separate piece of work, proposed for later.

### D-107 How many orders for the same window

| Option | In practice |
|---|---|
| **A. A limit per store and window, 5 by default; the store sets its own (recommended)** | A full window disappears from the list. Protects the kitchen and the couriers |
| B. No limit | A popular lunch hour can bring more than the store can cook |
| C. A limit per day only | Does not stop everything landing at 1:00 |

Note: an item marked "sold out" now also cannot be ordered for tomorrow, because availability is one flag without a date. The first version keeps that.

### D-108 Opening hours, holidays, and a store that closes or is paused after the order

Today, hours are weekly, in the city's time zone, with temporary closures for holidays, and a "busy" switch for up to 4 hours (`modules/merchants/domain/merchant-rules.ts`). Pausing or closing a branch stops **new** orders; **it does not touch orders already placed**, and accepting does not check it (`modules/ordering/application/order-lifecycle.ts`). There is no national holiday calendar.

| Option | In practice |
|---|---|
| **A. Only windows inside opening hours and outside known closures; a customer may order while the store is closed now. A later closure or pause cancels nothing by itself: the store sees the affected orders before saving, and staff get a list (recommended)** | Nothing is cancelled by accident. A person decides about each order |
| B. A closure cancels affected orders automatically | Clean, but a mistaken closure cancels real orders that cannot be restored |
| C. A store cannot add a closure over accepted orders | Impossible in a real emergency |

"Busy" does not block a later window; it means "not right now". A suspended merchant cannot accept today, so unanswered orders expire; accepted ones go to the staff list.

### D-109 Cancellation by the customer

Today the customer cancels free only before the store accepts; afterwards through support; no fee (D-007, `modules/ordering/application/order-actions.ts`). With early acceptance (D-103) that would end free cancellation minutes after ordering.

| Option | In practice |
|---|---|
| **A. Free until the store accepts; then still free until 2 hours before the window (longer if the store's notice, or its preparation plus travel time, is longer), unless cooking has started. After that, support. No fee (recommended)** | Fair to both. The store cannot press "Start preparing" days early to lock the order. An order placed at the shortest notice can be cancelled only until accepted |
| B. Today's rule unchanged | Simplest, but customers cannot change a plan for Friday without calling support |
| C. Free until cooking starts, any time | A cook who bought ingredients loses them |

Home food prepared and then cancelled is covered by your earlier choice D-074d: the platform pays the store only with proof, up to a maximum, two people approving, and not at stores with their own courier. The maximum is not set.

### D-110 When the courier is searched for, and if none is found

Today the search starts after acceptance, shortly before the food is ready; if nobody accepts, the delivery is flagged for Operations and the search continues. **Nothing cancels it automatically** (`modules/delivery/application/dispatch.service.ts`).

| Option | In practice |
|---|---|
| **A. Start about 40 minutes before the window (30 minutes' travel allowance and 10 minutes' lead); same flag to Operations; the customer is told it is late; a person decides to assign, wait or cancel (recommended)** | Uses today's machinery. Couriers are not tied up for hours |
| B. Reserve a courier hours ahead | Couriers hold one delivery at a time, so a reserved courier earns nothing; they also have no shift schedule in the system |
| C. Search early and cancel automatically if nobody is found | Food may already be cooked |

### D-111 Cash orders and the risk that nobody takes the delivery

| Option | In practice |
|---|---|
| **A. Cash for customers with at least 1 completed order; the no-show block and the cash value limit (off until you enter an amount) also apply (recommended)** | A new phone number cannot make a cook buy ingredients for nothing. New customers order normally once first |
| B. Cash for every verified phone, as today | Easiest for customers; highest risk for home cooks |
| C. Only established customers (5 completed orders) | Safe, but almost nobody at launch |

Card payment is not live, so under A a new customer cannot order for later.

### D-112 How many open orders per customer

Today a customer may have **1** open cash order (**2** if established), counted until it is delivered (`modules/ordering/application/order.service.ts`, D-021). Unchanged, a lunch ordered for tomorrow would **block today's dinner**.

| Option | In practice |
|---|---|
| **A. A separate allowance for later-time orders: 1 (2 if established), not counted against ordering now (recommended)** | Both work. A customer can have at most twice as many open orders as today. Changes approved rule D-021 |
| B. Count them together, as today | No rule change, but customers avoid the feature |
| C. A later order counts only from the day of delivery | Harder to explain; a customer can stack several days |

### D-113 When a card order is paid

Today card payment runs only in test mode, only for platform couriers; the order reaches the store after the money is taken (`modules/pricing/application/quote.service.ts`, `modules/ordering/application/order-payment.adapter.ts`).

| Option | In practice |
|---|---|
| **A. First version cash only. When cards go live: pay when ordering, full refund if refused, expired or cancelled in time (recommended)** | No new payment rule. The money is held for some days |
| B. Block the amount and take it on the day | Needs a capability that is not approved (D-028); a block can lapse |
| C. Send a payment link on the day | Customers forget to pay; the store does not know whether to cook |

### D-114 Store debt limit

Today a store with its own couriers that owes too much gets no new cash order, or platform couriers instead; the check happens when ordering and when a courier is chosen (`modules/store-debt/domain/store-debt.ts`).

| Option | In practice |
|---|---|
| **A. No change: an order already placed is still delivered; a store-first store may get a platform courier on the day (recommended)** | No customer loses an order because of the store's account. The debt can pass the limit by these orders, which the per-window limit keeps small |
| B. Cancel later orders when the limit is passed | The customer is punished for the store's debt |
| C. Count later orders into the debt in advance | New money rule; the commission is not in the books until delivery |

### D-115 "Order again"

Today it fills the cart from a finished order at today's prices and checks what is still sold (`modules/ordering/application/reorder.service.ts`).

| Option | In practice |
|---|---|
| **A. No change: the time is chosen again at checkout (recommended)** | Nothing to build; no old time copied by mistake |
| B. Suggest the same weekday and hour | Small convenience; the window may not exist |
| C. Weekly repeating orders | A subscription: a different feature |

### D-116 How the store and the customer are reminded

Today a store hears about a new order **only if the merchant web page is open** (a sound). There is no SMS or push to stores, and the planned 3-minute reminder time is saved but **nothing sends it** (`modules/ordering/infrastructure/order-deadlines.ts`, `modules/notifications/domain/notification-policy.ts`).

| Option | In practice |
|---|---|
| **A. In the portal: an alert when an answer is due and when cooking should start. Staff get a list of orders unanswered, not started or without a courier, and phone the store. Customer gets a notification. SMS to the store when a provider exists (recommended)** | No new provider or cost now; needs someone watching the staff list |
| B. Wait for SMS or WhatsApp before launching | Safer, but depends on accounts not yet opened (D-019) |
| C. Nothing new | Forgotten orders |

## What could go wrong

| Problem | How the proposed rules handle it |
|---|---|
| Time zones, or the customer's phone set to another zone | The server makes the list of windows from the store's city time zone and saves exact moments. Every screen shows store-city time with the day and date |
| "Tomorrow" seen around midnight, hours that pass midnight | Windows are saved as dates and times, never as "tomorrow". Today's opening-hours logic already handles past-midnight hours |
| Time becomes too soon while the customer is on checkout | Checked again when placing; the customer picks another window |
| Many orders for one window | Per-window limit, checked under a lock so two customers cannot take the last place. Couriers may still be short: Operations sees the flag |
| Courier shortage at the hour | As D-110. Couriers hold one delivery at a time |
| Customer app offline | The order is on the server. Cancellation needs a connection before the deadline; support can help |
| Store page closed or store offline | D-116. Unanswered orders expire. Accepted but not started orders appear on the staff list |
| Courier offline | Not offered; another courier or Operations |
| Background worker stopped | Deadlines are in the database: a late "accept" is refused even then, and the sweeps catch up on restart. Courier searches and notifications are delayed, not lost |
| Store forgets an accepted order | Alerts at "start by"; staff phone the store. No automatic cancellation. The order documents mention an admin alert for slow preparation; **I found no code that sends it** |
| Merchant's order board | It shows the newest 100 orders by the date placed (`order-actions.ts`), so an old later order could drop off. It must list upcoming orders by their due time |
| Setting changed after ordering | As today, deadlines and amounts saved on the order do not move |

## Questions for other people

Not answered here, and not assumed.

**Accountant**

1. A later order is recorded at delivery, as today, so its week, its statement and its discount cost follow the **delivery** date. Is that right when ordering and delivery fall in different periods?
2. If tax is introduced (D-075), which date's rate applies: order or delivery?
3. When card payment exists, how is money held for several days before delivery shown?

**Lawyer**

1. May cancellation be closed some hours before delivery for food made to order, and what must be shown to the customer before ordering?
2. Does accepting days ahead create any other duty to the customer if the store then cannot deliver?
3. Do home-food rules say anything about cooking ahead or large orders?

---

# Technical part

## Today's behaviour that matters

| Fact | Where |
|---|---|
| A cash order starts at `PLACED` with an acceptance deadline (8 min, reminder 3 min) saved on the order | `modules/ordering/application/order.service.ts`, `modules/configuration/domain/policy-registry.ts` |
| Quote and order refuse a store that is not open **now**; the same `at` argument is also used to pick price rules | `modules/pricing/application/quote.service.ts` (`price`) |
| Acceptance creates the delivery; `dispatch_at = accepted + max(0, preparation − lead)`; "Ready" moves it to now | `modules/ordering/application/order-lifecycle.ts`, `modules/delivery/application/delivery.service.ts` |
| Cancelling from `PLACED` releases stock, voids cash and closes an online payment inside the transition; after acceptance this is done by the staff cancellation | `order-lifecycle.ts`, `modules/ordering/application/staff-orders.ts` |
| The order row is immutable except status, version and its deadlines (database trigger) | migration `20261125174644_orders_payments` (`orders_guard`) |
| Discount budget and use are reserved at placement, spent at completion, released otherwise | `modules/promotions/application/promotion-redemptions.service.ts` |
| Cash frequency and value limits and the no-show block are checked at placement | `modules/ordering/application/cash-order-limits.service.ts`, `cash-block.service.ts` |

**Where existing behaviour or documents are unclear**

- [`order-lifecycle.md`](order-lifecycle.md) says online ordering is designed but not built and that staff cancellation refuses online orders. The code allows online quotes in test mode and refunds on staff cancellation. The header of that document looks out of date.
- D-006 approves a 3-minute reminder; I found nothing that sends it.
- D-027 (time to answer a changed order) is still open. A later order has a long acceptance deadline, so the answer time would then be limited by the amendment setting alone.
- [`requirements.md`](requirements.md) lists scheduled orders as a recommended exclusion awaiting approval; D-070 later approved building them after their rules.

## Fit with the existing states

**No new order state and no new delivery state.**

```text
PLACED ──accept──▶ ACCEPTED ──start──▶ PREPARING ──▶ READY ──▶ COMPLETED
                     │  ▲ waits here, possibly for days
                     └──▶ CANCELLED   NEW actor: the customer, only for a later-time
                                      order, only before its cancellation deadline
```

- The one change to the state rules is that new **actor** on the existing edge `ACCEPTED → CANCELLED` (`ORDER_TRANSITIONS`). The database trigger checks edges, not actors, so it already allows it. The path must do what staff cancellation does: release stock, void cash, close the delivery and release the discount, in one transaction.
- The customer screen gets one **computed** status, `SCHEDULED` (order `ACCEPTED`, later-time, not started). It is inserted before `BEING_PREPARED` in [order lifecycle §6](order-lifecycle.md#6-customer-facing-status-computed-on-the-server). Nothing is stored.
- Acceptance deadline: the same column and expiry, computed by the D-103 rule.
- Delivery: created at acceptance as today, with `dispatch_at = max(accepted, window start − travel allowance − lead time)`. For a later-time order, "Ready" must **not** pull it earlier.
- Cancellation deadline = window start − the longest of: the setting (2 hours), the store's notice, preparation plus travel allowance. "Start preparing" is refused earlier than this deadline, so it cannot be used to lock an order days ahead.

## What is affected

| Area | Change |
|---|---|
| Modules | `ordering` (time on quote request and order, capacity, limits, cancellation, status), `pricing` (check opening at the chosen time while choosing price rules at **now**: split the two uses of `at`), `merchants` (switch, notice, list of windows, closure warning), `delivery` (dispatch time), `notifications`, `realtime`, `configuration` |
| Tables | `orders` and `price_quotes`: window start and end, empty for orders now, part of the immutable snapshot; a CHECK that start < end; an index for upcoming orders. `stores`: switch, minimum notice, orders per window. Per-market and per-kind permission next to `store_type_markets`. No ledger, payment or delivery table changes expected |
| Settings (one new policy, `order.scheduled`, per market) | days ahead, window length, minimum notice, answer time, travel allowance, cancellation deadline, completed orders needed for cash, open later orders allowed. No default in production until the owner approves |
| Screens | Customer app: time picker at checkout, order list and detail, cancellation text, receipt. Merchant portal: settings, upcoming list, order panel, closure warning. Admin console: the settings, order monitor filter, attention list. Courier app: the window on the offer and delivery |
| API | New optional fields and a list-of-windows read; OpenAPI and [`api-contracts.md`](api-contracts.md) updated |
| Tests | Window list (hours, closures, past midnight, time zone); placing with a window that became invalid; capacity under parallel orders; separate order limits under parallel orders; acceptance deadline and expiry with the database clock; accept against customer cancel; customer cancel against courier pickup and against "Start preparing"; dispatch time and early "Ready"; stock, cash, discount and delivery after each cancellation; restart of the worker; orders for now unchanged (existing suites) |

## What must not change

- Price formula, rounding, commission base, discount funding and budgets.
- Posting rules, ledger entries, statements, payouts and cash custody. All entries still happen at the same events as today, and posted entries are never edited.
- The total the customer confirmed never rises.
- Order and delivery states and their database guards.
- Courier pay: computed at the offer and never reduced.
- Orders for now: same checks, deadlines, limits and dispatch.

## First version, and later

**First version:** D-100 to D-116 as answered; stores that do not count stock; cash; one-hour windows; per-window limit.

**Later:** daily portions; counting stores (supermarket, grocery, shop) with a stock rule; card payment; changing the time of a placed order (today's trigger forbids it, so it means cancel and order again); SMS or WhatsApp to stores; longer advance for large occasions; repeating orders.

## Build steps

Each step is complete and safe by itself.

| Step | Content | Works alone because |
|---|---|---|
| 1 | Store reminder for unanswered orders, staff attention list, board ordered by what is due | Improves orders for now |
| 2 | Server: settings, store switch, window list, quote and order with a time, acceptance deadline, dispatch time, cancellation, limits, capacity, tests | Off everywhere by default; nothing visible |
| 3 | Merchant portal and admin console: switch it on, upcoming orders, warnings, the alerts for later orders | Stores can prepare; no customer can order yet without step 4 |
| 4 | Customer app time picker and order screens; window in the courier app | Then switch on for one home kitchen, then more |

---

## Decisions to answer

Reply **"yes to all"** to accept every recommendation, or give the numbers to change, for example "yes, except 100: C, and 111: B". Answering does not start the build by itself.

| No. | Question | Recommendation |
|---|---|---|
| **D-100** | How far ahead, how much notice? | Up to 3 days; at least 2 hours, a store may require up to 24 |
| **D-101** | Window or exact time? | One-hour windows |
| **D-102** | Who switches it on? | You allow it per market and kind; the store switches it on |
| **D-103** | When does the store accept? | Within 30 minutes (of opening, if closed), and never too late to cook |
| **D-104** | Refusing after accepting? | Only through support |
| **D-105** | Changed prices and offers? | Fixed at ordering; a code that ends later still counts |
| **D-106** | Stock and portions? | First only stores without counted stock; daily portions later |
| **D-107** | Orders per window? | 5 by default, the store may change it |
| **D-108** | Hours, holidays, later closure? | Only open times; a closure cancels nothing by itself, people decide |
| **D-109** | Customer cancellation? | Free until accepted, then until 2 hours before (longer if the store needs it), unless cooking started; no fee |
| **D-110** | Courier search? | About 40 minutes before; no automatic cancellation |
| **D-111** | Cash risk? | Cash after 1 completed order |
| **D-112** | Open orders per customer? | A separate 1 (2 if established) for later orders |
| **D-113** | Card payment? | Cash only first; later, pay when ordering |
| **D-114** | Store debt limit? | No change; placed orders are delivered |
| **D-115** | Order again? | No change; choose the time again |
| **D-116** | Reminders? | Portal alerts and a staff list now; SMS later |
