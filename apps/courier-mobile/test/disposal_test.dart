import 'dart:async';

import 'package:dio/dio.dart';
import 'package:dp_courier/core/location/duty_keep_alive.dart';
import 'package:dp_courier/core/location/location_source.dart';
import 'package:dp_courier/core/providers.dart';
import 'package:dp_courier/features/jobs/job_controller.dart';
import 'package:dp_courier/features/jobs/job_repository.dart';
import 'package:dp_courier/features/jobs/offer_alerts.dart';
import 'package:dp_courier/features/work/duty_controller.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support/courier_api.dart';

/// A controller can be rebuilt or disposed while it waits (the report timer, a button, the
/// app closing). What is left of the old work must not write, use `ref`, or leave a timer or
/// the on-duty service behind. An error nobody handles fails these tests by itself.
class Gate {
  final _reached = Completer<void>();
  final _release = Completer<void>();

  Future<void> get reached => _reached.future;

  Future<void> pass() {
    if (!_reached.isCompleted) _reached.complete();
    return _release.future;
  }

  void open() => _release.complete();
}

class GatedLocation implements LocationSource {
  Gate? gate;

  @override
  Future<LocationFix> current() async {
    await gate?.pass();
    return LocationFix(12.7797, 45.0367, DateTime.now().toUtc());
  }
}

void main() {
  const availability = '/api/v1/courier/me/availability';
  const position = '/api/v1/courier/me/location';
  const delivered =
      '/api/v1/courier/deliveries/${CourierApi.deliveryId}/delivered';

  late FakeBackend backend;
  late CourierApi api;
  late GatedLocation location;
  late FakeKeepAlive keepAlive;
  late MobileApi mobile;
  late ProviderContainer container;

  Future<void> wait() =>
      Future<void>.delayed(const Duration(milliseconds: 100));

  /// Holds the answer of [path] until the gate opens.
  Gate hold(String path) {
    final gate = Gate();
    final answer = backend.overrides[path]!;
    backend.overrides[path] = (RequestOptions o) async {
      await gate.pass();
      return answer(o);
    };
    return gate;
  }

  /// Like [hold], but the server has already answered; only the answer is slow.
  Gate holdAnswer(String path) {
    final gate = Gate();
    final answer = backend.overrides[path]!;
    backend.overrides[path] = (RequestOptions o) async {
      final response = await answer(o);
      await gate.pass();
      return response;
    };
    return gate;
  }

  Future<DutyController> duty({bool online = false, String? delivery}) async {
    backend = FakeBackend(refreshDelay: Duration.zero);
    api = CourierApi(backend, availability: online ? 'AVAILABLE' : 'OFFLINE')
      ..deliveryStatus = delivery;
    location = GatedLocation();
    keepAlive = FakeKeepAlive();
    mobile = MobileApi.create(
      ApiConfig(baseUrl: Uri.parse('http://api.test'), app: ClientApp.courier),
      store: MemoryTokenStore(heldSession(1, expiresAt: DateTime.utc(2100))),
      adapter: backend,
    );
    await mobile.session.restore();
    container = ProviderContainer(
      overrides: [
        mobileApiProvider.overrideWithValue(mobile),
        locationSourceProvider.overrideWithValue(location),
        dutyKeepAliveProvider.overrideWithValue(keepAlive),
        offerAlertsProvider.overrideWithValue(FakeAlerts()),
        realtimeTransportProvider.overrideWithValue(FakeRealtimeTransport()),
        deviceStringsProvider.overrideWithValue(ar),
        reportIntervalProvider.overrideWithValue(
          const Duration(milliseconds: 20),
        ),
        jobPollIntervalProvider.overrideWithValue(const Duration(hours: 1)),
      ],
    );
    addTearDown(container.dispose);
    container.listen(sessionStateProvider, (_, _) {});
    await container.read(sessionStateProvider.future);
    container.listen(dutyProvider, (_, _) {});
    await container.read(dutyProvider.future);
    return container.read(dutyProvider.notifier);
  }

  group('the report timer', () {
    test('disposed while sending a position', () async {
      await duty(online: true);
      final gate = hold(position);
      await gate.reached;

      container.dispose();
      gate.open();
      await wait();

      expect(keepAlive.active, isFalse);
    });

    test('disposed while locating', () async {
      await duty(online: true);
      final gate = location.gate = Gate();
      await gate.reached;
      final sent = api.locationPosts;

      container.dispose();
      gate.open();
      await wait();

      expect(api.locationPosts, sent);
      expect(keepAlive.active, isFalse);
    });

    test('a report under way does not put the courier back online', () async {
      final controller = await duty(online: true);
      final gate = holdAnswer(position);
      await gate.reached;

      await controller.goOffline();
      gate.open();
      await wait();

      expect(container.read(dutyProvider).value!.online, isFalse);
      expect(controller.sharing, isFalse);
    });

    test('taken off duty while the profile reloads', () async {
      await duty(online: true);
      final gate = hold(position);
      await gate.reached;
      api.availability = 'OFFLINE';

      container.invalidate(dutyProvider);
      await container.read(dutyProvider.future);
      gate.open();
      await wait();

      expect(container.read(dutyProvider).value!.online, isFalse);
      expect(keepAlive.active, isFalse);
    });
  });

  group('going online or offline', () {
    test('disposed while locating: nothing is sent', () async {
      final controller = await duty();
      final gate = location.gate = Gate();
      final going = controller.goOnline();
      await gate.reached;

      container.dispose();
      gate.open();
      await going;

      expect(api.log, isNot(contains('PUT true')));
    });

    test('disposed while the server is asked: no service', () async {
      final controller = await duty();
      final gate = hold(availability);
      final going = controller.goOnline();
      await gate.reached;

      container.dispose();
      gate.open();
      await going;
      await wait();

      expect(keepAlive.active, isFalse);
      expect(api.locationPosts, 0);
    });

    test('disposed while going offline: the service stops', () async {
      final controller = await duty(online: true);
      final gate = hold(availability);
      final going = controller.goOffline();
      await gate.reached;

      container.dispose();
      gate.open();
      await going;
      await wait();

      expect(keepAlive.active, isFalse);
    });

    test('reloaded while going online: shows online', () async {
      final controller = await duty();
      final gate = hold(availability);
      final going = controller.goOnline();
      await gate.reached;

      container.invalidate(dutyProvider);
      await container.read(dutyProvider.future);
      gate.open();
      await going;
      await wait();

      final state = await container.read(dutyProvider.future);
      expect(state.online, isTrue);
      expect(state.busy, isFalse);
      expect(controller.sharing, isTrue);
    });

    test('reloaded before a refusal: still says why', () async {
      final controller = await duty();
      api.status = 'SUSPENDED';
      final gate = hold(availability);
      final going = controller.goOnline();
      await gate.reached;

      container.invalidate(dutyProvider);
      await container.read(dutyProvider.future);
      gate.open();
      await going;
      await wait();

      final state = await container.read(dutyProvider.future);
      expect(state.problem, isA<ServerRejection>());
    });
  });

  group('a delivery action', () {
    Future<(JobController, Future<bool>, Gate)> confirming() async {
      await duty(online: true, delivery: 'EN_ROUTE');
      container.listen(jobProvider, (_, _) {});
      await container.read(jobProvider.future);
      final job = container.read(jobProvider.notifier);
      final gate = hold(delivered);
      final done = job.act(
        DeliveryAction.delivered,
        const ActionInput(collectedMinor: '170000'),
      );
      await gate.reached;
      return (job, done, gate);
    }

    test('disposed while the server is asked', () async {
      final (_, done, gate) = await confirming();

      container.dispose();
      gate.open();

      expect(await done, isTrue);
    });

    test('rebuilt meanwhile: the confirmation shows', () async {
      final (_, done, gate) = await confirming();

      // Going off duty rebuilds the job.
      await container.read(dutyProvider.notifier).goOffline();
      await container.read(jobProvider.future);
      gate.open();
      expect(await done, isTrue);
      await wait();

      final state = await container.read(jobProvider.future);
      expect(state.notice, JobNotice.delivered);
      expect(state.delivery, isNull);
    });

    test('invalidated, not yet rebuilt: it still shows', () async {
      final (_, done, gate) = await confirming();

      container.invalidate(jobProvider);
      gate.open();
      expect(await done, isTrue);
      await wait();

      final state = await container.read(jobProvider.future);
      expect(state.notice, JobNotice.delivered);
    });

    test(
      'a refresh from before it does not take the confirmation off',
      () async {
        await duty(online: true, delivery: 'EN_ROUTE');
        container.listen(jobProvider, (_, _) {});
        await container.read(jobProvider.future);
        final job = container.read(jobProvider.notifier);
        const current = '/api/v1/courier/deliveries/current';
        final answer = backend.overrides[current]!;
        final slow = hold(current);
        final refreshing = job.refresh();
        await slow.reached;
        backend.overrides[current] = answer; // only that one request is slow

        expect(
          await job.act(
            DeliveryAction.delivered,
            const ActionInput(collectedMinor: '170000'),
          ),
          isTrue,
        );
        slow.open();
        await refreshing;

        final state = container.read(jobProvider).value!;
        expect(state.notice, JobNotice.delivered);
        expect(state.delivery, isNull);
      },
    );
  });
}
