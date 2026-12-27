# Session 71: Insights page for staff (2026-12-27)

The owner asked whether the insights screens for the admin dashboard exist. Only the API did (session 69); this session built the page and the download (T-WEB-020).

## Built

- **Page** `/insights`, first in the menu after the overview, for `insights.read`. Choices: market, city (only where the market has several), branch, and today, 7, 30, 90 days or dates. All of it is in the address, so Back and a shared link find the same figures.
- **Sales and orders:** sales, delivered orders, average order and lost orders beside the period before; sales per day; orders by hour; best-selling branches and products; branches that lose the most orders; why orders were not completed; new and returning customers. A branch's name narrows the page to it.
- **Delivery and couriers:** deliveries, failures, no courier in time, accepted offers; how long each part takes (half, and nine of ten); couriers, with ratings only for staff who may read reviews.
- **Download:** two more reports, `insights-sales` and `insights-delivery`, through the report files of T-SETTLEMENT-010, so they follow the design staff set.
- **`days`** on the insights routes: the server counts the days on the market's clock. The browser cannot, because it does not know that clock before the first answer.

## Choices made

- The city list comes from the policy pages' list, because Finance may not read the geography list.
- The column chart is copied from the merchant portal, as the consoles do with other components; its styles moved to the design system.
- Accepted offers show no "better or worse" percentage: a percentage of a percentage misleads.

## Open

- D-171: who among the staff sees these figures. Built as recommended: not Support.
- The rest of T-WEB-021: a branch's delivery and inventory mode, removing a merchant's team member, file storage status.

## Checks

- Lint, format, types, rules, OpenAPI: clean. Unit tests: API 960 (3 skipped), admin console 205, merchant portal 85. API end to end: 18.
- Integration: all 129 files, 1,982 tests (2 skipped).
- Browser: all 52 admin console and all 18 merchant portal journeys.
- Mobile: client generated again, analysis clean, 747 tests.
- Looked at by eye in English on a computer and in Arabic on a phone's width.
