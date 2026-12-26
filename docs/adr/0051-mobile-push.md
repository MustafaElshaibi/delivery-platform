# ADR-0051: Push in the mobile apps and for delivery offers

- **Status:** Accepted, T-MOBILE-013 (approved by the owner 2026-12-26). Extends [ADR-0039](0039-push-notifications-and-device-tokens.md).
- **Date:** 2026-12-26

## Context

The server could push since ADR-0039, but no app registered a device token, and a courier learned of a new offer only while the courier app was running. Offers last about 45 seconds.

## Decisions

**Firebase settings come from the build, not from files.** Four `--dart-define` values (`FIREBASE_API_KEY`, `FIREBASE_APP_ID`, `FIREBASE_SENDER_ID`, `FIREBASE_PROJECT_ID`) make the Dart `FirebaseOptions`. Each app's `android/app/build.gradle.kts` also writes them as the string resources that Firebase's own start-up provider reads (`google_api_key`, `google_app_id`, `gcm_defaultSenderId`, `project_id`), so the native default app exists when Android starts the process for a message. No `google-services.json` and no Google services plugin. With any value missing nothing Firebase starts and no permission is asked.

This was checked in the source of the installed `firebase_core` plugin, **not** in the official documentation (it could not be reached) and not on a phone. Release builds of both apps were checked on 2026-12-26: the four resources are present with the settings and absent without them.

**An offer is a data-only message on Android.** FCM's HTTP v1 Android notification has no timeout, so the courier app builds the notification itself, with `timeoutAfter` set to the time the offer has left. iOS tokens get an ordinary alert with the same expiry. The message carries `type` (`DELIVERY_OFFER`), `deliveryId`, `offerId` and `expiresAt`. `expiresAt` is one field more than the task asked for: the app needs it for the timeout, and it says nothing about a person.

**The FCM adapter has no channel option.** Because the offer is data-only, the app chooses its channel (`delivery_offers`, high importance, sound). All other pushes keep their shape and use the channel each app's manifest names (`general`).

**No in-app notification record for an offer.** It is useless after 45 seconds, so there is no row, no `push_deliveries` entry, no migration. The job is queued from `delivery.offered` on the existing `push-delivery` queue, one job per offer. Before each send it checks that the offer is still open; a retry skips devices already reached (kept in the job's data). Outcomes are logged with codes only.

**Sign-out never waits for the network.** The app removes the registration in the background while the old session is still valid, then ends the session, and deletes the local FCM token. Offline, it keeps a "to remove" flag and finishes at the next start or resume. The server already moves a token to whoever registers it.

**Permission.** The customer app asks once, after an order is placed or when notifications are opened. The courier app asks nothing new: going online already requests the same Android permission for the on-duty notification.

## Packages

`firebase_core` 5.3.0, `firebase_messaging` 17.2.0 (official FlutterFire) and `flutter_local_notifications` 23.0.3 (already used by the courier app), in `packages/mobile-core`. Versions in [ADR-0002](0002-toolchain-versions.md).

## Consequences and limits

- Android only. There is no iOS app in the Firebase project.
- With the app closed, a withdrawn offer's notification stays until its timeout. It cannot be removed early.
- A force-stopped app, or a phone maker's battery saver, can lose messages. Push helps the courier but does not replace keeping the app on duty.
- Signed out while offline, the server session and token stay until the phone is online and the app is opened; until then the phone can still show the previous person's pushes (D-160).
- `getToken` and `onTokenRefresh` are deprecated in `firebase_messaging` 17 in favour of installation-id registration. They are kept because the server sends to tokens. Moving over is a follow-up for server and apps together.
