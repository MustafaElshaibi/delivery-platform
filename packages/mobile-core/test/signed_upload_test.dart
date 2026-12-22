import 'dart:io';
import 'dart:typed_data';

import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_test/flutter_test.dart';

/// The upload to a signed storage URL, against a real local server.
void main() {
  late HttpServer server;
  final seen = <(String, String?, String?, int)>[];
  var status = 200;

  setUp(() async {
    seen.clear();
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    server.listen((request) async {
      final body = await request.fold<int>(0, (n, chunk) => n + chunk.length);
      seen.add((
        request.uri.path,
        request.headers.value('authorization'),
        request.headers.value('content-type'),
        body,
      ));
      request.response.statusCode = status;
      if (status == 307) request.response.headers.set('location', '/other');
      await request.response.close();
    });
  });
  tearDown(() => server.close(force: true));

  final upload = SignedUpload(
    ApiConfig(baseUrl: Uri.parse('http://api.test'), app: ClientApp.courier),
  );
  final bytes = Uint8List.fromList([1, 2, 3]);
  String url() =>
      'http://127.0.0.1:${server.port}/pending/f1?X-Amz-Signature=secret';

  test('sends the bytes and their type, and no token', () async {
    status = 200;
    await upload.put(url(), 'image/png', bytes);
    expect(seen, [('/pending/f1', null, 'image/png', 3)]);
  });

  test('follows no redirect and keeps the URL out of the failure', () async {
    status = 307;
    final failure = await upload
        .put(url(), 'image/png', bytes)
        .then<Object?>((_) => null, onError: (Object e) => e);
    expect(failure, isA<UnexpectedResponse>());
    expect((failure! as UnexpectedResponse).reason, isNot(contains('secret')));
    expect(seen.map((r) => r.$1), ['/pending/f1']);
  });

  test('no connection is reported as offline', () async {
    final address = url();
    await server.close(force: true);
    await expectLater(
      upload.put(address, 'image/png', bytes),
      throwsA(isA<NetworkUnavailable>()),
    );
  });
}
