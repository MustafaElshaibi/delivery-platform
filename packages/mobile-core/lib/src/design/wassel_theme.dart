import 'package:flutter/services.dart' show SystemUiOverlayStyle;
import 'package:material_ui/material_ui.dart';

import '../branding/branding.dart';
import '../config/api_config.dart';
import 'wassel_tokens.dart';

/// The design colours Material's [ColorScheme] has no role for. Read with `context.palette`.
@immutable
class WasselPalette extends ThemeExtension<WasselPalette> {
  const WasselPalette({
    required this.header,
    required this.onHeader,
    required this.deep,
    required this.onDeep,
    required this.accent,
    required this.onAccent,
    required this.muted,
    required this.sunken,
    required this.border,
    required this.success,
    required this.successSoft,
    required this.warning,
    required this.warningSoft,
    required this.danger,
    required this.dangerSoft,
    required this.info,
    required this.infoSoft,
    required this.tileCream,
    required this.tilePeach,
    required this.tileButter,
    required this.tileMint,
    required this.onTile,
  });

  factory WasselPalette.of(WasselColors c) => WasselPalette(
    header: Color(c.header),
    onHeader: Color(c.onHeader),
    deep: Color(c.deep),
    onDeep: Color(c.onDeep),
    accent: Color(c.accent),
    onAccent: Color(c.onAccent),
    muted: Color(c.textMuted),
    sunken: Color(c.surfaceSunken),
    border: Color(c.border),
    success: Color(c.success),
    successSoft: Color(c.successSoft),
    warning: Color(c.warning),
    warningSoft: Color(c.warningSoft),
    danger: Color(c.danger),
    dangerSoft: Color(c.dangerSoft),
    info: Color(c.info),
    infoSoft: Color(c.infoSoft),
    tileCream: Color(c.tileCream),
    tilePeach: Color(c.tilePeach),
    tileButter: Color(c.tileButter),
    tileMint: Color(c.tileMint),
    // The picture tiles keep their light colours in the dark theme.
    onTile: Color(WasselColors.light.deep),
  );

  /// The band at the top of a screen. White on it passes for icons and for text of 19 px bold
  /// or larger only (3.1:1): smaller text goes on a surface.
  final Color header;
  final Color onHeader;
  final Color deep;
  final Color onDeep;
  final Color accent;
  final Color onAccent;
  final Color muted;
  final Color sunken;
  final Color border;
  final Color success;
  final Color successSoft;
  final Color warning;
  final Color warningSoft;
  final Color danger;
  final Color dangerSoft;
  final Color info;
  final Color infoSoft;
  final Color tileCream;
  final Color tilePeach;
  final Color tileButter;
  final Color tileMint;

  /// Text and icons on any of the four tiles.
  final Color onTile;

  @override
  WasselPalette copyWith({
    Color? header,
    Color? onHeader,
    Color? deep,
    Color? onDeep,
    Color? accent,
    Color? onAccent,
  }) => WasselPalette(
    header: header ?? this.header,
    onHeader: onHeader ?? this.onHeader,
    deep: deep ?? this.deep,
    onDeep: onDeep ?? this.onDeep,
    accent: accent ?? this.accent,
    onAccent: onAccent ?? this.onAccent,
    muted: muted,
    sunken: sunken,
    border: border,
    success: success,
    successSoft: successSoft,
    warning: warning,
    warningSoft: warningSoft,
    danger: danger,
    dangerSoft: dangerSoft,
    info: info,
    infoSoft: infoSoft,
    tileCream: tileCream,
    tilePeach: tilePeach,
    tileButter: tileButter,
    tileMint: tileMint,
    onTile: onTile,
  );

  /// Themes change with the phone's setting only: no need to blend every colour.
  @override
  WasselPalette lerp(WasselPalette? other, double t) =>
      other == null || t < 0.5 ? this : other;
}

extension WasselContext on BuildContext {
  /// The design colours of the current theme; the light ones under a theme without them.
  WasselPalette get palette =>
      Theme.of(this).extension<WasselPalette>() ??
      WasselPalette.of(WasselColors.light);
}

/// The Material theme of the design system, so ordinary Material widgets already look right.
abstract final class WasselTheme {
  static const fontFamily = 'packages/dp_mobile_core/Readex Pro';

  /// [app] picks the header: orange in the customer app, burgundy in the courier app, so that
  /// the two are never confused (T-BRAND-003).
  static ThemeData light([
    Branding branding = Branding.wassel,
    ClientApp app = ClientApp.customer,
  ]) => _build(WasselColors.light, Brightness.light, branding, app);

  static ThemeData dark([
    Branding branding = Branding.wassel,
    ClientApp app = ClientApp.customer,
  ]) => _build(WasselColors.dark, Brightness.dark, branding, app);

  /// The dashboard's colour for [app], or null when the dashboard still has the platform's
  /// default, which says nothing about the owner's wishes, so the design's palette stays. The
  /// courier app follows the accent instead of the primary colour (T-BRAND-003).
  static Color? ownColour(Branding branding, ClientApp app) {
    final (own, untouched) = switch (app) {
      ClientApp.customer => (branding.primary, Branding.wassel.primary),
      ClientApp.courier => (branding.accent, Branding.wassel.accent),
    };
    return own == untouched ? null : Color(own);
  }

  static ThemeData _build(
    WasselColors c,
    Brightness b,
    Branding branding,
    ClientApp app,
  ) {
    var palette = WasselPalette.of(c);
    if (app == ClientApp.courier) {
      palette = palette.copyWith(
        header: palette.deep,
        onHeader: palette.onDeep,
      );
    }
    var scheme = ColorScheme(
      brightness: b,
      primary: Color(c.primary),
      onPrimary: Color(c.onPrimary),
      primaryContainer: Color(c.primarySoft),
      onPrimaryContainer: Color(c.primaryStrong),
      secondary: Color(c.deep),
      onSecondary: Color(c.onDeep),
      secondaryContainer: Color(c.surfaceSunken),
      onSecondaryContainer: Color(c.text),
      tertiary: Color(c.info),
      onTertiary: Color(c.surface),
      tertiaryContainer: Color(c.warningSoft),
      onTertiaryContainer: Color(c.text),
      error: Color(c.danger),
      onError: Color(c.onDanger),
      errorContainer: Color(c.dangerSoft),
      onErrorContainer: Color(c.danger),
      surface: Color(c.surface),
      onSurface: Color(c.text),
      onSurfaceVariant: Color(c.textMuted),
      surfaceContainerLowest: Color(c.surface),
      surfaceContainerLow: Color(c.surface),
      surfaceContainer: Color(c.surface),
      surfaceContainerHigh: Color(c.surface),
      surfaceContainerHighest: Color(c.surfaceSunken),
      outline: Color(c.borderStrong),
      outlineVariant: Color(c.border),
      inverseSurface: Color(c.deep),
      onInverseSurface: Color(c.onDeep),
      inversePrimary: Color(c.accent),
      surfaceTint: Colors.transparent,
    );
    final ownColour = WasselTheme.ownColour(branding, app);
    if (ownColour != null) {
      // The seed picks readable shades of whatever colour was typed in the dashboard.
      final own = ColorScheme.fromSeed(seedColor: ownColour, brightness: b);
      scheme = scheme.copyWith(
        primary: own.primary,
        onPrimary: own.onPrimary,
        primaryContainer: own.primaryContainer,
        onPrimaryContainer: own.onPrimaryContainer,
      );
      palette = palette.copyWith(header: own.primary, onHeader: own.onPrimary);
      if (app == ClientApp.courier) {
        // The switch to go online stands on the header, so it cannot stay honey on any colour.
        palette = palette.copyWith(
          accent: own.onPrimary,
          onAccent: own.primary,
        );
      }
    }
    final text = _text(scheme.onSurface);
    final bg = Color(c.bg);
    const pill = StadiumBorder();
    final field = BorderRadius.circular(WasselRadius.control);
    OutlineInputBorder line(Color color, [double width = 1]) =>
        OutlineInputBorder(
          borderRadius: field,
          borderSide: BorderSide(color: color, width: width),
        );
    const buttonSize = Size(64, WasselSize.control);
    const buttonPadding = EdgeInsets.symmetric(horizontal: WasselSpace.s6);

    return ThemeData(
      useMaterial3: true,
      brightness: b,
      colorScheme: scheme,
      fontFamily: fontFamily,
      textTheme: text,
      scaffoldBackgroundColor: bg,
      extensions: [palette],
      appBarTheme: AppBarThemeData(
        backgroundColor: bg,
        foregroundColor: scheme.onSurface,
        elevation: 0,
        scrolledUnderElevation: 0,
        titleTextStyle: text.titleLarge,
        systemOverlayStyle: b == Brightness.light
            ? SystemUiOverlayStyle.dark
            : SystemUiOverlayStyle.light,
      ),
      filledButtonTheme: FilledButtonThemeData(
        style: FilledButton.styleFrom(
          minimumSize: buttonSize,
          padding: buttonPadding,
          shape: pill,
          textStyle: text.labelLarge,
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          minimumSize: buttonSize,
          padding: buttonPadding,
          shape: pill,
          foregroundColor: scheme.onSurface,
          side: BorderSide(color: scheme.outline),
          textStyle: text.labelLarge,
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(
          minimumSize: const Size(48, WasselSize.touch),
          padding: const EdgeInsets.symmetric(horizontal: WasselSpace.s3),
          shape: pill,
          textStyle: text.labelLarge,
        ),
      ),
      floatingActionButtonTheme: FloatingActionButtonThemeData(
        backgroundColor: scheme.primary,
        foregroundColor: scheme.onPrimary,
        elevation: 0,
        focusElevation: 0,
        hoverElevation: 0,
        highlightElevation: 0,
        shape: pill,
        extendedTextStyle: text.labelLarge,
      ),
      cardTheme: CardThemeData(
        color: scheme.surface,
        elevation: 0,
        margin: const EdgeInsets.symmetric(vertical: 6),
        clipBehavior: Clip.antiAlias,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(WasselRadius.card),
        ),
      ),
      inputDecorationTheme: InputDecorationThemeData(
        filled: true,
        fillColor: scheme.surface,
        contentPadding: const EdgeInsets.symmetric(
          horizontal: WasselSpace.s4,
          vertical: WasselSpace.s3 + 2,
        ),
        border: line(scheme.outline),
        enabledBorder: line(scheme.outline),
        focusedBorder: line(scheme.primary, 2),
        errorBorder: line(scheme.error),
        focusedErrorBorder: line(scheme.error, 2),
        helperMaxLines: 3,
        errorMaxLines: 3,
      ),
      segmentedButtonTheme: SegmentedButtonThemeData(
        style: SegmentedButton.styleFrom(
          minimumSize: buttonSize,
          shape: pill,
          backgroundColor: scheme.surface,
          foregroundColor: scheme.onSurface,
          selectedBackgroundColor: palette.deep,
          selectedForegroundColor: palette.onDeep,
          side: BorderSide(color: scheme.outlineVariant),
          textStyle: text.labelLarge,
        ),
      ),
      chipTheme: ChipThemeData(
        shape: pill,
        side: BorderSide(color: scheme.outlineVariant),
        backgroundColor: scheme.surface,
        selectedColor: palette.deep,
        checkmarkColor: palette.onDeep,
        showCheckmark: false,
        labelStyle: text.labelMedium?.copyWith(
          fontSize: WasselType.bodySm.size,
          color: WidgetStateColor.resolveWith(
            (states) => states.contains(WidgetState.selected)
                ? palette.onDeep
                : scheme.onSurface,
          ),
        ),
        padding: const EdgeInsets.symmetric(
          horizontal: WasselSpace.s2,
          vertical: WasselSpace.s2,
        ),
      ),
      navigationBarTheme: NavigationBarThemeData(
        height: 68,
        backgroundColor: scheme.surface,
        elevation: 0,
        indicatorColor: scheme.primaryContainer,
        iconTheme: WidgetStateProperty.resolveWith(
          (states) => IconThemeData(
            color: states.contains(WidgetState.selected)
                ? scheme.onPrimaryContainer
                : scheme.onSurfaceVariant,
          ),
        ),
        labelTextStyle: WidgetStateProperty.resolveWith(
          (states) => text.labelMedium?.copyWith(
            color: states.contains(WidgetState.selected)
                ? scheme.onSurface
                : scheme.onSurfaceVariant,
          ),
        ),
      ),
      listTileTheme: ListTileThemeData(
        iconColor: scheme.onSurfaceVariant,
        titleTextStyle: text.bodyLarge?.copyWith(fontWeight: FontWeight.w500),
        subtitleTextStyle: text.bodySmall?.copyWith(
          color: scheme.onSurfaceVariant,
        ),
      ),
      dividerTheme: DividerThemeData(color: scheme.outlineVariant, space: 1),
      bottomSheetTheme: BottomSheetThemeData(
        backgroundColor: bg,
        modalBackgroundColor: bg,
        dragHandleColor: scheme.outline,
        clipBehavior: Clip.antiAlias,
        shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.vertical(
            top: Radius.circular(WasselRadius.sheet),
          ),
        ),
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: scheme.surface,
        titleTextStyle: text.titleLarge,
        contentTextStyle: text.bodyMedium,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(WasselRadius.sheet),
        ),
      ),
      snackBarTheme: SnackBarThemeData(
        behavior: SnackBarBehavior.floating,
        backgroundColor: palette.deep,
        contentTextStyle: text.bodyMedium?.copyWith(color: palette.onDeep),
        actionTextColor: palette.accent,
        shape: RoundedRectangleBorder(borderRadius: field),
      ),
      bannerTheme: MaterialBannerThemeData(
        backgroundColor: palette.warningSoft,
        contentTextStyle: text.bodyMedium,
        dividerColor: Colors.transparent,
      ),
      progressIndicatorTheme: ProgressIndicatorThemeData(color: scheme.primary),
    );
  }

  static TextTheme _text(Color color) {
    TextStyle style(WasselType t, [int? weight]) => TextStyle(
      fontFamily: fontFamily,
      fontSize: t.size,
      height: t.line / t.size,
      leadingDistribution: TextLeadingDistribution.even,
      fontWeight: FontWeight.values[(weight ?? t.weight) ~/ 100 - 1],
      // Letter spacing would break the joins of Arabic letters.
      letterSpacing: 0,
      color: color,
    );
    return TextTheme(
      displayLarge: style(WasselType.display),
      displayMedium: style(WasselType.display),
      displaySmall: style(WasselType.titleLg),
      headlineLarge: style(WasselType.titleLg),
      headlineMedium: style(WasselType.titleLg),
      headlineSmall: style(WasselType.titleLg),
      titleLarge: style(WasselType.title),
      titleMedium: style(WasselType.titleSm),
      titleSmall: style(WasselType.label),
      bodyLarge: style(WasselType.body),
      bodyMedium: style(WasselType.body),
      bodySmall: style(WasselType.bodySm),
      labelLarge: style(WasselType.label),
      labelMedium: style(WasselType.caption, 600),
      labelSmall: style(WasselType.caption),
    );
  }
}
