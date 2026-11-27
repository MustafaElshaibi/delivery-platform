import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

/// Tells the courier about a new offer with a sound and a notification, also when the app is in
/// the background (T-MOBILE-007). Tapping the notification opens the app on the offer.
abstract interface class OfferAlerts {
  /// Asks for permission to show notifications (Android 13+, iOS). Returns whether allowed.
  Future<bool> requestPermission();

  Future<void> showOffer({required String title, required String body});

  /// Removes the offer notification (accepted, declined, expired or taken).
  Future<void> clearOffer();
}

class DeviceOfferAlerts implements OfferAlerts {
  final _plugin = FlutterLocalNotificationsPlugin();
  Future<void>? _ready;

  static const _offerId = 1;
  static const _channelId = 'delivery_offers';

  Future<void> _init() => _ready ??= _plugin
      .initialize(
        settings: const InitializationSettings(
          android: AndroidInitializationSettings('@mipmap/ic_launcher'),
          iOS: DarwinInitializationSettings(
            requestAlertPermission: false,
            requestBadgePermission: false,
            requestSoundPermission: false,
          ),
        ),
      )
      .then((_) {});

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
  Future<void> showOffer({required String title, required String body}) async {
    await _init();
    await _plugin.show(
      id: _offerId,
      title: title,
      body: body,
      notificationDetails: const NotificationDetails(
        android: AndroidNotificationDetails(
          _channelId,
          'Delivery offers',
          channelDescription: 'A new delivery offer to accept or decline',
          importance: Importance.max,
          priority: Priority.high,
          category: AndroidNotificationCategory.call,
          timeoutAfter: 60000,
        ),
        iOS: DarwinNotificationDetails(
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
    await _plugin.cancel(id: _offerId);
  }
}

final offerAlertsProvider = Provider<OfferAlerts>((ref) => DeviceOfferAlerts());
