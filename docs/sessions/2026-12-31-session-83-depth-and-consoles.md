# Session 83: depth in the apps, better consoles

2026-12-31, T-DESIGN-008, T-WEB-023 and T-MERCHANT-012. The owner sent a post about animation libraries and asked what of it can serve Wassel, for a better admin dashboard (notes, loading, the overview page, phones), a sidebar in the merchant portal, and motion and 3D in the customer app.

## The post

Judged in [design-system.md](../design-system.md), "Animation libraries looked at". All the libraries are for React, so none can run in the Flutter apps. The ideas were taken and written here; no package was added and no code copied. The full list of nine could not be confirmed.

## Built

- **Apps** (`wassel_depth.dart`): a bag in 3D, tiles that press down, leaning offers, turning banners, rolling amounts, a button that ends in a tick, a sliding bottom bar (both apps), sparks on the favourite heart. The store page's cover stays behind as the page moves.
- **Admin console:** a new Overview; notes after every action; loading in the shape of the page; tables as cards, menu and header on a phone.
- **Merchant portal:** sidebar, rail or bottom bar by width; branch switcher that keeps the page; count of waiting orders; today's and the week's figures on the home page.

## Branding page (T-BRAND-004)

The owner saw colours and icons that are not Wassel's. The policy still had the teal starting palette and no pictures, while the apps drew their own. The defaults, the page, the files and the reports now agree. Contact details are not known and were not made up.

## Defects found and fixed

- Some forms showed the raw validation JSON of the server.
- Many actions ended in silence when the request failed.
- Several admin tables could only be read by scrolling sideways on a phone; small links were hard to press.

## Checks

- Lint, format, type checks of both consoles, protected files, docs coverage: pass.
- Unit: admin 216, merchant 94, design system 7.
- Flutter: customer app 486, courier app 218 and the shared package pass; analysis clean.
- Merchant browser suite: 22 of 23 passed; the last one looked for the merchant's name, which is now on the page twice. The test was changed to the heading and passes.
- Admin browser suite: 60 passed, before T-BRAND-004; the staff journey ran again after it.
- T-BRAND-004: API unit 1,034, integration for branding, choices, files and receipts.
- Not run: the other API integration suites.

## Not checked

- Seen on a real phone, and the speed of the motion on a cheap one.
- With real store pictures and banners.

## Open for the owner

- Support phone and email, website, terms, privacy, social pages and the company's legal name (Branding page).
- A promised arrival time (a range, and what happens when it is late).
- Adding items or changing the address after ordering.
- Wallet, subscription and free-delivery campaigns (D-073c, D-070).
