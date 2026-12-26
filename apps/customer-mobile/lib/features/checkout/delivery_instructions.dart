import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';

/// What the courier should do at the door (T-ORDER-017), one tap each. The order carries codes,
/// so the courier reads them in their own language; free text stays on the address.
class DeliveryInstructionsSection extends StatelessWidget {
  const DeliveryInstructionsSection({
    super.key,
    required this.chosen,
    required this.onChanged,
    this.enabled = true,
  });

  final Set<PlaceOrderDtoDeliveryInstructionsItemValue> chosen;
  final ValueChanged<Set<PlaceOrderDtoDeliveryInstructionsItemValue>> onChanged;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    return Panel(
      title: s.instructionsTitle,
      child: Align(
        alignment: AlignmentDirectional.centerStart,
        child: Wrap(
          spacing: WasselSpace.s2,
          runSpacing: WasselSpace.s2,
          children: [
            for (final value
                in PlaceOrderDtoDeliveryInstructionsItemValue.values)
              if (s.deliveryInstruction(value.value) case final label?)
                FilterChip(
                  key: Key('instruction-${value.name}'),
                  label: Text(label),
                  selected: chosen.contains(value),
                  onSelected: enabled
                      ? (on) => onChanged(
                          on
                              ? {...chosen, value}
                              : chosen.where((v) => v != value).toSet(),
                        )
                      : null,
                ),
          ],
        ),
      ),
    );
  }
}
