# Session 67: business figures for staff, API

2026-12-27, T-WEB-020, the server part. The page waits for pull request 63, which changes the same console pages.

## Built

- Module `insights`: `GET /admin/insights/sales` and `/delivery`. It owns no table: ordering, delivery and reviews count their own rows, and it settles the market, branches and days.
- The merchant's sales page now uses the same queries (`ordering/application/sales-queries.ts`), so staff and stores cannot see different figures for the same thing. Its answers are unchanged.
- Permission `insights.read`: Operations, Finance, super admin (D-171).
- Indexes `orders(market_id, placed_at)` and `deliveries(market_id, created_at)`.

## Choices

- Times are the median and what nine of ten stayed within. An average hides the slow deliveries.
- New and returning customers are counted within the selection: new to a branch when a branch is chosen.
- One market at a time, because its amounts share a currency.
- At most 92 days, so that with the period before no more than half a year of orders is read.

## Left

- The Insights page and its download. The download should use the Excel, Word and PDF files of pull request 63.
- Then T-WEB-021, the admin functions without a screen.

## Checks

- Lint, format, types, rules, docs coverage, OpenAPI lint and export, schema drift: clean.
- API: 928 unit (3 skipped), 18 e2e. `insights` 9, `store-sales` 7 and the authorization suites 595 passed; the full integration run had not finished at this commit.
- Merchant portal: the reviews journey, which opens the Sales page.
- Mobile: both apps analyse clean with the regenerated client; their tests had not finished at this commit.

## Not checked

- A real, large database. With 40,000 made-up orders, 80 stores and 60 couriers in one market: a month took 0.6 s for sales and 0.4 s for delivery, 92 days 1.5 s and 1.5 s.
