import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/providers.dart';

/// The courier's own earnings statements (T-SETTLEMENT-004). Read only; the server decides the
/// party from the signed-in courier, so no id of a person is ever sent.
class StatementRepository {
  StatementRepository(this._mobile);

  final MobileApi _mobile;

  Future<PartyStatementPageDto> list({String? cursor}) async => (await callApi(
    () => _mobile.api.courier.courierEarningsList(cursor: cursor),
  )).data;

  Future<PartyStatementWithPayoutsDto> detail(
    String statementId, {
    num? afterLine,
  }) async => (await callApi(
    () => _mobile.api.courier.courierEarningsDetail(
      statementId: statementId,
      afterLine: afterLine,
    ),
  )).data;
}

final statementRepositoryProvider = Provider(
  (ref) => StatementRepository(ref.watch(mobileApiProvider)),
);
