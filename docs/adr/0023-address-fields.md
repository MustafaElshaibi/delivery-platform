# ADR-0023: Typed address fields with per-country rules

**Status:** accepted (session 30, T-GEO-009; Yemen's required fields approved by the owner).

## Decision

- `addresses` gains nullable `country_code`, `region`, `city`, `district`, `street`, `building`, `floor`, `unit`, `postal_code`, `landmark`. `details` stays the description and `courier_notes` the instructions. Existing rows are not rewritten.
- The country is the bound market's country, otherwise the client's `countryCode`; a contradiction is refused (422 `ADDRESS_COUNTRY_MISMATCH`). With neither, no extra rules apply.
- Rules are a typed map in `customers/domain/address-fields.ts`, served by `GET /address-rules/:country`. Yemen requires governorate, city and district (the pin and description are required everywhere) and hides the postal code. Other countries show every field and require none: no statutory or postal rules are invented.
- Rules are checked on create, and on update only when the pin, description, country or a typed field changes, so older addresses can still be renamed or rebound.
- Orders keep one snapshot: `orders.address_details` is the typed fields followed by the description. No order column changes; courier and support views are unchanged.

## Consequences

- An app build without the new form cannot save a Yemeni address.
- Changing a country's rules needs a release until they move to the COUNTRY policy scope (T-CONFIG-005).
- Orders hold no structured address. Reporting by district would need new order columns.
