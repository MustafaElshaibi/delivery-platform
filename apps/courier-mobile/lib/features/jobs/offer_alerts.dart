import 'dart:convert';

import 'package:dp_mobile_core/push.dart';
import 'package:flutter/foundation.dart' show PlatformDispatcher;
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

/// Tells the courier about a new offer with a sound and a notification, also when the app is in
/// the background (T-MOBILE-007). Tapping the notification opens the app on the offer.
abstract interface class OfferAlerts {
  /// Asks for permission to show notifications (Android 13+, iOS). Returns whether allowed.
  Future<bool> requestPermission();

  /// The app's own alert, with what it knows about the offer. It takes the place of the
  /// push's notification of the same offer without ringing again.
  Future<void> showOffer({
    required String offerId,
    required String title,
    required String body,
  });

  /// The alert of an offer that arrived by push while the app was not in front (T-MOBILE-013):
  /// Android removes it after [lifetime]. Nothing happens when the offer is already shown.
  Future<void> showPushedOffer({
    required String offerId,
    required String title,
    required String body,
    required Duration lifetime,
  });

  /// Removes the offer notification (accepted, declined, expired or taken).
  Future<void> clearOffer();
}

class DeviceOfferAlerts implements OfferAlerts {
  FlutterLocalNotificationsPlugin get _plugin => LocalNotices.instance.plugin;

  Future<void> _init() => LocalNotices.instance.initialize();

  @override
  Future<bool> requestPermission() async {
    await _init();
    final android = _plugin
        .resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin
        >();
    if (android != null) {
      return await android.requestNotificationsPermission() ?? false;
    }
    final ios = _plugin
        .resolvePlatformSpecificImplementation<
          IOSFlutterLocalNotificationsPlugin
        >();
    if (ios != null) {
      return await ios.requestPermissions(alert: true, sound: true) ?? false;
    }
    return true;
  }

  @override
  Future<void> showOffer({
    required String offerId,
    required String title,
    required String body,
  }) => _show(offerId, title, body, const Duration(minutes: 1));

  @override
  Future<void> showPushedOffer({
    required String offerId,
    required String title,
    required String body,
    required Duration lifetime,
  }) async {
    await _init();
    final id = offerNotificationId(offerId);
    final android = _plugin
        .resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin
        >();
    // The app's own alert says more: leave it.
    final shown = await android?.getActiveNotifications() ?? const [];
    if (shown.any((n) => n.id == id)) return;
    await _show(offerId, title, body, lifetime);
  }

  Future<void> _show(
    String offerId,
    String title,
    String body,
    Duration lifetime,
  ) async {
    await _init();
    final names = ChannelNames.of(
      PlatformDispatcher.instance.locale.languageCode,
    );
    await _plugin.show(
      id: offerNotificationId(offerId),
      title: title,
      body: body,
      payload: jsonEncode({'type': offerPushType, 'offerId': offerId}),
      notificationDetails: NotificationDetails(
        android: AndroidNotificationDetails(
          offerChannelId,
          names.offers,
          channelDescription: names.offersDescription,
          importance: Importance.max,
          priority: Priority.high,
          category: AndroidNotificationCategory.call,
          onlyAlertOnce: true,
          timeoutAfter: lifetime.inMilliseconds,
        ),
        iOS: const DarwinNotificationDetails(
          presentAlert: true,
          presentSound: true,
          interruptionLevel: InterruptionLevel.timeSensitive,
        ),
      ),
    );
  }

  @override
  Future<void> clearOffer() async {
    await _init();
    final android = _plugin
        .resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin
        >();
    if (android == null) return _plugin.cancelAll();
    // Also the one a push put there, possibly from another isolate.
    for (final n in await android.getActiveNotifications()) {
      final id = n.id;
      if (id != null && n.channelId == offerChannelId) {
        await _plugin.cancel(id: id, tag: n.tag);
      }
    }
  }
}

final offerAlertsProvider = Provider<OfferAlerts>((ref) => DeviceOfferAlerts());
