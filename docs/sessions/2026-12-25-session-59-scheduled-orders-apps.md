# Session 59 (2026-12-25): orders for a later time, the apps (T-ORDER-011 step 4)

Customer and courier apps only. No server, web, API contract or approved rule changed. Branch `claude/t-order-011-scheduled-apps`.

## Built

- **Customer, checkout:** "Now" or "Later" where the store offers it; a day and one-hour window picker; the chosen time, until when cancelling is free and what applies after in the summary. A store closed now can be ordered from for later. Each refusal of the server is explained and leads on, and the cart is kept. Where later times are not offered, checkout is as before.
- **Customer, after placing:** the window on the list, the home card, the order and the receipt; "Scheduled for …" in words; when the store answers by; the cancel button follows `customerCanCancel` and shows its deadline; the two new notification types open the order.
- **Courier:** the window on the offer and on the current delivery, with the advice not to arrive hours early.
- **Shared:** `store_time.dart` in `mobile-core` writes days and hours on the store city's clock, never the phone's zone. "Today" and "tomorrow" are not used.

"Order again" is unchanged (D-115). The apps have no push notifications, so there is no push opening to change.

## Open

- D-150 and D-151 in [`open-decisions.md`](../open-decisions.md).
- `cancellationDeadline` and `acceptanceDeadline` arrive as instants without the store city's local fields. The app takes the city's offset from the window. Across a daylight-saving change that would be an hour off; adding local fields on the server would remove the guess. Yemen has no daylight saving.
- Release order: deploy the server first (the new apps require the new keys), and keep the feature off until the new apps are out. An older app shows the raw word `SCHEDULED`, offers no cancel button for an accepted later order and does not list the two new notification types.

## Checks

On Linux with Flutter 3.50.1:

| Check | Result |
|---|---|
| `dart format` check (the `mobile:format:check` paths) | 264 files, 0 changed |
| `dart analyze` (API client), `flutter analyze --fatal-infos` (mobile-core, customer, courier) | No issues |
| `flutter test` mobile-core / customer / courier | 82 / 379 / 176 passed |
| Time tests with `TZ=Pacific/Auckland` (customer) and `TZ=America/Los_Angeles` (courier, mobile-core) | Passed |
| `eslint .`, `prettier --check .`, `check-protected` | Clean |
| `pnpm mobile:integration` (run as `node scripts/mobile-integration/run.ts`), local API, PostgreSQL, Redis, storage | Passed: customer (7, including the new later-order journey), courier, delivery |

The integration runs used Node 24.24.0, `xvfb`, `gnome-keyring` inside `dbus-run-session`, and a test database whose country `YE` was activated by hand, as the web suites' global set-up does. The nested `pnpm` API build failed here with "Exec format error"; the API was built directly and the runner's call skipped.

Screens were rendered to images in both languages and at large text while building, looked at and corrected. The repository has no golden suite; none was added.

## Not verified

- A real phone, an Android or iOS build, TalkBack and VoiceOver.
- The courier's window against a real later delivery (widget tests only; dispatch waits until near the window).
- A store city with daylight saving.
