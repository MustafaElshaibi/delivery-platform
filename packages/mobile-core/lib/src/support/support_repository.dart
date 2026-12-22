import 'package:dp_api_client/dp_api_client.dart';

import '../networking/api_failure.dart';
import '../networking/mobile_api.dart';

typedef Ticket = OwnTicketDto;
typedef TicketSummary = OwnTicketSummaryDto;

/// The account's own support tickets in this application (ADR-0040). The server lists only the
/// tickets opened from this app and never returns internal notes, assignee or priority.
class SupportRepository {
  SupportRepository(this._mobile);

  final MobileApi _mobile;

  Future<OwnTicketPageDto> list({String? cursor}) async =>
      (await callApi(() => _mobile.api.support.supportList(cursor: cursor)))
          .data;

  Future<Ticket> ticket(String ticketId) async =>
      (await callApi(() => _mobile.api.support.supportGet(ticketId: ticketId)))
          .data;

  /// [category] is the API's code, one of [ticketCategories].
  Future<Ticket> open({
    required String idempotencyKey,
    required String category,
    required String subject,
    required String body,
    String? orderId,
  }) async => (await callApi(
    () => _mobile.api.support.supportOpen(
      idempotencyKey: idempotencyKey,
      body: OpenTicketDto(
        category: OpenTicketDtoCategory.fromJson(category),
        subject: subject,
        body: body,
        orderId: orderId,
      ),
    ),
  )).data;

  Future<Ticket> reply({
    required String ticketId,
    required String idempotencyKey,
    required String body,
  }) async => (await callApi(
    () => _mobile.api.support.supportReply(
      ticketId: ticketId,
      idempotencyKey: idempotencyKey,
      body: ReplyDto(body: body),
    ),
  )).data;
}

/// The categories the API takes, in the order they are offered.
const ticketCategories = [
  'ORDER',
  'DELIVERY',
  'PAYMENT',
  'ACCOUNT',
  'MERCHANT',
  'COURIER',
  'OTHER',
];

/// Lengths the server enforces, counted in code points after trimming.
const subjectMin = 3;
const subjectMax = 140;
const bodyMax = 4000;
