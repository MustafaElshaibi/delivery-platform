import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:cupertino_ui/cupertino_ui.dart'
    show GlobalCupertinoLocalizations;
import 'package:flutter_localizations/flutter_localizations.dart'
    show GlobalWidgetsLocalizations;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import 'core/l10n/app_strings.dart';
import 'core/providers.dart';
import 'core/routing/router.dart';

/// The courier app: Arabic and right-to-left by default, English when the device asks for it.
class CourierApp extends ConsumerWidget {
  const CourierApp({super.key, this.locale});

  /// Forces a language (tests, a future in-app switch); null follows the device.
  final Locale? locale;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final branding = ref.watch(brandingProvider);
    return MaterialApp.router(
      onGenerateTitle: (context) =>
          appNameOf(branding, Localizations.localeOf(context)),
      routerConfig: ref.watch(routerProvider),
      locale: locale,
      supportedLocales: AppStrings.supportedLocales,
      localeResolutionCallback: (device, supported) =>
          device?.languageCode == 'en'
          ? const Locale('en')
          : const Locale('ar'),
      localizationsDelegates: const [
        AppStrings.delegate,
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      // The design system's look (T-DESIGN-003) with the courier app's own header: burgundy, or
      // the dashboard's accent colour once one is set, so the two apps are never confused
      // (T-BRAND-003).
      theme: WasselTheme.light(branding, ClientApp.courier),
      darkTheme: WasselTheme.dark(branding, ClientApp.courier),
    );
  }
}
