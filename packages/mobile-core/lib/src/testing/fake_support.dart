import 'dart:convert';

import 'package:dio/dio.dart';

import 'fake_backend.dart';

/// A scripted support API (ADR-0040) on a [FakeBackend], shared by the apps' widget tests: own
/// tickets, paging, and the replay of a repeated Idempotency-Key.
class FakeSupport {
  FakeSupport(this.backend) {
    final o = backend.overrides;
    o['/api/v1/support/tickets'] = (r) {
      if (r.method == 'POST') {
        openKeys.add(r.headers['Idempotency-Key'] as String);
        if (openRefusals.isNotEmpty) return openRefusals.removeAt(0)();
        final body = jsonDecode(r.data as String) as Map<String, Object?>;
        opened.add(body);
        final ticket = add(
          'opened-${opened.length}',
          subject: body['subject']! as String,
          category: body['category']! as String,
          orderId: body['orderId'] as String?,
          messages: [message('m1', 'YOU', body['body']! as String)],
        );
        return reply(201, ok(ticket));
      }
      if (listRefusals.isNotEmpty) return listRefusals.removeAt(0)();
      final all = [for (final t in tickets.values.toList().reversed) t];
      final from = r.queryParameters['cursor'] == null
          ? 0
          : all.indexWhere((t) => t['id'] == r.queryParameters['cursor']) + 1;
      final page = all.skip(from).take(pageSize).toList();
      return reply(
        200,
        ok({
          'items': [
            for (final t in page) {for (final k in _summaryKeys) k: t[k]},
          ],
          'nextCursor': from + page.length < all.length
              ? page.last['id']
              : null,
        }),
      );
    };
  }

  final FakeBackend backend;

  /// By id, oldest first.
  final tickets = <String, Map<String, Object?>>{};
  int pageSize = 20;

  /// Returned by the next calls instead of success.
  final listRefusals = <ResponseBody Function()>[];
  final openRefusals = <ResponseBody Function()>[];
  final replyRefusals = <ResponseBody Function()>[];

  final opened = <Map<String, Object?>>[];
  final openKeys = <String>[];
  final replies = <String>[];
  final replyKeys = <String>[];

  static const _summaryKeys = [
    'id',
    'number',
    'category',
    'status',
    'subject',
    'orderId',
    'orderNumber',
    'createdAt',
    'lastMessageAt',
  ];

  static Map<String, Object?> message(String id, String author, String body) =>
      {
        'id': id,
        'author': author,
        'body': body,
        'createdAt': '2026-12-20T10:00:00.000Z',
      };

  /// Adds a ticket and serves it (and its replies) at its own paths.
  Map<String, Object?> add(
    String id, {
    String subject = 'Missing item',
    String category = 'ORDER',
    String status = 'OPEN',
    String? orderId,
    bool canReply = true,
    List<Map<String, Object?>>? messages,
  }) {
    final ticket = <String, Object?>{
      'id': id,
      'number': '${1000 + tickets.length}',
      'category': category,
      'status': status,
      'subject': subject,
      'orderId': orderId,
      'orderNumber': orderId == null ? null : '48213907',
      'createdAt': '2026-12-20T10:00:00.000Z',
      'lastMessageAt': '2026-12-20T10:00:00.000Z',
      'resolvedAt': status == 'RESOLVED' ? '2026-12-20T11:00:00.000Z' : null,
      'canReply': canReply,
      'messages': messages ?? [message('m1', 'YOU', 'The bread was missing.')],
    };
    tickets[id] = ticket;
    backend.overrides['/api/v1/support/tickets/$id'] = (_) =>
        reply(200, ok(tickets[id]));
    backend.overrides['/api/v1/support/tickets/$id/messages'] = (r) {
      replyKeys.add(r.headers['Idempotency-Key'] as String);
      if (replyRefusals.isNotEmpty) return replyRefusals.removeAt(0)();
      final body =
          (jsonDecode(r.data as String) as Map<String, Object?>)['body']!
              as String;
      replies.add(body);
      final current = tickets[id]!;
      tickets[id] = {
        ...current,
        'status': current['status'] == 'RESOLVED' ? 'OPEN' : current['status'],
        'messages': [
          ...current['messages']! as List<Map<String, Object?>>,
          message('r${replies.length}', 'YOU', body),
        ],
      };
      return reply(201, ok(tickets[id]));
    };
    return ticket;
  }
}
