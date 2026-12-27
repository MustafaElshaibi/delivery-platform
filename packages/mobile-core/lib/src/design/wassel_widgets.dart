import 'package:flutter/services.dart' show SystemUiOverlayStyle;
import 'package:material_ui/material_ui.dart';

import 'wassel_logo.dart';
import 'wassel_motion.dart';
import 'wassel_theme.dart';
import 'wassel_tokens.dart';

// The pieces both apps build their screens from. They hold no text of their own: every app has
// its own strings.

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

/// The rounded brand-coloured band at the top of a screen, under the status bar.
class HeaderBand extends StatelessWidget {
  const HeaderBand({super.key, required this.child, this.continues = false});

  final Widget child;

  /// The band goes on below, in what scrolls: its lower edge is then straight.
  final bool continues;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Material(
        color: palette.header,
        borderRadius: BorderRadius.vertical(
          bottom: Radius.circular(continues ? 0 : WasselRadius.sheet),
        ),
        child: IconTheme.merge(
          data: IconThemeData(color: palette.onHeader),
          child: SafeArea(
            bottom: false,
            child: SizedBox(width: double.infinity, child: child),
          ),
        ),
      ),
    );
  }
}

/// A centred message with an optional action, for empty states. The bag of the logo stands above
/// it unless another [picture] is given. Scrolls when there is little room.
class EmptyPanel extends StatelessWidget {
  const EmptyPanel({
    super.key,
    required this.message,
    this.title,
    this.action,
    this.picture,
    this.searching = false,
  });

  final String? title;
  final String message;
  final Widget? action;
  final Widget? picture;

  /// Something is being looked for: rings spread from the picture for a while.
  final bool searching;

  @override
  Widget build(BuildContext context) {
    final heading = title;
    final theme = Theme.of(context);
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(WasselSpace.s6),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 360),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              ExcludeSemantics(
                child: searching
                    ? Ripples(child: _picture(context))
                    : _picture(context),
              ),
              const SizedBox(height: WasselSpace.s5),
              if (heading != null) ...[
                Text(
                  heading,
                  style: theme.textTheme.titleLarge,
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: WasselSpace.s2),
              ],
              Text(
                message,
                textAlign: TextAlign.center,
                style: theme.textTheme.bodyMedium?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
              if (action != null) ...[
                const SizedBox(height: WasselSpace.s5),
                action!,
              ],
            ],
          ),
        ),
      ),
    );
  }

  Widget _picture(BuildContext context) => Container(
    width: 104,
    height: 104,
    alignment: Alignment.center,
    decoration: BoxDecoration(
      color: context.palette.tilePeach,
      shape: BoxShape.circle,
    ),
    child: picture ?? WasselMark(size: 52, color: context.palette.onTile),
  );
}
