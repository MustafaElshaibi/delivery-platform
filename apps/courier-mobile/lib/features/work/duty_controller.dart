import 'dart:async';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/location/duty_keep_alive.dart';
import '../../core/location/location_source.dart';
import '../jobs/offer_alerts.dart';
import '../../core/providers.dart';
import 'courier_repository.dart';

final courierRepositoryProvider = Provider(
  (ref) => CourierRepository(ref.watch(mobileApiProvider)),
);

/// Debug builds only: use [DevelopmentLocationSource] instead of the GPS (a switch on the work
/// screen, shown only in debug builds).
class UseDevelopmentLocation extends Notifier<bool> {
  @override
  bool build() => false;

  void set(bool value) => state = kDebugMode && value;
}

final useDevelopmentLocationProvider =
    NotifierProvider<UseDevelopmentLocation, bool>(UseDevelopmentLocation.new);

final locationSourceProvider = Provider<LocationSource>(
  (ref) => ref.watch(useDevelopmentLocationProvider)
      ? const DevelopmentLocationSource()
      : DeviceLocationSource(keepAlive: ref.watch(dutyKeepAliveProvider)),
);

/// Text for things the app shows outside its screens (the on-duty notification, offer alerts),
/// in the device's language like the app itself: English on English devices, else Arabic.
final deviceStringsProvider = Provider<AppStrings>(
  (ref) => AppStrings.forLocale(PlatformDispatcher.instance.locale),
);

/// How often a position is sent while online. Dispatch ignores positions older than 2 minutes
/// (D-008), so 15 s leaves room for a few failed sends.
final reportIntervalProvider = Provider<Duration>(
  (ref) => const Duration(seconds: 15),
);

/// What the work screen shows.
@immutable
class DutyState {
  const DutyState({
    required this.courier,
    this.busy = false,
    this.lastSentAt,
    this.reportFailing = false,
    this.problem,
    this.notificationsAllowed = true,
  });

  final CourierDto courier;

  /// A go-online or go-offline request is in flight.
  final bool busy;

  /// When the server last accepted a position in this run.
  final DateTime? lastSentAt;

  /// The last periodic send failed (offline, flagged); the next tick tries again.
  final bool reportFailing;

  /// Why the last action failed: a [LocationUnavailable] or an [ApiFailure]; shown once.
  final Object? problem;

  /// False when the courier refused notifications: offers then make no sound in the background.
  final bool notificationsAllowed;

  bool get online => courier.availability == CourierDtoAvailability.available;

  DutyState copyWith({
    CourierDto? courier,
    bool? busy,
    DateTime? lastSentAt,
    bool? reportFailing,
    Object? problem,
    bool clearProblem = false,
    bool? notificationsAllowed,
  }) => DutyState(
    courier: courier ?? this.courier,
    busy: busy ?? this.busy,
    lastSentAt: lastSentAt ?? this.lastSentAt,
    reportFailing: reportFailing ?? this.reportFailing,
    problem: clearProblem ? null : (problem ?? this.problem),
    notificationsAllowed: notificationsAllowed ?? this.notificationsAllowed,
  );
}

/// The courier's duty: availability and position sharing.
///
/// - **Going online** asks for notification permission (offer alerts), gets a location fix
///   (permission, GPS), then sets AVAILABLE and sends that fix at once. Without a location the
///   courier stays offline: being online but invisible to dispatch would be worse than an honest
///   refusal.
/// - **While online** a position goes every [reportIntervalProvider], also in the background while
///   the [DutyKeepAlive] runs (T-MOBILE-007: on Android a foreground service with an ongoing
///   "on duty" notification). It starts when the courier goes online or opens the app while
///   online, and stops when the courier goes offline, signs out or the server says off duty. If it
///   could not start, sharing stops in the background as before.
/// - **On resume** the profile is fetched again (Operations may have changed it, plan §19.4) and
///   sharing restarts if still AVAILABLE.
/// - `COURIER_NOT_ON_DUTY` on a send means the server no longer sees the courier as online:
///   the profile is reloaded and the timer stops.
class DutyController extends AsyncNotifier<DutyState> {
  Timer? _timer;
  bool _foreground = true;
  bool _sending = false;

  CourierRepository get _repo => ref.read(courierRepositoryProvider);
  DutyKeepAlive get _keepAlive => ref.read(dutyKeepAliveProvider);

  @override
  Future<DutyState> build() async {
    final session = ref.watch(sessionStateProvider).value;
    ref.onDispose(_stopTimer);
    if (session is! SignedIn) {
      _stopTimer();
      unawaited(_keepAlive.stop());
      throw const SessionEnded();
    }
    final courier = await _repo.me();
    final next = DutyState(courier: courier);
    _sync(next);
    return next;
  }

  /// Whether the periodic sender runs right now (for tests and the UI).
  bool get sharing => _timer != null;

  Future<void> goOnline() async {
    final current = state.value;
    if (current == null || current.busy) return;
    state = AsyncData(current.copyWith(busy: true, clearProblem: true));
    try {
      final allowed = await ref
          .read(offerAlertsProvider)
          .requestPermission()
          .catchError((Object _) => false);
      final fix = await ref.read(locationSourceProvider).current();
      final courier = await _repo.setAvailable(true);
      var next = current.copyWith(
        courier: courier,
        busy: false,
        clearProblem: true,
        notificationsAllowed: allowed,
      );
      state = AsyncData(next);
      next = await _send(next, fix);
      state = AsyncData(next);
      _sync(next);
    } catch (error) {
      final failure = error is LocationUnavailable
          ? error
          : toApiFailure(error);
      state = AsyncData(current.copyWith(busy: false, problem: failure));
    }
  }

  Future<void> goOffline() async {
    final current = state.value;
    if (current == null || current.busy) return;
    _stopTimer();
    state = AsyncData(current.copyWith(busy: true, clearProblem: true));
    try {
      final courier = await _repo.setAvailable(false);
      await _keepAlive.stop();
      state = AsyncData(
        DutyState(courier: courier, lastSentAt: current.lastSentAt),
      );
    } catch (error) {
      final next = current.copyWith(busy: false, problem: toApiFailure(error));
      state = AsyncData(next);
      _sync(next); // still online on the server: keep sharing
    }
  }

  /// Pull to refresh: the profile again from the server.
  Future<void> reload() async {
    ref.invalidateSelf();
    await future;
  }

  /// Best effort: go offline, then sign out, so dispatch stops offering at once.
  Future<void> signOut() async {
    _stopTimer();
    await _keepAlive.stop();
    if (state.value?.online ?? false) {
      try {
        await _repo.setAvailable(false);
      } on Object {
        // Signing out never waits on the network; the position goes stale within 2 minutes.
      }
    }
    await ref.read(mobileApiProvider).session.signOut();
  }

  /// Called by the work screen on app lifecycle changes.
  Future<void> setForeground(bool foreground) async {
    if (_foreground == foreground) return;
    _foreground = foreground;
    if (!foreground) {
      // On duty: keep sharing in the background while the keep-alive runs.
      if (!(_keepAlive.active && (state.value?.online ?? false))) _stopTimer();
      return;
    }
    // Back in front: what changed while away?
    final current = state.value;
    if (current == null) return;
    try {
      final courier = await _repo.me();
      final next = current.copyWith(courier: courier);
      state = AsyncData(next);
      _sync(next, sendNow: true);
    } catch (_) {
      _sync(current, sendNow: true);
    }
  }

  void _sync(DutyState s, {bool sendNow = false}) {
    if (!s.online) {
      _stopTimer();
      unawaited(_keepAlive.stop());
      return;
    }
    // Android starts a foreground service only while the app is in front.
    if (_foreground && !_keepAlive.active) unawaited(_startKeepAlive());
    if (!_foreground && !_keepAlive.active) {
      _stopTimer();
      return;
    }
    if (_timer == null) {
      _timer = Timer.periodic(ref.read(reportIntervalProvider), (_) => _tick());
      if (sendNow) unawaited(_tick());
    }
  }

  void _stopTimer() {
    _timer?.cancel();
    _timer = null;
  }

  Future<void> _startKeepAlive() async {
    final s = ref.read(deviceStringsProvider).job;
    try {
      await _keepAlive.start(
        title: s.onDutyTitle,
        text: s.onDutyText,
        channelName: s.onDutyChannel,
      );
    } on Object {
      // Without it the app still works in front; sharing pauses in the background.
    }
  }

  Future<void> _tick() async {
    if (_sending) return;
    final current = state.value;
    if (current == null || !current.online) return _stopTimer();
    _sending = true;
    try {
      final fix = await ref.read(locationSourceProvider).current();
      if (_timer == null) return; // stopped while locating
      state = AsyncData(await _send(state.value ?? current, fix));
    } on LocationUnavailable {
      final s = state.value;
      if (s != null) state = AsyncData(s.copyWith(reportFailing: true));
    } on SessionEnded {
      // Nobody listens to the report timer; the session change sends the app to sign-in.
    } finally {
      _sending = false;
    }
  }

  /// Sends one fix and folds the outcome into the state.
  Future<DutyState> _send(DutyState s, LocationFix fix) async {
    try {
      final flag = await _repo.report(fix);
      return flag == null
          ? s.copyWith(lastSentAt: DateTime.now(), reportFailing: false)
          : s.copyWith(reportFailing: true);
    } on ServerRejection catch (e) {
      if (e.code == 'COURIER_NOT_ON_DUTY') {
        _stopTimer();
        unawaited(_keepAlive.stop());
        try {
          return s.copyWith(courier: await _repo.me(), reportFailing: false);
        } catch (_) {
          return s.copyWith(reportFailing: true);
        }
      }
      return s.copyWith(reportFailing: true, problem: e);
    } on SessionEnded {
      _stopTimer();
      rethrow;
    } catch (_) {
      return s.copyWith(reportFailing: true);
    }
  }
}

final dutyProvider = AsyncNotifierProvider<DutyController, DutyState>(
  DutyController.new,
  retry: (_, _) => null,
);
