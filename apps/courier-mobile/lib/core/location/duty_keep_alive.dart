import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';

import 'location_source.dart';

/// Keeps the courier app working while on duty with the screen off or another app in front
/// (T-MOBILE-007): position sharing and offer checks continue, so an offer is not missed.
///
/// On Android an open location stream runs under the location plugin's foreground service, with
/// an ongoing "on duty" notification and a wake lock; the process stays alive and the app's
/// timers keep running. On iOS the stream uses background location updates (configured, not yet
/// verified on a device). Android only allows starting it while the app is in front, so it starts
/// when the courier goes online or opens the app while online.
abstract interface class DutyKeepAlive {
  /// Whether it is running; while it runs, the duty and job timers continue in the background.
  bool get active;

  /// The newest position the stream delivered, if any.
  LocationFix? get latest;

  Future<void> start({
    required String title,
    required String text,
    required String channelName,
  });

  Future<void> stop();
}

class DeviceDutyKeepAlive implements DutyKeepAlive {
  StreamSubscription<Position>? _subscription;
  LocationFix? _latest;

  @override
  bool get active => _subscription != null;

  @override
  LocationFix? get latest => _latest;

  @override
  Future<void> start({
    required String title,
    required String text,
    required String channelName,
  }) async {
    if (_subscription != null) return;
    final LocationSettings settings = switch (defaultTargetPlatform) {
      TargetPlatform.android => AndroidSettings(
        accuracy: LocationAccuracy.high,
        distanceFilter: 0,
        intervalDuration: const Duration(seconds: 10),
        foregroundNotificationConfig: ForegroundNotificationConfig(
          notificationTitle: title,
          notificationText: text,
          notificationChannelName: channelName,
          notificationIcon: const AndroidResource(name: 'ic_notification'),
          setOngoing: true,
          enableWakeLock: true,
        ),
      ),
      TargetPlatform.iOS => AppleSettings(
        accuracy: LocationAccuracy.high,
        distanceFilter: 0,
        activityType: ActivityType.otherNavigation,
        pauseLocationUpdatesAutomatically: false,
        showBackgroundLocationIndicator: true,
        allowBackgroundLocationUpdates: true,
      ),
      _ => const LocationSettings(
        accuracy: LocationAccuracy.high,
        distanceFilter: 0,
      ),
    };
    _subscription = Geolocator.getPositionStream(locationSettings: settings)
        .listen(
          (p) => _latest = LocationFix(
            p.latitude,
            p.longitude,
            p.timestamp.toUtc(),
          ),
          // A lost fix is not fatal: the periodic sender reports the problem.
          onError: (Object _) {},
        );
  }

  @override
  Future<void> stop() async {
    final subscription = _subscription;
    _subscription = null;
    _latest = null;
    await subscription?.cancel();
  }
}

final dutyKeepAliveProvider = Provider<DutyKeepAlive>(
  (ref) => DeviceDutyKeepAlive(),
);
