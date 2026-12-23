import 'package:dp_mobile_core/design.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';

/// A white rounded block on the page background, with an optional heading.
class Panel extends StatelessWidget {
  const Panel({
    super.key,
    required this.child,
    this.title,
    this.color,
    this.padding = const EdgeInsets.all(WasselSpace.s4),
  });

  final String? title;
  final Widget child;
  final Color? color;
  final EdgeInsetsGeometry padding;

  @override
  Widget build(BuildContext context) {
    final heading = title;
    return Card(
      color: color,
      margin: EdgeInsets.zero,
      child: Padding(
        padding: padding,
        child: heading == null
            ? child
            : Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Semantics(
                    header: true,
                    child: Text(
                      heading,
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                  ),
                  const SizedBox(height: WasselSpace.s3),
                  child,
                ],
              ),
      ),
    );
  }
}

/// What a [StatusPill] or notice says about its subject. The words carry the meaning; the
/// colour only repeats it.
enum Tone { good, waiting, bad, neutral }

({Color background, Color foreground}) toneColors(
  BuildContext context,
  Tone tone,
) {
  final p = context.palette;
  final scheme = Theme.of(context).colorScheme;
  return switch (tone) {
    Tone.good => (background: p.successSoft, foreground: p.success),
    Tone.waiting => (background: p.warningSoft, foreground: p.warning),
    Tone.bad => (background: p.dangerSoft, foreground: p.danger),
    Tone.neutral => (background: p.sunken, foreground: scheme.onSurface),
  };
}

/// A short state in words on a soft colour.
class StatusPill extends StatelessWidget {
  const StatusPill({super.key, required this.label, this.tone = Tone.neutral});

  final String label;
  final Tone tone;

  @override
  Widget build(BuildContext context) {
    final colors = toneColors(context, tone);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: colors.background,
        borderRadius: BorderRadius.circular(WasselRadius.full),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
        child: Text(
          label,
          style: Theme.of(context).textTheme.labelMedium
              ?.copyWith(color: colors.foreground),
        ),
      ),
    );
  }
}

/// A message across the page (closed store, changed quote, unconfirmed phone).
class Notice extends StatelessWidget {
  const Notice({
    super.key,
    required this.message,
    this.icon = Icons.info_outline_rounded,
    this.tone = Tone.waiting,
    this.action,
  });

  final String message;
  final IconData icon;
  final Tone tone;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    final colors = toneColors(context, tone);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: colors.background,
        borderRadius: BorderRadius.circular(WasselRadius.control),
      ),
      child: Padding(
        padding: const EdgeInsetsDirectional.fromSTEB(14, 10, 10, 10),
        child: Row(
          children: [
            Icon(icon, color: colors.foreground, size: 22),
            const SizedBox(width: WasselSpace.s3),
            Expanded(
              child: Text(
                message,
                style: Theme.of(context).textTheme.bodySmall
                    ?.copyWith(color: Theme.of(context).colorScheme.onSurface),
              ),
            ),
            if (action != null) ...[
              const SizedBox(width: WasselSpace.s2),
              action!,
            ],
          ],
        ),
      ),
    );
  }
}

/// A coloured square with an icon, standing in where the API has no picture.
class IconTile extends StatelessWidget {
  const IconTile({
    super.key,
    required this.icon,
    required this.color,
    this.size = 48,
  });

  final IconData icon;
  final Color color;
  final double size;

  @override
  Widget build(BuildContext context) => Container(
    width: size,
    height: size,
    decoration: BoxDecoration(
      color: color,
      borderRadius: BorderRadius.circular(
        size >= 64 ? WasselRadius.card - 4 : WasselRadius.control,
      ),
    ),
    child: Icon(icon, size: size * 0.46, color: context.palette.onTile),
  );
}

/// Minus, the number, plus. A null callback disables its button.
class QuantityStepper extends StatelessWidget {
  const QuantityStepper({
    super.key,
    required this.quantity,
    required this.onLess,
    required this.onMore,
    this.lessKey,
    this.moreKey,
    this.numberKey,
    this.removes = false,
  });

  final int quantity;
  final VoidCallback? onLess;
  final VoidCallback? onMore;
  final Key? lessKey;
  final Key? moreKey;
  final Key? numberKey;

  /// The minus button takes the line away (the last one of it).
  final bool removes;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: context.palette.sunken,
        borderRadius: BorderRadius.circular(WasselRadius.full),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          IconButton(
            key: lessKey,
            tooltip: removes ? s.remove : s.decrease,
            onPressed: onLess,
            icon: Icon(
              removes ? Icons.delete_outline_rounded : Icons.remove_rounded,
              size: 20,
            ),
          ),
          ConstrainedBox(
            constraints: const BoxConstraints(minWidth: 24),
            child: Text(
              '$quantity',
              key: numberKey,
              textAlign: TextAlign.center,
              style: theme.textTheme.titleMedium,
            ),
          ),
          IconButton(
            key: moreKey,
            tooltip: s.increase,
            onPressed: onMore,
            icon: Icon(
              Icons.add_rounded,
              size: 20,
              color: onMore == null ? null : theme.colorScheme.primary,
            ),
          ),
        ],
      ),
    );
  }
}

/// The bar at the bottom of a screen that holds its main action.
class ActionBar extends StatelessWidget {
  const ActionBar({super.key, required this.children});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) => DecoratedBox(
    decoration: BoxDecoration(
      color: Theme.of(context).colorScheme.surface,
      borderRadius: const BorderRadius.vertical(
        top: Radius.circular(WasselRadius.card),
      ),
      border: Border(top: BorderSide(color: context.palette.border)),
    ),
    child: SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: children,
        ),
      ),
    ),
  );
}

/// One product line of a quote or an order, with the amount the server gave it.
class OrderLine extends StatelessWidget {
  const OrderLine({
    super.key,
    required this.quantity,
    required this.name,
    required this.choices,
    required this.amount,
  });

  final int quantity;
  final String name;
  final List<String> choices;
  final String amount;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: WasselSpace.s1),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            '$quantity × ',
            style: TextStyle(
              color: theme.colorScheme.primary,
              fontWeight: FontWeight.w600,
            ),
          ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(name),
                if (choices.isNotEmpty)
                  Text(
                    choices.join(' · '),
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(width: WasselSpace.s3),
          Text(amount),
        ],
      ),
    );
  }
}
