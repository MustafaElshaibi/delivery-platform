import 'app_strings.dart';

/// The Arabic name when the app is in Arabic and the merchant gave one, otherwise the name.
String localizedName(AppStrings strings, String name, String? nameAr) {
  final ar = nameAr?.trim();
  return strings.locale.languageCode == 'ar' && ar != null && ar.isNotEmpty
      ? ar
      : name;
}
