import 'package:cupertino_ui/cupertino_ui.dart'
    show GlobalCupertinoLocalizations;
import 'package:flutter_localizations/flutter_localizations.dart'
    show GlobalWidgetsLocalizations;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import 'core/l10n/app_strings.dart';
import 'core/l10n/market_language.dart';
import 'core/providers.dart';
import 'core/routing/router.dart';
import 'features/shop_providers.dart';

/// The customer app: Arabic and right-to-left by default, English when the device asks for it,
/// within the languages the delivery address's market offers.
class CustomerApp extends ConsumerWidget {
  const CustomerApp({super.key, this.locale});

  /// Forces a language (tests, a future in-app switch); null follows the device.
  final Locale? locale;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final branding = ref.watch(brandingProvider);
    final market = ref.watch(marketLanguagesProvider).value;
    return MaterialApp.router(
      onGenerateTitle: (context) =>
          appNameOf(branding, Localizations.localeOf(context)),
      routerConfig: ref.watch(routerProvider),
      locale:
          locale ??
          forcedLocale(
            market,
            WidgetsBinding.instance.platformDispatcher.locale,
          ),
      supportedLocales: AppStrings.supportedLocales,
      // Arabic unless the device prefers English.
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
      // Platform colours from the branding (T-BRAND-003).
      theme: ThemeData(colorSchemeSeed: Color(branding.primary)),
    );
  }
}
