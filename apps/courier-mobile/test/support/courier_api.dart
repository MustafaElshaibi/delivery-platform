import 'dart:convert';

import 'package:dio/dio.dart';

import 'package:dp_courier/app.dart';
import 'package:dp_courier/core/l10n/app_strings.dart';
import 'package:dp_courier/core/location/duty_keep_alive.dart';
import 'package:dp_courier/core/location/location_source.dart';
import 'package:dp_courier/features/jobs/offer_alerts.dart';
import 'package:dp_courier/core/providers.dart';
import 'package:dp_courier/features/jobs/external_apps.dart';
import 'package:dp_courier/features/jobs/job_controller.dart';
import 'package:dp_courier/features/work/duty_controller.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

final ar = AppStrings.forLocale(const Locale('ar'));
final en = AppStrings.forLocale(const Locale('en'));

/// A scripted courier API with the server rules the app relies on: only an APPROVED courier
/// goes AVAILABLE; positions are accepted only while AVAILABLE (`COURIER_NOT_ON_DUTY`).
/// [log] records the calls in order ("location", "PUT true", "POST location", ...).
class CourierApi {
  CourierApi(
    this.backend, {
    this.status = 'APPROVED',
    this.availability = 'OFFLINE',
  }) {
    final o = backend.overrides;
    o['/api/v1/auth/login'] = (_) => loginRefusal == null
        ? reply(200, ok(tokens(1)))
        : reply(403, failure(loginRefusal!));
    o['/api/v1/courier/me'] = (_) {
      log.add('GET me');
      if (meRefusal != null) return reply(403, failure(meRefusal!));
      return reply(200, ok(courier()));
    };
    o['/api/v1/courier/me/availability'] = (r) {
      final available =
          (jsonDecode(r.data as String) as Map)['available'] == true;
      log.add('PUT $available');
      if (available && status != 'APPROVED') {
        return reply(403, failure('COURIER_NOT_APPROVED'));
      }
      availability = available ? 'AVAILABLE' : 'OFFLINE';
      return reply(200, ok(courier()));
    };
    o['/api/v1/courier/me/location'] = (r) {
      log.add('POST location');
      if (availability != 'AVAILABLE') {
        return reply(409, failure('COURIER_NOT_ON_DUTY'));
      }
      positions.add(jsonDecode(r.data as String) as Map<String, Object?>);
      return reply(200, ok({'accepted': true, 'flag': null}));
    };
    _jobs();
    _notifications();
    _nominations();
  }

  final FakeBackend backend;
  String status;
  String availability;
  String? loginRefusal;
  final log = <String>[];
  final positions = <Map<String, Object?>>[];

  /// URIs the app asked another app to open (dialler, maps).
  final opened = <Uri>[];

  int get locationPosts => log.where((e) => e == 'POST location').length;

  // ---- Merchant couriers (T-DELIVERY-011) -------------------------------------------------------

  /// The courier's kind and employer, and the leg of the offer and the delivery.
  String kind = 'PLATFORM';
  String? employerName;
  String leg = 'PLATFORM';

  /// When set, `GET /courier/me` answers 403 with this code (no courier profile).
  String? meRefusal;

  /// Nominations waiting for the signed-in person; answering removes one.
  final nominations = <Map<String, Object?>>[];

  /// When set, listing or answering nominations is refused with this code.
  String? nominationListRefusal;
  String? nominationRefusal;
  final nominationAnswers = <String>[];

  static Map<String, Object?> nomination(
    String id, {
    String merchantName = 'Crater Grill',
    List<String> branches = const [],
  }) => {
    'id': id,
    'merchantId': 'aaaaaaaa-0000-4000-8000-000000000001',
    'merchantName': merchantName,
    'allBranches': branches.isEmpty,
    'branches': [
      for (final b in branches) {'id': 'b-$b', 'name': b},
    ],
    'vehicleType': 'MOTORCYCLE',
    'expiresAt': '2026-12-01T09:00:00.000Z',
    'createdAt': '2026-11-24T09:00:00.000Z',
  };

  void _nominations() {
    final o = backend.overrides;
    o['/api/v1/courier/nominations'] = (_) {
      final refusal = nominationListRefusal;
      if (refusal != null) return reply(500, failure(refusal));
      return reply(200, ok(nominations));
    };
    for (final id in ['n1', 'n2']) {
      for (final answer in ['accept', 'decline']) {
        o['/api/v1/courier/nominations/$id/$answer'] = (_) {
          nominationAnswers.add('$answer $id');
          final refusal = nominationRefusal;
          if (refusal != null) return reply(409, failure(refusal));
          nominations.removeWhere((n) => n['id'] == id);
          return reply(200, ok(answer == 'accept' ? courier() : {'ok': true}));
        };
      }
    }
  }

  // ---- Offers and the active delivery (T-MOBILE-006) -------------------------------------------

  static const offerId = '0f0f0f0f-0000-4000-8000-000000000001';
  static const deliveryId = 'de1de1de-0000-4000-8000-000000000001';

  /// The pending offer, or not. [offerGone] makes accept answer 409 OFFER_NOT_AVAILABLE.
  bool offering = false;
  bool offerGone = false;
  int offerSecondsLeft = 40;

  /// Courier pay on the offer and the delivery (D-011); null for deliveries from before payout rules.
  String? payoutMinor = '60000';

  /// Delivered deliveries the earnings route returns, and the `since` of each request.
  final earned = <Map<String, Object?>>[];
  final earningsSince = <String>[];

  /// D-025: the handover needs the customer's code. [handoverState] as the server reports it;
  /// [customerPin] is what the customer's app shows (the server never sends it here).
  bool pinRequired = false;
  String handoverState = 'ACTIVE';
  int pinAttemptsLeft = 5;
  String customerPin = '042715';

  /// The active delivery's status, or null when there is none.
  String? deliveryStatus;
  String orderStatus = 'PREPARING';

  /// Idempotency keys the server has seen, per route, and the last body of each action.
  final keys = <String, List<String>>{};

  /// Offer and delivery calls in order, apart from [log] (duty: profile, availability, location).
  final jobLog = <String>[];
  final bodies = <String, Map<String, Object?>>{};

  /// When set, the next action is applied but its answer is lost (the network drops).
  bool dropNextAnswer = false;

  /// When set, the next action never reaches the server (no connection).
  bool offlineNext = false;

  Map<String, Object?> offer() => {
    'offerId': offerId,
    'deliveryId': deliveryId,
    'storeName': 'Aden Demo Kitchen',
    'pickup': {'lat': 12.785, 'lng': 45.03},
    'distanceToStoreM': 450,
    'tripDistanceM': 2300,
    'cashToCollectMinor': '170000',
    'currency': 'YER',
    'currencyExponent': 2,
    'payoutMinor': leg == 'STORE' ? null : payoutMinor,
    'leg': leg,
    'employerName': leg == 'STORE' ? employerName : null,
    'expiresAt': '2026-11-27T10:00:45.000Z',
    'secondsLeft': offerSecondsLeft,
  };

  Map<String, Object?> delivery() => {
    'deliveryId': deliveryId,
    'status': deliveryStatus,
    'version': 3,
    'orderStatus': orderStatus,
    'storeName': 'Aden Demo Kitchen',
    'pickup': {'lat': 12.785, 'lng': 45.03},
    'dropoff': {'lat': 12.79, 'lng': 45.035},
    'customer': {
      'name': 'Fatima',
      'phone': '+967771111111',
      'addressLabel': 'Home',
      'addressDetails': 'Crater, near the old market, blue door',
      'courierNotes': 'Call on arrival',
    },
    'items': [
      {'name': 'Zurbian', 'quantity': 2},
    ],
    'cashToCollectMinor': '170000',
    'currency': 'YER',
    'currencyExponent': 2,
    'payoutMinor': leg == 'STORE' ? null : payoutMinor,
    'leg': leg,
    'employerName': leg == 'STORE' ? employerName : null,
    'pinRequired': pinRequired,
    'handover': pinRequired
        ? {'state': handoverState, 'attemptsLeft': pinAttemptsLeft}
        : null,
  };

  static const _moves = {
    'arrived': ('ASSIGNED', 'AT_STORE'),
    'picked-up': ('AT_STORE', 'PICKED_UP'),
    'departed': ('PICKED_UP', 'EN_ROUTE'),
    'delivered': ('EN_ROUTE', 'DELIVERED'),
  };

  // ---- Notifications (T-NOTIFY-001) -------------------------------------------------------------

  /// The courier app's notifications, newest first; read/read-all change them in place.
  final notifications = <Map<String, Object?>>[];
  int get unreadNotifications =>
      notifications.where((n) => n['readAt'] == null).length;

  static Map<String, Object?> notification(
    String id,
    String type, {
    bool read = false,
  }) => {
    'id': id,
    'type': type,
    'data': {'deliveryId': deliveryId},
    'createdAt': '2026-11-28T10:00:00.000Z',
    'readAt': read ? '2026-11-28T10:05:00.000Z' : null,
  };

  void _notifications() {
    final o = backend.overrides;
    o['/api/v1/me/notifications'] = (_) => reply(
      200,
      ok({
        'items': notifications,
        'nextCursor': null,
        'unreadCount': unreadNotifications,
      }),
    );
    o['/api/v1/me/notifications/unread-count'] = (_) =>
        reply(200, ok({'count': unreadNotifications}));
    o['/api/v1/me/notifications/read-all'] = (_) {
      final n = unreadNotifications;
      for (final i in notifications) {
        i['readAt'] ??= '2026-11-28T11:00:00.000Z';
      }
      return reply(200, ok({'updated': n}));
    };
    for (final id in ['n1', 'n2', 'n3']) {
      o['/api/v1/me/notifications/$id/read'] = (_) {
        final n = notifications.firstWhere((i) => i['id'] == id);
        n['readAt'] ??= '2026-11-28T11:00:00.000Z';
        return reply(200, ok(n));
      };
    }
  }

  void _jobs() {
    final o = backend.overrides;
    o['/api/v1/courier/offers/current'] = (_) {
      jobLog.add('GET offer');
      return reply(200, ok(offering ? offer() : null));
    };
    o['/api/v1/courier/offers/$offerId/accept'] = (r) {
      (keys['accept'] ??= []).add(r.headers['Idempotency-Key'] as String);
      jobLog.add('accept');
      offering = false;
      if (offerGone) return reply(409, failure('OFFER_NOT_AVAILABLE'));
      deliveryStatus = 'ASSIGNED';
      return reply(200, ok({'deliveryId': deliveryId}));
    };
    o['/api/v1/courier/offers/$offerId/decline'] = (_) {
      jobLog.add('decline');
      offering = false;
      return reply(200, ok({'status': 'ok'}));
    };
    o['/api/v1/courier/deliveries/current'] = (_) {
      jobLog.add('GET delivery');
      return reply(200, ok(deliveryStatus == null ? null : delivery()));
    };
    o['/api/v1/courier/earnings'] = (r) {
      earningsSince.add(r.queryParameters['since'] as String);
      var total = 0;
      for (final e in earned) {
        total += int.parse((e['payoutMinor'] as String?) ?? '0');
      }
      return reply(
        200,
        ok({
          'since': r.queryParameters['since'],
          'currency': 'YER',
          'currencyExponent': 2,
          'totalMinor': '$total',
          'count': earned.length,
          'deliveries': earned,
          'additionsMinor': '0',
          'additions': <Map<String, Object?>>[],
        }),
      );
    };
    for (final action in [..._moves.keys, 'failed', 'release']) {
      o['/api/v1/courier/deliveries/$deliveryId/$action'] = (r) =>
          _act(action, r);
    }
  }

  ResponseBody _act(String action, RequestOptions r) {
    final body = jsonDecode(r.data as String) as Map<String, Object?>;
    (keys[action] ??= []).add(r.headers['Idempotency-Key'] as String);
    bodies[action] = body;
    jobLog.add(action);
    if (offlineNext) {
      offlineNext = false;
      throw DioException(
        requestOptions: r,
        type: DioExceptionType.connectionError,
      );
    }
    final current = deliveryStatus;
    if (current == null) return reply(404, failure('DELIVERY_NOT_FOUND'));
    final expected = body['expectedStatus'];
    if (expected != null && expected != current) {
      return reply(409, failure('DELIVERY_STATE_CONFLICT'));
    }
    String? next;
    String to;
    if (action == 'release') {
      if (current != 'ASSIGNED' && current != 'AT_STORE') {
        return reply(409, failure('RELEASE_NOT_ALLOWED'));
      }
      to = 'SEARCHING';
    } else if (action == 'failed') {
      if (current != 'PICKED_UP' && current != 'EN_ROUTE') {
        return reply(409, failure('DELIVERY_STATE_CONFLICT'));
      }
      if (body['cause'] == 'CUSTOMER_UNREACHABLE' &&
          ((body['contactAttempts'] as num?) ?? 0) < 2) {
        return reply(422, failure('CONTACT_ATTEMPTS_REQUIRED'));
      }
      to = 'FAILED';
    } else {
      final (from, target) = _moves[action]!;
      if (current != from) {
        return reply(409, failure('DELIVERY_STATE_CONFLICT'));
      }
      if (action == 'picked-up' && orderStatus != 'READY') {
        return reply(409, failure('ORDER_NOT_READY'));
      }
      if (action == 'delivered' &&
          pinRequired &&
          handoverState != 'CONFIRMED') {
        final pin = body['pin'];
        if (pin == null) return reply(422, failure('PIN_REQUIRED'));
        if (pin != customerPin) {
          pinAttemptsLeft--;
          if (pinAttemptsLeft == 0) {
            handoverState = 'LOCKED';
            return reply(409, failure('PIN_LOCKED'));
          }
          return reply(422, failure('PIN_INCORRECT'));
        }
      }
      to = target;
      // DELIVERED is not an active status: the courier has no delivery after it.
      next = target == 'DELIVERED' ? null : target;
    }
    deliveryStatus = next;
    if (dropNextAnswer) {
      dropNextAnswer = false;
      throw DioException(
        requestOptions: r,
        type: DioExceptionType.connectionError,
      );
    }
    return reply(
      200,
      ok({'deliveryId': deliveryId, 'from': current, 'to': to, 'version': 4}),
    );
  }

  Map<String, Object?> courier() => {
    'userId': '9a0e5f3c-1b2d-4c3e-8f40-000000000001',
    'displayName': 'Saleh',
    'phone': '+967771234567',
    'cityId': '5b5b5b5b-1111-4111-8111-000000000001',
    'status': status,
    'availability': availability,
    'vehicleType': 'MOTORCYCLE',
    'statusReason': null,
    'decidedAt': '2026-11-27T09:00:00.000Z',
    'location': null,
    'createdAt': '2026-11-26T09:00:00.000Z',
    'kind': kind,
    'employerMerchantId': kind == 'MERCHANT'
        ? 'aaaaaaaa-0000-4000-8000-000000000001'
        : null,
    'employerName': kind == 'MERCHANT' ? employerName : null,
    'employmentEndedAt': null,
  };
}

/// The on-duty keep-alive without a foreground service: records starts and stops.
class FakeKeepAlive implements DutyKeepAlive {
  /// Starts and stops, in order.
  final log = <String>[];

  /// When set, start throws (no permission for the service, plugin error).
  bool failStart = false;
  bool _active = false;
  String? title;

  @override
  bool get active => _active;

  @override
  LocationFix? get latest => null;

  @override
  Future<void> start({
    required String title,
    required String text,
    required String channelName,
  }) async {
    log.add('keep-alive start');
    if (failStart) throw StateError('no foreground service');
    this.title = title;
    _active = true;
  }

  @override
  Future<void> stop() async {
    if (_active) log.add('keep-alive stop');
    _active = false;
  }
}

/// Offer alerts without notifications: records what would ring.
class FakeAlerts implements OfferAlerts {
  bool allow = true;
  int permissionRequests = 0;
  final shown = <String>[];
  int cleared = 0;

  @override
  Future<bool> requestPermission() async {
    permissionRequests++;
    return allow;
  }

  @override
  Future<void> showOffer({required String title, required String body}) async =>
      shown.add('$title | $body');

  @override
  Future<void> clearOffer() async => cleared++;
}

/// A device location that logs each read and can be switched to fail.
class ScriptedLocation implements LocationSource {
  ScriptedLocation(this.log);

  final List<String> log;
  LocationProblem? problem;

  @override
  Future<LocationFix> current() async {
    log.add('location');
    final p = problem;
    if (p != null) throw LocationUnavailable(p);
    return LocationFix(12.7797, 45.0367, DateTime.now().toUtc());
  }
}

const interval = Duration(seconds: 15);

/// The fakes of the last [launch], for tests that look at the keep-alive, alerts or realtime.
late FakeKeepAlive keepAlive;
late FakeAlerts alerts;
late FakeRealtimeTransport realtime;

Future<(FakeBackend, CourierApi, ScriptedLocation)> launch(
  WidgetTester tester, {
  bool signedIn = true,
  Locale? locale = const Locale('ar'),
  void Function(CourierApi api)? before,
  void Function(FakeKeepAlive keepAlive, FakeAlerts alerts)? device,
  Duration jobPoll = const Duration(hours: 1),
}) async {
  final backend = FakeBackend(refreshDelay: Duration.zero);
  final api = CourierApi(backend);
  before?.call(api);
  keepAlive = FakeKeepAlive();
  realtime = FakeRealtimeTransport();
  alerts = FakeAlerts();
  device?.call(keepAlive, alerts);
  final location = ScriptedLocation(api.log);
  final mobile = MobileApi.create(
    ApiConfig(baseUrl: Uri.parse('http://api.test'), app: ClientApp.courier),
    store: signedIn
        ? MemoryTokenStore(heldSession(1, expiresAt: DateTime.utc(2100)))
        : MemoryTokenStore(),
    adapter: backend,
  );
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        mobileApiProvider.overrideWithValue(mobile),
        locationSourceProvider.overrideWithValue(location),
        reportIntervalProvider.overrideWithValue(interval),
        dutyKeepAliveProvider.overrideWithValue(keepAlive),
        realtimeTransportProvider.overrideWithValue(realtime),
        offerAlertsProvider.overrideWithValue(alerts),
        deviceStringsProvider.overrideWithValue(ar),
        // Polls only when a test asks (pollJobs), so call logs stay deterministic.
        jobPollIntervalProvider.overrideWithValue(jobPoll),
        externalLauncherProvider.overrideWithValue((uri) async {
          api.opened.add(uri);
          return true;
        }),
      ],
      child: CourierApp(locale: locale),
    ),
  );
  await tester.runAsync(mobile.session.restore);
  await settle(tester);
  return (backend, api, location);
}

/// Lets real asynchronous work (Dio) finish and draws the frames it caused. Fake time advances
/// 1.2 s, well under the report interval.
Future<void> settle(WidgetTester tester) async {
  for (var i = 0; i < 8; i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 5)),
    );
    await tester.pump(const Duration(milliseconds: 150));
  }
}

/// Advances fake time by one report interval and lets the send complete.
Future<void> nextTick(WidgetTester tester) async {
  await tester.pump(interval);
  await settle(tester);
}

Future<void> tapText(WidgetTester tester, String text) async {
  await tester.tap(find.text(text));
  await settle(tester);
}

/// What a poll does: the delivery, then an offer when online.
Future<void> pollJobs(WidgetTester tester) async {
  final container = ProviderScope.containerOf(
    tester.element(find.byType(CourierApp)),
  );
  await tester.runAsync(() => container.read(jobProvider.notifier).refresh());
  await settle(tester);
}

/// Scrolls [key] into view and taps it.
Future<void> tapKey(WidgetTester tester, String key) async {
  final finder = find.byKey(Key(key));
  await tester.ensureVisible(finder);
  await tester.pump();
  await tester.tap(finder);
  await settle(tester);
}
