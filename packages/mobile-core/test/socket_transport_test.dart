import 'dart:async';
import 'dart:io';

import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_test/flutter_test.dart';

/// Just enough of a Socket.IO server over a WebSocket to accept a client and then send it away,
/// as the API does when a session ends or a courier is suspended.
Future<HttpServer> _serverThatDisconnects() async {
  final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
  server.listen((request) async {
    final socket = await WebSocketTransformer.upgrade(request);
    socket.add(
      '0{"sid":"a","upgrades":[],"pingInterval":25000,"pingTimeout":20000,'
      '"maxPayload":1000000}',
    );
    socket.listen((data) async {
      if (data is String && data.startsWith('40')) {
        socket.add('40{"sid":"b"}');
        socket.add('42["ready",{"rooms":1}]');
        await Future<void>.delayed(const Duration(milliseconds: 100));
        socket.add('41'); // the server ends this socket
        await socket.close();
      }
    });
  });
  return server;
}

void main() {
  test('a server disconnect and the close after it raise no error', () async {
    final uncaught = <Object>[];
    final statuses = <RealtimeStatus>[];
    await runZonedGuarded(() async {
      final server = await _serverThatDisconnects();
      final transport = SocketIoTransport();
      transport.open(
        origin: Uri.parse('http://127.0.0.1:${server.port}'),
        path: realtimePath,
        auth: (send) => send({'token': 't'}),
        onEvent: (_, _) {},
        onStatus: statuses.add,
      );
      await Future<void>.delayed(const Duration(milliseconds: 600));
      transport.close();
      await Future<void>.delayed(const Duration(milliseconds: 200));
      await server.close(force: true);
    }, (error, _) => uncaught.add(error));

    expect(statuses, contains(RealtimeStatus.live));
    expect(uncaught, isEmpty);
  });
}
