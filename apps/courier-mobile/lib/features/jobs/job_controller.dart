import 'dart:async';

import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/location/duty_keep_alive.dart';
import '../../core/providers.dart';
import '../work/duty_controller.dart';
import 'cash_block.dart';
import 'job_repository.dart';
import 'offer_alerts.dart';

final jobRepositoryProvider = Provider(
  (ref) => JobRepository(ref.watch(mobileApiProvider)),
);

/// How often the app asks for an offer or the delivery's state while online and in front. There
/// is no push yet (T-RT-001/002); offers live 45 s by default (`dispatch.timing`), so 5 s leaves
/// most of an offer's time to answer it.
final jobPollIntervalProvider = Provider<Duration>(
  (ref) => const Duration(seconds: 5),
);

/// While the live connection is up, polling only guards against a missed event.
final jobLivePollIntervalProvider = Provider<Duration>(
  (ref) => const Duration(seconds: 15),
);

/// Live events that can change what the courier sees (an offer, an assignment, a step, or the
/// order behind the delivery being cancelled).
const _jobEvents = {
  'delivery.offer_created',
  'delivery.assigned',
  'delivery.status_changed',
  'order.status_changed',
  'delivery.messages_changed',
};

/// An outcome to tell the courier once.
enum JobNotice {
  delivered,
  failureReported,
  released,
  deliveryChanged,
  offerGone,
}

@immutable
class JobState {
  const JobState({
    this.offer,
    this.offerClock,
    this.delivery,
    this.busy = false,
    this.problem,
    this.notice,
  });

  /// The pending offer, when there is no active delivery.
  final Offer? offer;

  /// Started when [offer] was fetched: the countdown is the server's `secondsLeft` minus this,
  /// so a wrong device clock cannot mislead the courier.
  final Stopwatch? offerClock;

  final ActiveDelivery? delivery;

  /// An accept, decline or delivery action is in flight.
  final bool busy;

  /// Why the last action failed (an [ApiFailure]); shown until the next action.
  final Object? problem;
  final JobNotice? notice;

  int get offerSecondsLeft {
    final o = offer;
    if (o == null) return 0;
    final left = o.secondsLeft.floor() - (offerClock?.elapsed.inSeconds ?? 0);
    return left < 0 ? 0 : left;
  }
}

/// Offers and the active delivery (T-MOBILE-006).
///
/// - **Polling** while in front: the active delivery first (support can also assign one), then an
///   offer when online and free. Push replaces this with T-RT-001/002.
/// - **Every action sends the status the app showed** (`expectedStatus`) and keeps one
///   Idempotency-Key per tap until it succeeds, so a retry after a lost response is never applied
///   twice and a delivery that moved on answers 409 instead of jumping a step.
/// - **After a network failure** the next action first fetches the current delivery and acts
///   only if it still shows the same state (plan §21.2 #10); otherwise the courier sees the new
///   state and decides again. The same happens when the app comes back to the front.
class JobController extends AsyncNotifier<JobState> {
  Timer? _timer;
  bool _foreground = true;
  bool _polling = false;
  bool _resync = false;
  bool _refreshing = false;
  bool _refreshAgain = false;

  /// Poll ticks since the last successful load (counts timer ticks, so tests drive it).
  int _ticksSinceRefresh = 0;

  /// Moves on whenever the build in use ends: rebuild (signed out, on or off duty),
  /// invalidation or disposal. Work that began before an await compares it.
  int _generation = 0;

  /// Moves on when an action starts and when it ends: a refresh that was under way across
  /// either holds an older picture, and would take the action's outcome off the screen.
  int _revision = 0;

  /// The outcome of an action whose build ended while it ran, for the next build to show.
  ({String? session, JobNotice? notice, Object? problem})? _carried;
  final _acceptKeys = <String, String>{};
  final _actionKeys = <String, String>{};

  JobRepository get _repo => ref.read(jobRepositoryProvider);

  bool get _online => ref.read(dutyProvider).value?.online ?? false;
  String? get _sessionId => switch (ref.read(sessionStateProvider).value) {
    SignedIn(:final sessionId) => sessionId,
    _ => null,
  };
  OfferAlerts get _alerts => ref.read(offerAlertsProvider);

  /// On duty in the background: the keep-alive runs, so checks continue (T-MOBILE-007).
  bool get _onDutyInBackground =>
      _online && ref.read(dutyKeepAliveProvider).active;

  Future<void> _alert(Offer offer) async {
    final s = ref.read(deviceStringsProvider).job;
    final cash = formatMoney(
      offer.cashToCollectMinor,
      exponent: offer.currencyExponent,
      currency: offer.currency,
    );
    try {
      await _alerts.showOffer(
        offerId: offer.offerId,
        title: s.offerAlertTitle,
        body:
            isPaidOnline(
              offer.paymentMethod?.toJson(),
              offer.cashToCollectMinor,
            )
            ? s.offerAlertPaid(offer.storeName)
            : s.offerAlertBody(offer.storeName, cash),
      );
    } on Object {
      // The offer card still shows it; an alert that fails must not break the flow.
    }
  }

  @override
  Future<JobState> build() async {
    final session = ref.watch(sessionStateProvider).value;
    // Rebuild when the courier goes online or offline.
    ref.watch(dutyProvider.select((d) => d.value?.online ?? false));
    ref.onDispose(() {
      _generation++;
      _stop();
    });
    // A new offer rings and shows a notification (heard in the background too); an offer that is
    // gone (accepted, declined, expired, taken) takes its notification with it.
    listenSelf((previous, next) {
      final before = previous?.value?.offer?.offerId;
      final offer = next.value?.offer;
      if (offer != null && offer.offerId != before) {
        unawaited(_alert(offer));
      } else if (offer == null && before != null) {
        unawaited(_alerts.clearOffer().catchError((Object _) {}));
      }
    });
    if (session is! SignedIn) {
      _stop();
      throw const SessionEnded();
    }
    // Live updates: an event refetches at once; a (re)connect resyncs over REST (plan §19.4).
    final realtime = ref.watch(realtimeProvider);
    if (realtime != null) {
      final events = realtime.messages.listen((m) {
        // A notification for this app is about the delivery too (a manual assignment, a
        // handover support confirmed), so it refetches as well.
        final ownNotification =
            m.event == 'notification.created' &&
            m.payload['app'] == 'COURIER_APP';
        if (_jobEvents.contains(m.event) || ownNotification) {
          unawaited(_refreshUnlessBusy());
        }
      });
      final statuses = realtime.statuses.listen((s) {
        if (s == RealtimeStatus.live) unawaited(_refreshUnlessBusy());
      });
      ref.onDispose(() {
        unawaited(events.cancel());
        unawaited(statuses.cancel());
      });
    }
    final generation = _generation;
    final held = _carried;
    final carried = held != null && held.session == session.sessionId
        ? held
        : null;
    JobState next;
    try {
      next = await _load(JobState(notice: carried?.notice));
    } catch (error) {
      if (carried == null) rethrow;
      // Offline now: still say what happened.
      _resync = true;
      next = JobState(problem: toApiFailure(error), notice: carried.notice);
    }
    if (generation != _generation) return next;
    if (identical(_carried, held)) _carried = null;
    if (carried?.problem != null) {
      next = JobState(
        offer: next.offer,
        offerClock: next.offerClock,
        delivery: next.delivery,
        problem: carried!.problem,
        notice: next.notice,
      );
    }
    _ticksSinceRefresh = 0;
    _start();
    return next;
  }

  /// Shows the outcome of work that began in build [generation] of [session]. If that build is
  /// over, the current one reads the server again and shows the notice and problem on top.
  void _settle(int generation, String? session, JobState next) {
    if (generation == _generation) {
      _revision++;
      state = AsyncData(next);
      return;
    }
    if (!ref.mounted) return; // gone: nobody to show it to
    _carried = (session: session, notice: next.notice, problem: next.problem);
    ref.invalidateSelf();
  }

  /// Fetches the delivery, then an offer when online and free.
  Future<JobState> _load(JobState from) async {
    // Read now: `ref` may not be usable after an await.
    final repo = _repo;
    final online = _online;
    final delivery = await repo.currentDelivery();
    if (delivery != null) {
      return JobState(delivery: delivery, notice: from.notice);
    }
    if (!online) return JobState(notice: from.notice);
    final offer = await repo.currentOffer();
    final sameOffer = offer != null && offer.offerId == from.offer?.offerId;
    return JobState(
      offer: offer,
      offerClock: offer == null
          ? null
          : (sameOffer ? from.offerClock : (Stopwatch()..start())),
      notice: offer != null && !sameOffer ? null : from.notice,
    );
  }

  /// Pull to refresh, the countdown reaching zero, or "Refresh".
  Future<void> refresh() async {
    // Events and polls can ask together: one load at a time, and one more after it if asked.
    if (_refreshing) {
      _refreshAgain = true;
      return;
    }
    _refreshing = true;
    try {
      do {
        _refreshAgain = false;
        if (!ref.mounted) return;
        final generation = _generation;
        final revision = _revision;
        final current = state.value ?? const JobState();
        try {
          final next = await _load(current);
          // A newer build loads for itself; go round only if asked again since.
          if (generation != _generation) continue;
          if (revision != _revision || (state.value?.busy ?? false)) {
            // An action is under way (it reloads by itself) or has just ended (ask again).
            if (!(state.value?.busy ?? false)) _refreshAgain = true;
            continue;
          }
          _resync = false;
          _ticksSinceRefresh = 0;
          state = AsyncData(next);
        } on SessionEnded {
          // Polls, live events and the countdown call this without listening. The session
          // change already sends the app to sign-in.
          return;
        } catch (_) {
          if (generation == _generation) _resync = true;
        }
      } while (_refreshAgain);
    } finally {
      _refreshing = false;
    }
  }

  /// An action in flight reloads by itself when it ends; a live event then changes nothing.
  Future<void> _refreshUnlessBusy() async {
    if (state.value?.busy ?? false) return;
    await refresh();
  }

  Future<void> accept() async {
    final s = state.value;
    final offer = s?.offer;
    if (s == null || offer == null || s.busy) return;
    state = AsyncData(_busy(s));
    final generation = _generation;
    final session = _sessionId;
    final key = _acceptKeys.putIfAbsent(offer.offerId, newRequestId);
    try {
      await _repo.accept(offer.offerId, key);
      _acceptKeys.remove(offer.offerId);
      if (generation != _generation) {
        return _settle(generation, session, const JobState());
      }
      _settle(generation, session, await _load(const JobState()));
    } catch (error) {
      final failure = toApiFailure(error);
      if (failure is ServerRejection) {
        _acceptKeys.remove(offer.offerId);
        final gone =
            failure.code == 'OFFER_NOT_AVAILABLE' ||
            failure.code == 'DELIVERY_ALREADY_ASSIGNED';
        await _reloadAfter(
          generation,
          session,
          gone ? null : failure,
          gone ? JobNotice.offerGone : null,
        );
        return;
      }
      if (failure is NetworkUnavailable) _resync = true;
      _settle(
        generation,
        session,
        JobState(offer: offer, offerClock: s.offerClock, problem: failure),
      );
    }
  }

  Future<void> decline() async {
    final s = state.value;
    final offer = s?.offer;
    if (s == null || offer == null || s.busy) return;
    state = AsyncData(_busy(s));
    final generation = _generation;
    final session = _sessionId;
    try {
      await _repo.decline(offer.offerId);
      if (generation != _generation) {
        return _settle(generation, session, const JobState());
      }
      _settle(generation, session, await _load(const JobState()));
    } catch (error) {
      final failure = toApiFailure(error);
      if (failure is ServerRejection) {
        // Already expired or taken: nothing to decline.
        await _reloadAfter(generation, session, null, null);
        return;
      }
      _settle(
        generation,
        session,
        JobState(offer: offer, offerClock: s.offerClock, problem: failure),
      );
    }
  }

  /// Returns true when the server applied [action] (sheets close then).
  Future<bool> act(
    DeliveryAction action, [
    ActionInput input = const ActionInput(),
  ]) async {
    final s = state.value;
    var d = s?.delivery;
    if (s == null || d == null || s.busy) return false;
    state = AsyncData(_busy(s));
    final generation = _generation;
    final session = _sessionId;

    if (_resync) {
      // The connection dropped since the courier last saw the delivery: check it first.
      try {
        final now = await _repo.currentDelivery();
        if (generation != _generation) {
          // Not sent: the new build shows the delivery as it is.
          _settle(generation, session, const JobState());
          return false;
        }
        _resync = false;
        if (now == null ||
            now.deliveryId != d.deliveryId ||
            now.status.toJson() != d.status.toJson()) {
          _settle(
            generation,
            session,
            JobState(delivery: now, notice: JobNotice.deliveryChanged),
          );
          return false;
        }
        d = now;
      } catch (error) {
        _settle(
          generation,
          session,
          JobState(delivery: d, problem: toApiFailure(error)),
        );
        return false;
      }
    }

    final shown = d.status.toJson();
    final keyId = '${d.deliveryId}:${action.name}:$shown';
    final key = _actionKeys.putIfAbsent(keyId, newRequestId);
    try {
      await _repo.act(
        deliveryId: d.deliveryId,
        action: action,
        expectedStatus: shown,
        idempotencyKey: key,
        input: input,
      );
      _actionKeys.remove(keyId);
      final notice = switch (action) {
        DeliveryAction.delivered => JobNotice.delivered,
        DeliveryAction.failed => JobNotice.failureReported,
        DeliveryAction.release => JobNotice.released,
        _ => null,
      };
      await _reloadAfter(generation, session, null, notice, keep: d);
      return true;
    } catch (error) {
      final failure = toApiFailure(error);
      // The session change already sends the app to sign-in; the button does not listen.
      if (failure is SessionEnded) return false;
      if (failure is ServerRejection) {
        _actionKeys.remove(keyId);
        final moved = const {
          'DELIVERY_STATE_CONFLICT',
          'ASSIGNMENT_NOT_CURRENT',
          'DELIVERY_NOT_FOUND',
        }.contains(failure.code);
        await _reloadAfter(
          generation,
          session,
          moved ? null : failure,
          moved ? JobNotice.deliveryChanged : null,
          keep: d,
        );
        return false;
      }
      // Offline or an unreadable answer: the server may or may not have applied it. The same key
      // is kept, and the next tap checks the delivery first.
      _resync = true;
      _settle(generation, session, JobState(delivery: d, problem: failure));
      return false;
    }
  }

  /// Called by the work screen on app lifecycle changes.
  Future<void> setForeground(bool foreground) async {
    if (_foreground == foreground) return;
    _foreground = foreground;
    if (!foreground) {
      if (!_onDutyInBackground) _stop();
      return;
    }
    final generation = _generation;
    await refresh();
    // A newer build starts its own polling.
    if (generation == _generation) _start();
  }

  JobState _busy(JobState s) {
    _revision++;
    return JobState(
      offer: s.offer,
      offerClock: s.offerClock,
      delivery: s.delivery,
      busy: true,
    );
  }

  /// Reloads after an action, showing [problem] or [notice]. If the reload fails, the last
  /// delivery ([keep]) stays on screen and the next action resyncs.
  Future<void> _reloadAfter(
    int generation,
    String? session,
    Object? problem,
    JobNotice? notice, {
    ActiveDelivery? keep,
  }) async {
    if (generation != _generation) {
      return _settle(
        generation,
        session,
        JobState(problem: problem, notice: notice),
      );
    }
    try {
      final next = await _load(JobState(notice: notice));
      _settle(
        generation,
        session,
        JobState(
          offer: next.offer,
          offerClock: next.offerClock,
          delivery: next.delivery,
          problem: problem,
          notice: notice,
        ),
      );
    } catch (error) {
      if (generation == _generation) _resync = true;
      _settle(
        generation,
        session,
        JobState(
          delivery: keep,
          problem: problem ?? toApiFailure(error),
          notice: notice,
        ),
      );
    }
  }

  void _start() {
    if ((!_foreground && !_onDutyInBackground) || _timer != null) return;
    _timer = Timer.periodic(ref.read(jobPollIntervalProvider), (_) => _poll());
  }

  void _stop() {
    _timer?.cancel();
    _timer = null;
  }

  Future<void> _poll() async {
    final s = state.value;
    if (_polling || s == null || s.busy) return;
    if (s.delivery == null && !_online) return;
    // While live, poll only once the live interval has passed since the last load.
    _ticksSinceRefresh++;
    if (ref.read(realtimeProvider)?.isLive ?? false) {
      final every = ref.read(jobLivePollIntervalProvider);
      final tick = ref.read(jobPollIntervalProvider);
      if (tick * _ticksSinceRefresh < every) return;
    }
    _polling = true;
    try {
      await refresh();
    } finally {
      _polling = false;
    }
  }
}

final jobProvider = AsyncNotifierProvider<JobController, JobState>(
  JobController.new,
);
