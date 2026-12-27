# Session 71: Insights page for staff

2026-12-27, T-WEB-020, the page and its download. The server part is session 69.

## Built

- Admin console, `/insights` (`insights.read`): figures beside the period before, sales per day, orders by hour, best stores, stores losing orders, products, outcomes and reasons, customers, delivery times, deliveries, couriers.
- Filters: market, city or store, and 7, 30 or 90 days or two dates. They are in the address, so a view can be shared. A store in a list narrows the page to it.
- Every chart has its numbers as a table behind "Show the numbers".
- `GET /admin/insights/document` and `/file`: the report service of session 68 prints the same figures as Excel, Word or PDF; each download is audited.
- `days` in the query of the insights routes, so that "30 days" ends today on the market's clock and not on the reader's.
- `GET /admin/choices/cities` for the city list.
- The column chart's style moved to the design system, because both consoles use it.

## Fixed on the way

- In Arabic, the period of every report read from its last day to its first. A text that begins with a date now says that it runs from right to left.
- In PDF files, the line at the top of later pages ran through the title.

## Left

- T-WEB-021, the admin functions without a screen.
- D-171: who may see these figures.

## Checks

See the pull request. The page was looked at in a browser with 2,600 made-up orders, in both languages and at phone width, and the Arabic PDF page by page.

## Not checked

- A real phone, Microsoft Office, and a large real database.
