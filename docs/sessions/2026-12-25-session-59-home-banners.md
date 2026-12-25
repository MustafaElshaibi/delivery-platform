# Session 59 (2026-12-25): home banners

Built T-CONTENT-001 (approved in D-070) in the API, the admin console and the customer app.

## What changed

- **API:** new `banners` module and table (`20270210100000_home_banners`). `GET /banners` for the customer; list, targets, add, change and remove under `/admin`. Permission `banners.manage` (Super Admin, Operations). Picture purpose `HOME_BANNER`.
- **Admin console:** `/banners`, one market at a time, in Arabic and English.
- **Customer app:** a swiped row on the home. No auto-advance.

## Rules worth knowing

- A banner is shown when it is switched on and `startsAt <= now < endsAt` by the server's clock.
- A linked store must be listed for the address, as in `GET /stores`; a linked kind must have at least one such store. The link is checked when it is set, and again at every read.
- Banner pictures are public, like store logos and covers: the upload waits in the private bucket, is checked, then moves to the public one.
- A banner's market cannot change and a removed banner is final; the database refuses both, and the app role cannot delete rows.

## Before this runs on a server

- One migration. It adds a value to the `FilePurpose` enum and a new table; no existing row changes.
- Deploy the API before the new admin console and customer app.

## Known limits

- No paid or promoted placement, and no views or taps are counted (D-073c).
- The customer app reads banners again only on a changed address or pull to refresh.
- The row and the admin page were tested but not seen on a phone.

## Open

D-085 to D-088 in `docs/open-decisions.md`.
