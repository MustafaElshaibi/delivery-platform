import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';

/// What the customer says they will pay a cash order with (T-PAY-CASH-005), so the courier can
/// bring change. Optional. No note values are suggested: they differ per market.
enum PaysWith { unknown, exact, other }

/// The amount to send, in minor units, or null when the customer does not say. [valid] is false
/// when a typed amount is missing, unreadable or below [payableMinor] (the server refuses that).
({String? minor, bool valid}) paysWithMinor(
  PaysWith choice,
  String typed, {
  required String payableMinor,
  required int exponent,
}) {
  switch (choice) {
    case PaysWith.unknown:
      return (minor: null, valid: true);
    case PaysWith.exact:
      return (minor: payableMinor, valid: true);
    case PaysWith.other:
      final minor = parseMoneyInput(typed, exponent: exponent);
      return minor != null && BigInt.parse(minor) >= BigInt.parse(payableMinor)
          ? (minor: minor, valid: true)
          : (minor: null, valid: false);
  }
}

class PaysWithSection extends StatelessWidget {
  const PaysWithSection({
    super.key,
    required this.choice,
    required this.amount,
    required this.showError,
    required this.onChanged,
    this.enabled = true,
  });

  final PaysWith choice;
  final TextEditingController amount;
  final bool showError;
  final ValueChanged<PaysWith> onChanged;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    Widget option(PaysWith value, String label) => RadioListTile(
      key: Key('pays-with-${value.name}'),
      contentPadding: EdgeInsets.zero,
      value: value,
      enabled: enabled,
      title: Text(label),
    );
    return Panel(
      title: s.paysWithTitle,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          RadioGroup<PaysWith>(
            groupValue: choice,
            onChanged: (v) => onChanged(v ?? PaysWith.unknown),
            child: Column(
              children: [
                option(PaysWith.unknown, s.paysWithUnknown),
                option(PaysWith.exact, s.paysWithExact),
                option(PaysWith.other, s.paysWithOther),
              ],
            ),
          ),
          if (choice == PaysWith.other)
            TextField(
              key: const Key('pays-with-amount'),
              controller: amount,
              enabled: enabled,
              textDirection: TextDirection.ltr,
              keyboardType: const TextInputType.numberWithOptions(
                decimal: true,
              ),
              decoration: InputDecoration(
                labelText: s.paysWithAmount,
                errorText: showError ? s.paysWithTooLow : null,
                errorMaxLines: 4,
              ),
            ),
        ],
      ),
    );
  }
}
