# Session 68: add any country (2026-12-27)

The owner wants to add places in every country already in the system, and to add any other country, not only Aden (D-167).

## What was in the way

- The API could add a country, but the console had no form for it.
- Only eight currencies were stored, so a market in most other countries was impossible.
- The console suggested `Asia/Aden` for every city and `YER` for every market.

## Built (T-GEO-013)

- **Add a country** on the Geography page: every country, with names and dialling code filled in. Names can be changed.
- All 155 ISO 4217 currencies in use, migration `20270221100000_iso_currencies` (adds rows only, existing ones stay as they are). Digits come from ISO 4217 list one.
- The currency is chosen from a list, and the form shows what the cash rounding means in it: 100 is 1.00 SAR but 0.100 KWD.
- Time zones follow the country. 18 names the runtime still gives (for example `Asia/Calcutta`) are not known to PostgreSQL; they are replaced by today's names, and a test checks every zone.
- `GET /admin/geo/choices`.

Activation rules are unchanged: everything starts inactive, and the readiness checks still apply. Steps: [maps.md](../maps.md), section 4a.

## Checks

- Lint, format, types, rules, docs coverage, OpenAPI lint and export: clean.
- API: 935 unit (3 skipped), 18 e2e, 1,927 integration (2 skipped), on fresh databases.
- Web unit: admin 168, merchant 85. Mobile: customer 432, courier 212; all analyse clean.
- Browser: all 48 admin console journeys. The merchant portal journeys were not run again, as nothing they use changed.

## Known limits

- The apps are in Arabic and English only.
- Only Yemen has its own address rules; other countries show every address field and require none.
- Phone fields in the apps start at Yemen (+967); the customer can choose any country.
- A name typed wrongly can be corrected through the API, not yet in the console.
- Payment providers, SMS and tax rules of a new country are not checked by this.
