# Session 86: paid orders say so, and receipts as PDF

2027-01-02, T-PAYMENT-010, T-ORDER-014, T-MOBILE-007. From the owner's first order paid by card on staging.

## Found and fixed

- **Customer app, order page:** it said "Total to pay" and "Card payment" after the money was taken. The page never read the payment's status. It now says "Total" and "Paid by card" once the payment is captured. A delivered cash order no longer says "to pay" either.
- **Courier app:** an order paid by card showed "Cash to collect 0.00" and asked for the cash at the door. The amount was right, the words were not, and the API did not tell couriers how an order is paid. The offer, the delivery, the handover and the offer alert now say "Paid online" and "Take no cash from the customer", with no amount to type and no cash to dispute.
- **Courier app, location:** "Location not sent yet" after a refresh. The refresh threw away the time of the last position, and the next one went only after up to 15 seconds. The time is now kept and a position goes at once. Dispatch kept the earlier position meanwhile.

## Built

- **Receipt as PDF** for the customer and the store, in Arabic or English, made by the server with the renderer of the reports (T-SETTLEMENT-010). Logo, colours and company details are those of the Branding and Report design pages. Header, footer and signatures of reports stay off it: they may be meant for staff.
- **Customer app:** "Print or save as PDF" opens the phone's print screen; "Share the PDF" opens its share sheet.
- **Merchant portal:** "Print" opens the PDF in a tab, "Download PDF" saves it.

## New package

`printing` 5.16.0 (pub.dev, Apache-2.0) in the customer app only, for the phone's print and share screens. Version 6.0.0 needs a newer `material_ui` than the apps use.

## Release order

API first, then the merchant portal and the apps. The apps show the cash as before with an older API, and the PDF buttons then say that the PDF could not be opened.

## Checks

- API: 2,118 integration tests pass (5 skipped), with the unit and HTTP tests. They cover the PDF for the customer and the store, in both languages, and the refusals: before delivery, another customer, another merchant, staff of another branch.
- Merchant portal: unit tests and all 23 browser tests pass; the print and download links are used on a delivered order.
- Apps: 495 customer and 225 courier tests pass, `flutter analyze` is clean, and the customer app builds for Android (release, arm64) with the new package.
- The PDF was looked at in both languages, with the figures of the first card order.

**Not seen yet:** the print and share screens on a real phone, and iOS.
