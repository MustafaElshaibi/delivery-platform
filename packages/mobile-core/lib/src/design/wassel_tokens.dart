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
    required this.deep,
    required this.onDeep,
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
    required this.tileCream,
    required this.tilePeach,
    required this.tileButter,
    required this.tileMint,
  });

  static const light = WasselColors(
    bg: 0xFFFBF7F2,
    surface: 0xFFFFFFFF,
    surfaceSunken: 0xFFF4EDE3,
    text: 0xFF231714,
    textMuted: 0xFF665349,
    border: 0xFFE9DED0,
    borderStrong: 0xFF7F6D62,
    primary: 0xFFD13B00,
    primaryStrong: 0xFFAB3601,
    onPrimary: 0xFFFFFFFF,
    primarySoft: 0xFFFFE6D7,
    header: 0xFFFF5A00,
    onHeader: 0xFFFFFFFF,
    deep: 0xFF411517,
    onDeep: 0xFFF4EDE3,
    accent: 0xFFFFC629,
    onAccent: 0xFF170E0C,
    success: 0xFF0A7442,
    successSoft: 0xFFEAF9F0,
    warning: 0xFF8F5B00,
    warningSoft: 0xFFFFF8E3,
    danger: 0xFFC4123A,
    onDanger: 0xFFFFFFFF,
    dangerSoft: 0xFFFFF0F2,
    info: 0xFF0A669C,
    infoSoft: 0xFFEAF6FF,
    tileCream: 0xFFF9EDDB,
    tilePeach: 0xFFFFDCC6,
    tileButter: 0xFFFFE9B0,
    tileMint: 0xFFDDEFD8,
  );

  static const dark = WasselColors(
    bg: 0xFF170E0C,
    surface: 0xFF231714,
    surfaceSunken: 0xFF33241F,
    text: 0xFFFBF7F2,
    textMuted: 0xFFD3C3B3,
    border: 0xFF4A3831,
    borderStrong: 0xFFAC9A8C,
    primary: 0xFFFF8142,
    primaryStrong: 0xFFFFC9AB,
    onPrimary: 0xFF170E0C,
    primarySoft: 0xFF33241F,
    header: 0xFFAB3601,
    onHeader: 0xFFFFFFFF,
    deep: 0xFF5A2022,
    onDeep: 0xFFF4EDE3,
    accent: 0xFFFFC629,
    onAccent: 0xFF170E0C,
    success: 0xFF6FD79B,
    successSoft: 0xFF0C3220,
    warning: 0xFFFFD766,
    warningSoft: 0xFF3A2500,
    danger: 0xFFFF93A4,
    onDanger: 0xFF170E0C,
    dangerSoft: 0xFF43101C,
    info: 0xFF7CC8F8,
    infoSoft: 0xFF0B2D42,
    tileCream: 0xFFF9EDDB,
    tilePeach: 0xFFFFDCC6,
    tileButter: 0xFFFFE9B0,
    tileMint: 0xFFDDEFD8,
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
  final int deep;
  final int onDeep;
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
  final int tileCream;
  final int tilePeach;
  final int tileButter;
  final int tileMint;
}

/// One text style: family, size and line height in logical pixels, weight 100 to 900.
class WasselType {
  const WasselType(this.family, this.size, this.line, this.weight);

  final String family;
  final double size;
  final double line;
  final int weight;

  static const display = WasselType('Readex Pro', 40, 50, 700);
  static const titleLg = WasselType('Readex Pro', 26, 36, 700);
  static const title = WasselType('Readex Pro', 20, 30, 600);
  static const titleSm = WasselType('Readex Pro', 16, 24, 600);
  static const body = WasselType('Readex Pro', 15, 25, 400);
  static const bodySm = WasselType('Readex Pro', 14, 22, 400);
  static const label = WasselType('Readex Pro', 15, 22, 600);
  static const caption = WasselType('Readex Pro', 12.5, 19, 400);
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
  static const double control = 14;
  static const double card = 20;
  static const double sheet = 28;
  static const double full = 999;
}

/// Control heights and the smallest touch target.
abstract final class WasselSize {
  static const double controlSm = 40;
  static const double control = 50;
  static const double controlLg = 56;
  static const double touch = 44;
}

/// Animation lengths. Use zero when the platform asks for reduced motion.
abstract final class WasselMotion {
  static const fast = Duration(milliseconds: 120);
  static const base = Duration(milliseconds: 200);
  static const slow = Duration(milliseconds: 320);
}
