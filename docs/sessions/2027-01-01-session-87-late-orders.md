# Session 87: courier due time and late order alerts

2027-01-01, T-ORDER-019, D-175. The owner asked for the courier due time and late order alerts.

## Built

- **Courier:** the offer and the current delivery say when the customer expects the order, and in the waiting tone when that time has passed. The field is optional, so the app and the API can be released apart.
- **Staff:** `GET /admin/orders/late` lists the open orders past their latest arrival time, the most late first. The database clock decides, by the same rule as the order page. The console shows them on the Orders page, on the overview and in the menu count. Nothing is shown when there are none.
- Alerts are inside the console only: no SMS, email or push.
- Nothing happens to a late order by itself.
- **No migration:** the query starts from the open orders through `orders_status_acceptance_deadline_idx`. With 100,000 ended orders added in a rolled-back transaction, `EXPLAIN` read only the open ones.

## Open

- Not seen on a real phone.
- Release the API before the admin console: the console asks for the new list.

## Checks

- API: 1041 unit tests, 18 end-to-end, all 139 integration files, one process each. An earlier run of 11 files in parallel on one database had one failed count in `staff-overview`; the files are meant to run one at a time there.
- Schema drift, OpenAPI lint, ESLint, Prettier, types, docs coverage and protected files: clean.
- Courier app: 230 tests, analyze clean. Admin console: 219 unit tests and 60 browser tests. Merchant portal: 23 browser tests.
- Pictures of the courier's offer and delivery, in time and late, and of the admin list in Arabic on a desktop and a phone screen were looked at.
