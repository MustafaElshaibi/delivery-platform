// The requester never receives internal notes, assignee or priority (ADR-0040): the contract the
// client models are generated from has no field that could carry them, not even a count.
import 'dart:convert';
import 'dart:io';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final spec = jsonDecode(
    File('../api-spec/openapi.json').readAsStringSync(),
  ) as Map<String, Object?>;
  final schemas =
      (spec['components']! as Map<String, Object?>)['schemas']!
          as Map<String, Object?>;
  Set<String> fields(String name) =>
      ((schemas[name]! as Map<String, Object?>)['properties']!
              as Map<String, Object?>)
          .keys
          .toSet();

  const summary = {
    'id',
    'number',
    'category',
    'status',
    'subject',
    'orderId',
    'orderNumber',
    'createdAt',
    'lastMessageAt',
  };

  test('the requester ticket models have only these fields', () {
    expect(fields('OwnTicketSummaryDto'), summary);
    expect(fields('OwnTicketDto'), {
      ...summary,
      'resolvedAt',
      'canReply',
      'messages',
    });
    expect(fields('OwnTicketMessageDto'), {
      'id',
      'author',
      'body',
      'createdAt',
    });
    expect(fields('OwnTicketPageDto'), {'items', 'nextCursor'});
  });

  test('a message author is only the requester or support, never a name', () {
    expect(
      [
        OwnTicketMessageDtoAuthor.fromJson('YOU').toJson(),
        OwnTicketMessageDtoAuthor.fromJson('SUPPORT').toJson(),
      ],
      ['YOU', 'SUPPORT'],
    );
  });
}
