# Session 63 (2026-12-26): push in the mobile apps and for delivery offers

Task T-MOBILE-013, approved by the owner on 2026-12-26. Branch `claude/t-mobile-013-push` from `main` at `62b6381f`. Not merged.

## Built

- `packages/mobile-core` (`lib/push.dart`): Firebase from build settings, registration after sign-in, token refresh, removal at sign-out (finished later when offline), safe parsing of message data, Android channels, notifications while the app is in front.
- Customer app: taps open the order, ticket or notifications list; permission asked once after an order or when opening notifications.
- Courier app: offer push built by the app with the offer's remaining time; taps open the offer, delivery or cash screen; no new permission prompt.
- API worker: `delivery.offered` queues one push per offer to that courier's courier-app devices (`application/offer-push.ts`); the FCM adapter has time to live, collapse key and data-only messages.
- Decisions: [ADR-0051](../adr/0051-mobile-push.md). No migration, no API route change.

## Follow-up: a bad token answered with `invalid-argument`

The parent session saw that live FCM (staging) answers a made-up token with `messaging/invalid-argument`, which kept the token. The same code covers payload errors, so the code alone still keeps it. The adapter now revokes only when the response names the token: a `BadRequest` violation of `message.token`, or the message "The registration token is not a valid FCM registration token". The shape comes from developer reports and was not compared with the staging answer. A refused message is not retried (tested); if the response names nothing, the token stays and later notifications try it once each.

Checked after this change: notification unit 83 passed; `push` and `offer-push` integration 23 passed; eslint, format and types pass.

## Checks

- `pnpm lint`, `pnpm format:check`, types, `rules:check`: pass. OpenAPI export: no difference.
- API unit: 924 passed, 3 skipped. Integration (notification, delivery, courier, realtime, outbox, shutdown and authorization suites): 650 passed, 2 skipped (one of the 22 suites is the live push check, skipped without credentials).
- Flutter: analyze clean; core 96, customer 429 (428 in the full run, plus one test added after it and run with its file), courier 204.

## Not done or not verified

- **No Android build**: `dl.google.com` is refused by this environment's network policy. The Gradle and manifest changes of both apps, and the customer app's `compileSdk 37` and desugaring, have not been built. Build both apps with and without the settings before merging or right after.
- Real delivery through Firebase and behaviour on a phone, including a closed app.
- The official Firebase documentation could not be reached; start-up from build settings was checked in the installed plugin's source only.
- e2e suite, schema drift check, web tests, mobile integration journeys.
- iOS.

## Next

Build both apps with the settings, then try the four checks in the [phone runbook](../runbooks/mobile-apps-on-phone.md#push-notifications-optional). D-160 to D-162 are open.

## After the review

The first Android build, on the staging server, failed: `java.util` does not resolve inside a Gradle Kotlin script. Fixed with an import in both apps; both apps build for Android with the settings, and the courier app without them (built on the staging server, 2026-12-26). The owner approved D-160 and D-161.
