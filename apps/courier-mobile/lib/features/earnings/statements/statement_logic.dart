import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/formatting.dart';

import '../../../core/l10n/app_strings.dart';

/// The statement's own currency digits, or null when the server sent none we can trust. Never a
/// table in the app: the exponent always comes from the API (D-003a).
int? exponentOf(num exponent) {
  if (exponent is! int && exponent != exponent.truncate()) return null;
  final value = exponent.toInt();
  return value < 0 || value > 18 ? null : value;
}

final _minorUnits = RegExp(r'^-?\d+$');

/// An amount of minor units for display, exact (BigInt and string maths only). With no known
/// exponent the raw minor units are shown, labelled [rawLabel], rather than guessed digits.
String statementMoney(
  String minor, {
  required num exponent,
  required String currency,
  required String rawLabel,
}) {
  final text = minor.trim();
  if (!_minorUnits.hasMatch(text)) return '—';
  final digits = exponentOf(exponent);
  if (digits == null) return '\u2066$text $currency ($rawLabel)\u2069';
  return formatMoney(text, exponent: digits, currency: currency);
}

/// Who owes whom, from the signed net of a statement (positive: the platform owes the courier).
enum StatementPosition { platformOwes, courierOwes, even }

({StatementPosition kind, String absolute}) positionOf(String netMinor) {
  final value = BigInt.tryParse(netMinor.trim());
  if (value == null || value == BigInt.zero) {
    return (kind: StatementPosition.even, absolute: '0');
  }
  return (
    kind: value.isNegative
        ? StatementPosition.courierOwes
        : StatementPosition.platformOwes,
    absolute: value.abs().toString(),
  );
}

/// Still to be paid: payable − paid, never negative.
String stillPayableMinor(String payableMinor, String paidMinor) {
  final left =
      (BigInt.tryParse(payableMinor.trim()) ?? BigInt.zero) -
      (BigInt.tryParse(paidMinor.trim()) ?? BigInt.zero);
  return (left.isNegative ? BigInt.zero : left).toString();
}

/// An UNKNOWN outcome is "being confirmed", never failed (as in the merchant view).
PayoutWording payoutWordingOf(PartyPayoutDtoStatus status) {
  final code = status is PartyPayoutDtoStatusKnown
      ? status.value.value
      : status.toJson();
  return switch (code) {
    'SUCCEEDED' => PayoutWording.paid,
    'FAILED' => PayoutWording.failed,
    'RETURNED' => PayoutWording.returned,
    'UNKNOWN' => PayoutWording.beingConfirmed,
    // PROCESSING, and any status a newer server adds, reads neutrally.
    _ => PayoutWording.inProgress,
  };
}
