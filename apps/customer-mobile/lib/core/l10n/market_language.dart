import 'package:material_ui/material_ui.dart' show Locale;

/// The languages of the market that serves the delivery address (T-GEO-009).
typedef MarketLanguages = ({List<String> offered, String fallback});

/// The language to force, or null to follow the phone: the phone's language when the market
/// offers it, otherwise the market's default.
Locale? forcedLocale(MarketLanguages? market, Locale device) {
  if (market == null) return null;
  // With both offered, a phone set to either is followed as usual.
  if (market.offered.length > 1 &&
      market.offered.contains(device.languageCode)) {
    return null;
  }
  return Locale(
    market.offered.contains(device.languageCode)
        ? device.languageCode
        : market.fallback,
  );
}
