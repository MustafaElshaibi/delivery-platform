import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter/services.dart' show SystemUiOverlayStyle;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/providers.dart';

/// The app's name on the brand colour: the drawn logo while the app is called Wassel, the name
/// in words once the dashboard gives it another one (T-BRAND-003).
class BrandLogo extends ConsumerWidget {
  const BrandLogo({super.key, required this.height});

  final double height;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final branding = ref.watch(brandingProvider);
    final name = appNameOf(branding, Localizations.localeOf(context));
    final color = context.palette.onHeader;
    if (branding.customerApp == Branding.wassel.customerApp) {
      return WasselLogo(height: height, color: color, semanticLabel: name);
    }
    return Text(
      name,
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: Theme.of(context).textTheme.headlineSmall?.copyWith(color: color),
    );
  }
}

/// The rounded brand-coloured band at the top of a screen, under the status bar.
class HeaderBand extends StatelessWidget {
  const HeaderBand({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Material(
        color: palette.header,
        borderRadius: const BorderRadius.vertical(
          bottom: Radius.circular(WasselRadius.sheet),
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
