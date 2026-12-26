import 'dart:async';
import 'dart:convert';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:flutter/foundation.dart';

import '../auth/session_manager.dart';
import '../networking/api_failure.dart';
import '../networking/mobile_api.dart';
import '../storage/value_store.dart';
import 'local_notices.dart';
import 'push_data.dart';
import 'push_messaging.dart';

/// Where the controller keeps what must survive the app being closed.
class PushStores {
  PushStores({
    required this.registration,
    required this.pendingDelete,
    required this.asked,
  });

  /// In secure storage, per app.
  factory PushStores.secure(String app) => PushStores(
    registration: SecureValueStore(registrationKey(app)),
    pendingDelete: SecureValueStore('push.$app.pendingDelete'),
    asked: SecureValueStore('push.$app.asked'),
  );

  /// Present only while a signed-in account has this device registered; the courier's
  /// background handler reads it, so nothing is shown after signing out.
  static String registrationKey(String app) => 'push.$app.registration';

  final ValueStore registration;

  /// Set while the signed-out account's token still has to be deleted at the provider.
  final ValueStore pendingDelete;

  /// Set once the permission has been asked for.
  final ValueStore asked;
}

/// Push of one signed-in app (T-MOBILE-013, ADR-0051): registers the device's token for the
/// account, forgets it on sign-out, and says what a tapped notification should open.
///
/// Nothing here may disturb the app: every provider and network failure is swallowed and tried
/// again at the next sign-in, token change or [sync].
class PushController {
  PushController({
    required this._messaging,
    required this._api,
    required this._stores,
    required this._notices,
    required this._languageCode,
    this._offers = false,
  });

  final PushMessaging _messaging;
  final MobileApi _api;
  final PushStores _stores;
  final SystemNotices _notices;
  final String Function() _languageCode;
  final bool _offers;

  /// What a tap asked to open and no screen has taken yet. It waits through a sign-in.
  final pending = ValueNotifier<PushTarget?>(null);

  final _received = StreamController<Map<String, Object?>>.broadcast();

  /// Data of pushes that arrive while the app is in front: refetch what they concern.
  Stream<Map<String, Object?>> get received => _received.stream;

  final _subscriptions = <StreamSubscription<Object?>>[];
  Future<void> _queue = Future.value();

  /// The device id at the server; kept in memory so sign-out can still revoke it.
  String? _deviceId;

  /// One job at a time, so a sign-out never overtakes a registration.
  Future<void> _serial(Future<void> Function() job) =>
      _queue = _queue.then((_) async {
        try {
          await job();
        } on Object catch (error) {
          // The type only: an error message could hold the token.
          debugPrint('Push: ${error.runtimeType}');
        }
      });

  /// Completes when everything asked so far has been done.
  Future<void> get idle => _queue;

  Future<void> start() async {
    _subscriptions
      ..add(_messaging.foreground.listen(_received.add))
      ..add(_messaging.opened.listen(open))
      ..add(
        _messaging.tokenRefreshes.listen((token) {
          unawaited(_serial(() => _register(token)));
        }),
      );
    _api.session.beforeLogout = _revoke;
    await _serial(() async {
      _deviceId = (await _readRegistration())?.id;
    });
    _subscriptions.add(
      _api.session.watch().listen((state) {
        if (state is SignedIn) {
          unawaited(_serial(_register));
        } else if (state is SignedOut) {
          if (state.reason == SignOutReason.userSignedOut) pending.value = null;
          unawaited(_serial(_forget));
        }
      }),
    );
    await _serial(
      () => _notices.prepare(
        languageCode: _languageCode(),
        offers: _offers,
        onTap: open,
      ),
    );
    await _serial(() async {
      final first = await _messaging.initialMessage();
      if (first != null) open(first);
    });
  }

  /// A notification was tapped.
  void open(Map<String, Object?> data) => pending.value = pushTarget(data);

  /// Registers again (the app came back to the front).
  Future<void> sync() => _serial(() async {
    switch (_api.session.state) {
      case SignedIn():
        await _register();
      case SignedOut():
        await _forget();
      case SessionRestoring() || SecondFactorRequired():
        break;
    }
  });

  /// Asks to show notifications, the first time only. A refusal changes nothing else.
  Future<void> requestPermissionOnce() => _serial(() async {
    if (await _stores.asked.read() != null) return;
    await _stores.asked.write('1');
    await _messaging.requestPermission();
  });

  Future<void> dispose() async {
    for (final subscription in _subscriptions) {
      await subscription.cancel();
    }
    await _received.close();
    pending.dispose();
  }

  Future<({String id, String token})?> _readRegistration() async {
    final raw = await _stores.registration.read();
    if (raw == null) return null;
    try {
      final json = jsonDecode(raw);
      if (json is Map && json['id'] is String && json['token'] is String) {
        return (id: json['id'] as String, token: json['token'] as String);
      }
    } on FormatException {
      // Unreadable: register afresh.
    }
    return null;
  }

  Future<void> _register([String? refreshed]) async {
    if (_api.session.state is! SignedIn) return;
    await _deletePending();
    final token = refreshed ?? await _messaging.getToken();
    if (token == null || token.isEmpty) return;
    final known = await _readRegistration();
    final notifications = _api.api.notifications;
    DeviceTokenDto? device;
    if (known != null && known.token != token) {
      try {
        device = (await callApi(
          () => notifications.deviceTokensRefresh(
            deviceTokenId: known.id,
            body: RefreshDeviceTokenDto(token: token),
          ),
        )).data;
      } on ServerRejection catch (e) {
        // Revoked or another account's since: register it as new.
        if (e.statusCode != 404) rethrow;
      }
    }
    // Always for an unchanged token: it updates the language and the session behind it.
    device ??= (await callApi(
      () => notifications.deviceTokensRegister(
        body: RegisterDeviceTokenDto(
          token: token,
          platform: RegisterDeviceTokenDtoPlatform.android,
          locale: _languageCode() == 'en' ? 'en' : 'ar',
        ),
      ),
    )).data;
    _deviceId = device.id;
    await _stores.registration.write(
      jsonEncode({'id': device.id, 'token': token}),
    );
  }

  /// Run by the session in the background while the old session can still be used.
  Future<void> _revoke(SessionCall call) async {
    final id = _deviceId;
    if (id == null) return;
    await call.api.notifications.deviceTokensRevoke(
      deviceTokenId: id,
      options: call.options,
    );
  }

  Future<void> _forget() async {
    if (await _stores.registration.read() == null) {
      return _deletePending();
    }
    await _stores.pendingDelete.write('1');
    await _stores.registration.write(null);
    await _notices.cancelAll();
    await _deletePending();
  }

  /// A token that could not be deleted (offline) is tried again later. Registering goes on
  /// meanwhile: the server moves a token to whoever registers it.
  Future<void> _deletePending() async {
    if (await _stores.pendingDelete.read() == null) return;
    try {
      await _messaging.deleteToken();
      await _stores.pendingDelete.write(null);
    } on Object catch (error) {
      debugPrint('Push: token not deleted yet (${error.runtimeType})');
    }
  }
}
