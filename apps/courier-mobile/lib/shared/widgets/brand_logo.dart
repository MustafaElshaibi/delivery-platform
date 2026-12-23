import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';

/// The app's name on the header: the drawn logo with "Courier" beside it while the app is called
/// Wassel, the name in words once the dashboard gives it another one (T-BRAND-003).
class BrandLogo extends ConsumerWidget {
  const BrandLogo({super.key, required this.height});

  final double height;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final branding = ref.watch(brandingProvider);
    final name = appNameOf(branding, Localizations.localeOf(context));
    final palette = context.palette;
    final theme = Theme.of(context);
    if (branding.courierApp != Branding.wassel.courierApp) {
      return Text(
        name,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: theme.textTheme.headlineSmall?.copyWith(color: palette.onHeader),
      );
    }
    return Semantics(
      label: name,
      image: true,
      child: ExcludeSemantics(
        child: FittedBox(
          fit: BoxFit.scaleDown,
          alignment: AlignmentDirectional.centerStart,
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              WasselLogo(
                height: height,
                color: palette.onHeader,
                markColor: palette.accent,
                semanticLabel: name,
              ),
              SizedBox(width: height * 0.3),
              DecoratedBox(
                decoration: BoxDecoration(
                  border: Border.all(color: palette.accent),
                  borderRadius: BorderRadius.circular(WasselRadius.full),
                ),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 2,
                  ),
                  child: Text(
                    AppStrings.of(context).courierTag,
                    style: theme.textTheme.labelMedium?.copyWith(
                      color: palette.accent,
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
