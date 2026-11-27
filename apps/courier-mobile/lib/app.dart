import 'package:cupertino_ui/cupertino_ui.dart'
    show GlobalCupertinoLocalizations;
import 'package:flutter_localizations/flutter_localizations.dart'
    show GlobalWidgetsLocalizations;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import 'core/l10n/app_strings.dart';
import 'core/routing/router.dart';

/// The courier app: Arabic and right-to-left by default, English when the device asks for it.
class CourierApp extends ConsumerWidget {
  const CourierApp({super.key, this.locale});

  /// Forces a language (tests, a future in-app switch); null follows the device.
  final Locale? locale;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return MaterialApp.router(
      onGenerateTitle: (context) => AppStrings.of(context).appTitle,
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
      // A different accent from the customer app, so the two are never confused.
      theme: ThemeData(colorSchemeSeed: const Color(0xFFB45309)),
    );
  }
}
