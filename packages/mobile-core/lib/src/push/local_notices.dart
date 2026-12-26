import 'dart:async';
import 'dart:convert';

import 'package:flutter_local_notifications/flutter_local_notifications.dart';

/// The Android channel of courier offers (kept from T-MOBILE-007) and of everything else.
const offerChannelId = 'delivery_offers';
const generalChannelId = 'general';

/// Channel names, in the language of the apps: English on English devices, else Arabic.
class ChannelNames {
  const ChannelNames._({
    required this.offers,
    required this.offersDescription,
    required this.general,
    required this.generalDescription,
  });

  factory ChannelNames.of(String languageCode) => languageCode == 'en'
      ? const ChannelNames._(
          offers: 'Delivery offers',
          offersDescription: 'A new delivery offer to accept or decline',
          general: 'Updates',
          generalDescription: 'Orders, support and your account',
        )
      : const ChannelNames._(
          offers: 'عروض التوصيل',
          offersDescription: 'عرض توصيل جديد لقبوله أو رفضه',
          general: 'التحديثات',
          generalDescription: 'الطلبات والدعم وحسابك',
        );

  final String offers;
  final String offersDescription;
  final String general;
  final String generalDescription;
}

/// Notifications the app itself puts on screen, and the channels the system's ones use.
abstract interface class SystemNotices {
  /// Creates the channels and reports taps, including the one that started the app.
  Future<void> prepare({
    required String languageCode,
    required bool offers,
    required void Function(Map<String, Object?> data) onTap,
  });

  /// Removes everything this app has on screen (the account signed out).
  Future<void> cancelAll();
}

/// The one user of the plugin in a process: a second `initialize` would drop the tap callback.
class LocalNotices implements SystemNotices {
  LocalNotices._();
  static final instance = LocalNotices._();

  final plugin = FlutterLocalNotificationsPlugin();
  Future<void>? _ready;
  void Function(Map<String, Object?> data)? _onTap;

  Future<void> initialize() => _ready ??= plugin
      .initialize(
        settings: const InitializationSettings(
          android: AndroidInitializationSettings('ic_notification'),
          iOS: DarwinInitializationSettings(
            requestAlertPermission: false,
            requestBadgePermission: false,
            requestSoundPermission: false,
          ),
        ),
        onDidReceiveNotificationResponse: (response) =>
            _tapped(response.payload),
      )
      .then((_) {});

  void _tapped(String? payload) {
    if (payload == null) return;
    try {
      final data = jsonDecode(payload);
      if (data is Map<String, Object?>) _onTap?.call(data);
    } on FormatException {
      // Not one of ours.
    }
  }

  @override
  Future<void> prepare({
    required String languageCode,
    required bool offers,
    required void Function(Map<String, Object?> data) onTap,
  }) async {
    _onTap = onTap;
    await initialize();
    final android = plugin
        .resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin
        >();
    if (android == null) return;
    final names = ChannelNames.of(languageCode);
    await android.createNotificationChannel(
      AndroidNotificationChannel(
        generalChannelId,
        names.general,
        description: names.generalDescription,
      ),
    );
    if (offers) {
      await android.createNotificationChannel(
        AndroidNotificationChannel(
          offerChannelId,
          names.offers,
          description: names.offersDescription,
          importance: Importance.max,
        ),
      );
    }
    final launch = await plugin.getNotificationAppLaunchDetails();
    if (launch?.didNotificationLaunchApp ?? false) {
      _tapped(launch?.notificationResponse?.payload);
    }
  }

  @override
  Future<void> cancelAll() async {
    await initialize();
    await plugin.cancelAll();
  }
}
