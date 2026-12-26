import 'dart:ui' show DartPluginRegistrant, PlatformDispatcher;

import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/push.dart';
import 'package:firebase_messaging/firebase_messaging.dart';

import '../../core/l10n/app_strings.dart';
import 'offer_alerts.dart';

/// Runs in its own isolate, also when the app is closed, for the data-only offer push
/// (T-MOBILE-013). The text comes from the app: the push carries ids and the closing time only.
@pragma('vm:entry-point')
Future<void> offerPushInBackground(RemoteMessage message) async {
  DartPluginRegistrant.ensureInitialized();
  await showOfferPush(
    message.data,
    sentAt: message.sentTime,
    registration: SecureValueStore(PushStores.registrationKey('courier')),
    alerts: DeviceOfferAlerts(),
    strings: AppStrings.forLocale(PlatformDispatcher.instance.locale),
  );
}

/// Shows a new offer's notification. Nothing when the data is not a live offer, or when no
/// signed-in account has this device registered (a push meant for whoever signed out).
Future<void> showOfferPush(
  Map<String, Object?> data, {
  required DateTime? sentAt,
  required ValueStore registration,
  required OfferAlerts alerts,
  required AppStrings strings,
  DateTime Function() now = DateTime.now,
}) async {
  final offer = OfferPush.parse(data, sentAt: sentAt, now: now);
  if (offer == null || await registration.read() == null) return;
  await alerts.showPushedOffer(
    offerId: offer.offerId,
    title: strings.job.offerAlertTitle,
    body: strings.job.offerPushBody,
    lifetime: offer.lifetime,
  );
}
