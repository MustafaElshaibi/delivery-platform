import 'package:dp_mobile_core/design.dart';
import 'package:material_ui/material_ui.dart';

/// A button for a gloved thumb in the sun: 60 px high with larger words.
ButtonStyle bigButton(BuildContext context) => ButtonStyle(
  minimumSize: const WidgetStatePropertyAll(Size(64, 60)),
  padding: const WidgetStatePropertyAll(
    EdgeInsets.symmetric(horizontal: WasselSpace.s4),
  ),
  textStyle: WidgetStatePropertyAll(Theme.of(context).textTheme.titleMedium),
);

/// Buttons next to each other at full width; one under the other when the text is large, so no
/// word breaks. The main one comes last in a row and first in a column.
class ButtonPair extends StatelessWidget {
  const ButtonPair({super.key, required this.main, this.other});

  final Widget main;
  final Widget? other;

  @override
  Widget build(BuildContext context) {
    final second = other;
    if (second == null) return SizedBox(width: double.infinity, child: main);
    if (MediaQuery.textScalerOf(context).scale(1) > 1.3) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          main,
          const SizedBox(height: WasselSpace.s2),
          second,
        ],
      );
    }
    return Row(
      children: [
        Expanded(flex: 2, child: second),
        const SizedBox(width: WasselSpace.s3),
        Expanded(flex: 3, child: main),
      ],
    );
  }
}

/// The words of a button, or a spinner while its action is under way.
class ButtonLabel extends StatelessWidget {
  const ButtonLabel(this.label, {super.key, required this.busy});

  final String label;
  final bool busy;

  @override
  Widget build(BuildContext context) => busy
      ? const SizedBox.square(
          dimension: 22,
          child: CircularProgressIndicator(strokeWidth: 2.5),
        )
      : Text(label, textAlign: TextAlign.center);
}

/// Cash stands out only when there is some to take: an order paid online has none.
Tone cashTone(String minor) =>
    BigInt.parse(minor) == BigInt.zero ? Tone.neutral : Tone.waiting;

/// An amount of money that matters at a glance: its name above, the figure large, and what to
/// know about it below.
class MoneyBlock extends StatelessWidget {
  const MoneyBlock({
    super.key,
    required this.label,
    required this.amount,
    required this.icon,
    this.amountKey,
    this.tone = Tone.waiting,
    this.notes = const [],
  });

  final String label;
  final String amount;
  final IconData icon;
  final Key? amountKey;
  final Tone tone;
  final List<Widget> notes;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = toneColors(context, tone);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: colors.background,
        borderRadius: BorderRadius.circular(WasselRadius.control),
      ),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(icon, color: colors.foreground, size: 26),
            const SizedBox(width: WasselSpace.s3),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(label, style: theme.textTheme.bodySmall),
                  Text(
                    amount,
                    key: amountKey,
                    style: theme.textTheme.titleLarge,
                  ),
                  ...notes,
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// A line of a list with an amount at its end. Both sides wrap when the text is large.
class AmountTile extends StatelessWidget {
  const AmountTile({
    super.key,
    required this.title,
    required this.amount,
    this.subtitle,
    this.titleKey,
    this.amountKey,
  });

  final String title;
  final String amount;
  final String? subtitle;
  final Key? titleKey;
  final Key? amountKey;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final below = subtitle;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: WasselSpace.s3),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            flex: 3,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title, key: titleKey),
                if (below != null && below.isNotEmpty)
                  Text(
                    below,
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(width: WasselSpace.s3),
          Expanded(
            flex: 2,
            child: Text(
              amount,
              key: amountKey,
              textAlign: TextAlign.end,
              style: theme.textTheme.titleSmall,
            ),
          ),
        ],
      ),
    );
  }
}
