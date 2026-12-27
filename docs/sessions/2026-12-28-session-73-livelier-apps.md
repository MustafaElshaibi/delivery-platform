# Session 73: livelier apps, and functions no app offered

2026-12-28, T-DESIGN-007 and T-MOBILE-014. The owner sent five screens of talabat and asked for what is missing, with motion and ideas of our own.

## Built

- API: `GET /orders/:orderId/timeline`, public `GET /store-offers`, and more in the rows of `GET /orders`. No migration.
- Customer app: home, order list, order page with updates, motion, drawings of the kinds.
- Both apps: my details. Customer app: address actions and store reviews. These API functions existed; a comparison of the contract with the code of the apps found them unused.
- Courier app: the offer slides in, stops of the delivery, outlines while loading.

Bug found by a test on the way: on a wide screen the last banner slid back to the first one.

## Chosen here

- `readyAround` is the time of acceptance plus the store's preparation time. It is worded "around", it is not a promise to arrive, and it goes away once it has passed.
- Couriers cannot change their name in the app: staff approved it.
- The paper falls only for an order just sent, or one that arrives while its page is open.

## Needs the owner

- A promised arrival time and "on time".
- The courier's name, calling or chatting with them.
- Adding items, or changing the address, after ordering.
- Wallet, subscription, free-delivery campaigns, sending money, donations (D-073c, D-070).

## Not checked

- A real phone. The pictures looked at were drawn by the test tool with sample data.
- Codes for a new phone or email reach people only once an SMS or email provider is set up (T-AUTH-016).

## Checks

Listed in the commit and the pull request.
