import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;

import '../auth/session_manager.dart';
import '../config/api_config.dart';

/// Socket.IO path on the API origin (the API's `REALTIME_PATH`).
const realtimePath = '/api/v1/socket';

/// Where the live connection stands.
enum RealtimeStatus { connecting, live, offline }

/// One server event. It only says that something changed: apps refetch over REST, so a missed
/// or duplicated message is harmless (docs/realtime-events.md).
@immutable
class RealtimeMessage {
  const RealtimeMessage(this.event, this.payload);

  /// For example `delivery.offer_created`, `order.status_changed`.
  final String event;
  final Map<String, Object?> payload;

  @override
  String toString() => 'RealtimeMessage($event)';
}

/// The socket underneath, replaceable in tests.
abstract interface class RealtimeTransport {
  void open({
    required Uri origin,
    required String path,
    required void Function(void Function(Map<String, Object?> auth) send) auth,
    required void Function(String event, Object? data) onEvent,
    required void Function(RealtimeStatus status) onStatus,
  });

  void close();
}

/// Socket.IO over WebSocket, reconnecting with backoff (1 s up to 15 s).
class SocketIoTransport implements RealtimeTransport {
  io.Socket? _socket;
  Zone? _zone;

  static const _internal = {'ready', 'connect', 'disconnect', 'connect_error'};

  @override
  void open({
    required Uri origin,
    required String path,
    required void Function(void Function(Map<String, Object?> auth) send) auth,
    required void Function(String event, Object? data) onEvent,
    required void Function(RealtimeStatus status) onStatus,
  }) {
    // socket_io_client closes its WebSocket without handling the result. When the server has
    // already closed it (a revoked session, a suspended courier), that surfaces as an uncaught
    // error. Everything the socket does runs in this zone, which drops exactly that one.
    final parent = Zone.current;
    final zone = _zone = parent.fork(
      specification: ZoneSpecification(
        handleUncaughtError: (_, delegate, _, error, stack) {
          if ('$error'.endsWith('Connection Closed')) return;
          delegate.handleUncaughtError(parent, error, stack);
        },
      ),
    );
    zone.run(() => _open(origin, path, auth, onEvent, onStatus));
  }

  void _open(
    Uri origin,
    String path,
    void Function(void Function(Map<String, Object?> auth) send) auth,
    void Function(String event, Object? data) onEvent,
    void Function(RealtimeStatus status) onStatus,
  ) {
    final socket = io.io(
      origin.toString(),
      io.OptionBuilder()
          .setPath(path)
          .setTransports(['websocket'])
          .setAuthFn((send) => auth((map) => send(map)))
          .enableForceNew()
          .disableAutoConnect()
          .setReconnectionDelay(1000)
          .setReconnectionDelayMax(15000)
          .build(),
    );
    socket.on('ready', (_) => onStatus(RealtimeStatus.live));
    socket.onDisconnect((_) => onStatus(RealtimeStatus.connecting));
    socket.onConnectError((_) => onStatus(RealtimeStatus.offline));
    socket.onAny((event, data) {
      if (!_internal.contains(event)) onEvent(event, data);
    });
    _socket = socket..connect();
  }

  @override
  void close() {
    _zone?.run(() => _socket?.dispose());
    _socket = null;
    _zone = null;
  }
}

/// The app's live connection (T-RT-001/002): authenticated with the session's current access
/// token on every connect and reconnect (refreshed first when about to expire), so it follows the
/// session without its own token handling. Rooms are chosen by the server.
///
/// Start it after sign-in and stop it at sign-out; [messages] and [status] are broadcast streams.
class LiveConnection {
  LiveConnection({
    required SessionManager session,
    required ApiConfig config,
    RealtimeTransport? transport,
  }) : _transport = transport ?? SocketIoTransport(),
       // ignore: prefer_initializing_formals
       _session = session,
       // ignore: prefer_initializing_formals
       _config = config;

  final SessionManager _session;
  final ApiConfig _config;
  final RealtimeTransport _transport;

  final _messages = StreamController<RealtimeMessage>.broadcast();
  final _statuses = StreamController<RealtimeStatus>.broadcast();
  RealtimeStatus _status = RealtimeStatus.offline;
  bool _open = false;

  Stream<RealtimeMessage> get messages => _messages.stream;
  Stream<RealtimeStatus> get statuses => _statuses.stream;
  RealtimeStatus get status => _status;
  bool get isLive => _status == RealtimeStatus.live;

  /// Opens the connection; does nothing if it is already open.
  void start() {
    if (_open) return;
    _open = true;
    _set(RealtimeStatus.connecting);
    _transport.open(
      origin: _config.baseUrl,
      path: realtimePath,
      auth: (send) {
        _session
            .validAccessToken()
            .then((token) => send(token == null ? {} : {'token': token}))
            .catchError((Object _) => send({}));
      },
      onEvent: (event, data) {
        final payload = data is Map
            ? data.map((k, v) => MapEntry(k.toString(), v as Object?))
            : const <String, Object?>{};
        if (!_messages.isClosed) _messages.add(RealtimeMessage(event, payload));
      },
      onStatus: _set,
    );
  }

  void stop() {
    if (!_open) return;
    _open = false;
    _transport.close();
    _set(RealtimeStatus.offline);
  }

  Future<void> dispose() async {
    stop();
    await _messages.close();
    await _statuses.close();
  }

  void _set(RealtimeStatus next) {
    if (next == _status) return;
    _status = next;
    if (!_statuses.isClosed) _statuses.add(next);
  }
}
