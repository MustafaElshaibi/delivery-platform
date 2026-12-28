# Session 74: the courier's name, a call and messages

2026-12-28, T-DELIVERY-015. The owner chose this from the list of functions that needed a decision (D-172).

## Built

- API: the module `delivery` owns `delivery_messages`. A message belongs to one assignment, so a new courier never sees what was written to the one before. Sending locks the delivery, so a message cannot be stored for a courier who gives the order back at the same moment.
- Customer app: a card on the order with the courier's first name, vehicle, call and messages. Courier app: a message button next to the call. One shared message screen in `mobile-core`.
- Admin console: the order page shows a conversation on request.

## Chosen here

- The conversation closes with the delivery for both sides. A problem afterwards goes to support.
- The text is in no event, notification, stored response, audit entry or log.
- The courier app now says that the customer may see their first name and number (it already said so about their position, D-062).
- Ready-made messages fill the box and are not sent by themselves.

## The owner should know

- **Customers see the courier's own number.** A masked number needs a paid provider. Calls can be switched off per market on the Policies page.
- 90 days for the text is an initial technical value, not a legal period.

## Still needs the owner

- A promised arrival time and "on time".
- Adding items, or changing the address, after ordering.
- Wallet, subscription, free-delivery campaigns, sending money, donations (D-073c, D-070).

## Not checked

- A real phone: the dialler, the push that opens a conversation, the keyboard over the message box. The pictures looked at were drawn by the test tool with sample data.

## Release

Migration `20270222100000_delivery_messages`, then the API and worker, then the console and the apps. An older app keeps working; a new courier app needs the new API.

## Checks

Listed in the commit.
