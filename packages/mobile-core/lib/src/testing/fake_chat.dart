import 'dart:convert';

import 'package:dio/dio.dart';

import 'fake_backend.dart';

/// Scripted messages between a customer and a courier (T-DELIVERY-015) on a [FakeBackend], at
/// [base] ("…/messages"): sending, the replay of a repeated Idempotency-Key, and seen marks.
class FakeChat {
  FakeChat(this.backend, this.base) {
    backend.overrides[base] = (r) {
      if (r.method != 'POST') {
        loads++;
        return reply(200, ok(thread()));
      }
      final key = r.headers['Idempotency-Key'] as String;
      keys.add(key);
      if (refusals.isNotEmpty) return refusals.removeAt(0)();
      if (_done.add(key)) {
        final body = jsonDecode(r.data as String) as Map<String, Object?>;
        add(body['body']! as String, mine: true);
      }
      if (loseAnswers > 0) {
        loseAnswers--;
        throw DioException(
          requestOptions: r,
          type: DioExceptionType.connectionError,
        );
      }
      return reply(201, ok(thread()));
    };
    backend.overrides['$base/seen'] = (r) {
      final last = (jsonDecode(r.data as String) as Map)['lastMessageId'];
      seenUpTo.add(last as String);
      final at = messages.indexWhere((m) => m['id'] == last);
      for (final m in messages.take(at + 1)) {
        if (m['mine'] == false) m['seen'] = true;
      }
      return reply(200, ok({'status': 'ok'}));
    };
  }

  final FakeBackend backend;
  final String base;
  bool open = true;
  final messages = <Map<String, Object?>>[];

  /// Returned by the next sends instead of success.
  final refusals = <ResponseBody Function()>[];

  /// The next sends are stored, but their answers never arrive.
  int loseAnswers = 0;
  int loads = 0;
  final keys = <String>[];
  final seenUpTo = <String>[];
  final _done = <String>{};

  int get unread =>
      messages.where((m) => m['mine'] == false && m['seen'] == false).length;

  void add(
    String body, {
    bool mine = false,
    bool seen = false,
  }) => messages.add({
    'id':
        '${'${messages.length + 1}'.padLeft(8, '0')}-1111-4000-8000-000000000001',
    'mine': mine,
    'body': body,
    'createdAt': '2026-12-20T10:00:00.000Z',
    'seen': seen,
  });

  Map<String, Object?> thread() => {
    'open': open,
    'messages': open ? messages : const <Object>[],
  };
}
