import 'dart:async';

import '../realtime/realtime_client.dart';

/// A realtime transport without a network, for tests: [connect] runs the auth callback (as the
/// server would on each connect) and reports `live`; [emit] delivers a server event; [drop]
/// simulates a lost connection.
class FakeRealtimeTransport implements RealtimeTransport {
  void Function(void Function(Map<String, Object?> auth) send)? _auth;
  void Function(String event, Object? data)? _onEvent;
  void Function(RealtimeStatus status)? _onStatus;

  /// The auth maps the client sent, one per connect.
  final sentAuth = <Map<String, Object?>>[];
  int opens = 0;
  int closes = 0;
  Uri? origin;
  String? path;

  bool get isOpen => _onEvent != null;

  @override
  void open({
    required Uri origin,
    required String path,
    required void Function(void Function(Map<String, Object?> auth) send) auth,
    required void Function(String event, Object? data) onEvent,
    required void Function(RealtimeStatus status) onStatus,
  }) {
    opens++;
    this.origin = origin;
    this.path = path;
    _auth = auth;
    _onEvent = onEvent;
    _onStatus = onStatus;
  }

  /// A (re)connect: the client is asked for its auth, then the server says ready.
  Future<void> connect() async {
    final auth = _auth;
    if (auth == null) return;
    final sent = Completer<Map<String, Object?>>();
    auth((map) {
      if (!sent.isCompleted) sent.complete(map);
    });
    sentAuth.add(await sent.future);
    _onStatus?.call(RealtimeStatus.live);
  }

  void emit(String event, Map<String, Object?> payload) =>
      _onEvent?.call(event, payload);

  void drop() => _onStatus?.call(RealtimeStatus.connecting);

  @override
  void close() {
    closes++;
    _auth = null;
    _onEvent = null;
    _onStatus = null;
  }
}
