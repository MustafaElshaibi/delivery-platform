import 'package:dp_mobile_core/design.dart' show Tone;
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../shared/widgets/ui.dart';

/// Whether the customer has paid already. An older server does not say how an order is paid
/// ([method] is null): it then shows the cash as before. A cash order for nothing stays cash.
bool isPaidOnline(String? method, String cashToCollectMinor) =>
    method == 'ONLINE' && BigInt.parse(cashToCollectMinor) == BigInt.zero;

/// What the courier takes at the door: the cash, or that the order is paid and nothing is due.
class CashBlock extends StatelessWidget {
  const CashBlock({
    super.key,
    required this.paidOnline,
    required this.cashToCollectMinor,
    required this.amount,
    this.label,
    this.amountKey,
    this.cashNotes = const [],
  });

  final bool paidOnline;
  final String cashToCollectMinor;

  /// The cash, as it is shown.
  final String amount;

  /// The name of the cash amount; "Cash to collect" when null.
  final String? label;
  final Key? amountKey;

  /// What to know about the cash (the change, who gets it); nothing of it holds without cash.
  final List<Widget> cashNotes;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context).job;
    return paidOnline
        ? MoneyBlock(
            key: const Key('paid-online'),
            label: s.nothingToCollect,
            amount: s.paidOnline,
            amountKey: amountKey,
            icon: Icons.credit_score_rounded,
            tone: Tone.good,
          )
        : MoneyBlock(
            label: label ?? s.cashToCollect,
            amount: amount,
            amountKey: amountKey,
            icon: Icons.payments_outlined,
            tone: cashTone(cashToCollectMinor),
            notes: cashNotes,
          );
  }
}
