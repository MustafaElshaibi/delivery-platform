import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/providers.dart';

/// The signed-in courier's own cash (T-SETTLEMENT-009). The server decides whose it is; no id of
/// a person is ever sent.
class CashRepository {
  CashRepository(this._mobile);

  final MobileApi _mobile;

  Future<MyCashDto> mine() async =>
      (await callApi(() => _mobile.api.couriers.courierMyCashMine())).data;

  Future<CourierMyCashListResponse200> handIns({String? cursor}) =>
      callApi(() => _mobile.api.couriers.courierMyCashList(cursor: cursor));

  /// The same [idempotencyKey] for retries of one answer.
  Future<void> answer({
    required String handInId,
    required String idempotencyKey,
    String? claimedMinor,
    String? note,
  }) => callApi(
    () => _mobile.api.couriers.courierMyCashAnswer(
      id: handInId,
      idempotencyKey: idempotencyKey,
      body: AnswerHandInDto(
        answer: claimedMinor == null
            ? AnswerHandInDtoAnswer.confirmed
            : AnswerHandInDtoAnswer.disputed,
        claimedMinor: claimedMinor,
        note: note,
      ),
    ),
  );
}

final cashRepositoryProvider = Provider(
  (ref) => CashRepository(ref.watch(mobileApiProvider)),
);

final myCashProvider = FutureProvider.autoDispose<MyCashDto>(
  (ref) => ref.watch(cashRepositoryProvider).mine(),
);

/// The hand-ins loaded so far; [nextCursor] is null on the last page.
class HandInPages {
  const HandInPages(this.items, this.nextCursor);

  final List<HandInDto> items;
  final String? nextCursor;
}

class HandInHistory extends AsyncNotifier<HandInPages> {
  bool _busy = false;

  @override
  Future<HandInPages> build() async {
    final page = await ref.watch(cashRepositoryProvider).handIns();
    return HandInPages(page.data, page.meta.nextCursor);
  }

  /// Adds the next page; a failure leaves what is shown, and the button stays to try again.
  Future<void> more() async {
    final shown = state.value;
    final cursor = shown?.nextCursor;
    if (shown == null || cursor == null || _busy) return;
    _busy = true;
    try {
      final page = await ref
          .read(cashRepositoryProvider)
          .handIns(cursor: cursor);
      if (!ref.mounted) return;
      state = AsyncData(
        HandInPages([...shown.items, ...page.data], page.meta.nextCursor),
      );
    } finally {
      _busy = false;
    }
  }
}

final handInHistoryProvider =
    AsyncNotifierProvider.autoDispose<HandInHistory, HandInPages>(
      HandInHistory.new,
    );
