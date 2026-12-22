// Generated from packages/design-system/tokens/tokens.json (pnpm generate). Do not edit.

/// Colours of one theme as ARGB values (`Color(colors.primary)`), like `Branding`.
class WasselColors {
  const WasselColors({
    required this.bg,
    required this.surface,
    required this.surfaceSunken,
    required this.text,
    required this.textMuted,
    required this.border,
    required this.borderStrong,
    required this.primary,
    required this.primaryStrong,
    required this.onPrimary,
    required this.primarySoft,
    required this.header,
    required this.onHeader,
    required this.accent,
    required this.onAccent,
    required this.success,
    required this.successSoft,
    required this.warning,
    required this.warningSoft,
    required this.danger,
    required this.onDanger,
    required this.dangerSoft,
    required this.info,
    required this.infoSoft,
    required this.paneFood,
    required this.paneGrocery,
    required this.panePharmacy,
    required this.paneSweets,
    required this.paneParcel,
  });

  static const light = WasselColors(
    bg: 0xFFF6F6F8,
    surface: 0xFFFFFFFF,
    surfaceSunken: 0xFFEDEDF1,
    text: 0xFF1A1A23,
    textMuted: 0xFF545463,
    border: 0xFFDEDEE5,
    borderStrong: 0xFF6E6E7E,
    primary: 0xFF2438D1,
    primaryStrong: 0xFF1B2BA8,
    onPrimary: 0xFFFFFFFF,
    primarySoft: 0xFFEEF1FF,
    header: 0xFF2438D1,
    onHeader: 0xFFFFFFFF,
    accent: 0xFFFFC629,
    onAccent: 0xFF101017,
    success: 0xFF0A7442,
    successSoft: 0xFFEAF9F0,
    warning: 0xFF8F5B00,
    warningSoft: 0xFFFFF8E3,
    danger: 0xFFC4123A,
    onDanger: 0xFFFFFFFF,
    dangerSoft: 0xFFFFF0F2,
    info: 0xFF0A669C,
    infoSoft: 0xFFEAF6FF,
    paneFood: 0xFFE32148,
    paneGrocery: 0xFF12A05B,
    panePharmacy: 0xFF1194DB,
    paneSweets: 0xFFFFC629,
    paneParcel: 0xFF5F74F7,
  );

  static const dark = WasselColors(
    bg: 0xFF101017,
    surface: 0xFF1A1A23,
    surfaceSunken: 0xFF272732,
    text: 0xFFF6F6F8,
    textMuted: 0xFFC4C4CF,
    border: 0xFF3D3D4A,
    borderStrong: 0xFF9E9EAD,
    primary: 0xFF8E9FFF,
    primaryStrong: 0xFFB9C4FF,
    onPrimary: 0xFF101017,
    primarySoft: 0xFF272732,
    header: 0xFF16227F,
    onHeader: 0xFFFFFFFF,
    accent: 0xFFFFC629,
    onAccent: 0xFF101017,
    success: 0xFF6FD79B,
    successSoft: 0xFF0C3220,
    warning: 0xFFFFD766,
    warningSoft: 0xFF3A2500,
    danger: 0xFFFF93A4,
    onDanger: 0xFF101017,
    dangerSoft: 0xFF43101C,
    info: 0xFF7CC8F8,
    infoSoft: 0xFF0B2D42,
    paneFood: 0xFFE32148,
    paneGrocery: 0xFF12A05B,
    panePharmacy: 0xFF1194DB,
    paneSweets: 0xFFFFC629,
    paneParcel: 0xFF5F74F7,
  );

  final int bg;
  final int surface;
  final int surfaceSunken;
  final int text;
  final int textMuted;
  final int border;
  final int borderStrong;
  final int primary;
  final int primaryStrong;
  final int onPrimary;
  final int primarySoft;
  final int header;
  final int onHeader;
  final int accent;
  final int onAccent;
  final int success;
  final int successSoft;
  final int warning;
  final int warningSoft;
  final int danger;
  final int onDanger;
  final int dangerSoft;
  final int info;
  final int infoSoft;
  final int paneFood;
  final int paneGrocery;
  final int panePharmacy;
  final int paneSweets;
  final int paneParcel;
}

/// One text style: family, size and line height in logical pixels, weight 100 to 900.
class WasselType {
  const WasselType(this.family, this.size, this.line, this.weight);

  final String family;
  final double size;
  final double line;
  final int weight;

  static const display = WasselType('Alexandria', 40, 50, 700);
  static const titleLg = WasselType('Alexandria', 28, 38, 700);
  static const title = WasselType('Alexandria', 21, 30, 600);
  static const titleSm = WasselType('Alexandria', 17, 26, 600);
  static const body = WasselType('IBM Plex Sans Arabic', 16, 26, 400);
  static const bodySm = WasselType('IBM Plex Sans Arabic', 14, 22, 400);
  static const label = WasselType('IBM Plex Sans Arabic', 15, 22, 600);
  static const caption = WasselType('IBM Plex Sans Arabic', 13, 20, 500);
}

/// Spacing steps.
abstract final class WasselSpace {
  static const double s1 = 4;
  static const double s2 = 8;
  static const double s3 = 12;
  static const double s4 = 16;
  static const double s5 = 20;
  static const double s6 = 24;
  static const double s8 = 32;
  static const double s10 = 40;
  static const double s12 = 48;
  static const double s16 = 64;
}

/// Corner radii.
abstract final class WasselRadius {
  static const double sm = 8;
  static const double control = 12;
  static const double card = 18;
  static const double sheet = 28;
  static const double full = 999;
}

/// Control heights and the smallest touch target.
abstract final class WasselSize {
  static const double controlSm = 36;
  static const double control = 48;
  static const double controlLg = 56;
  static const double touch = 44;
}

/// Animation lengths. Use zero when the platform asks for reduced motion.
abstract final class WasselMotion {
  static const fast = Duration(milliseconds: 120);
  static const base = Duration(milliseconds: 200);
  static const slow = Duration(milliseconds: 320);
}
