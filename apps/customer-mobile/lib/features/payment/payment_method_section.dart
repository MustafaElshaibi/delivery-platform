import 'package:dp_mobile_core/design.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import 'payment_strings.dart';

/// Cash or card, where the server says that the order could be paid online.
class PaymentMethodSection extends StatelessWidget {
  const PaymentMethodSection({
    super.key,
    required this.online,
    required this.enabled,
    required this.onChanged,
  });

  final bool online;
  final bool enabled;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) {
    final t = PaymentStrings.of(context);
    return Panel(
      key: const Key('payment-method'),
      title: t.howToPay,
      child: RadioGroup<bool>(
        groupValue: online,
        onChanged: (v) {
          if (v != null && v != online && enabled) onChanged(v);
        },
        child: Column(
          children: [
            RadioListTile<bool>(
              key: const Key('pay-cash'),
              contentPadding: EdgeInsets.zero,
              value: false,
              enabled: enabled,
              title: Text(AppStrings.of(context).payCash),
            ),
            RadioListTile<bool>(
              key: const Key('pay-card'),
              contentPadding: EdgeInsets.zero,
              value: true,
              enabled: enabled,
              title: Text(t.card),
              subtitle: Text(t.cardNote),
            ),
          ],
        ),
      ),
    );
  }
}
