import 'package:material_ui/material_ui.dart';

/// The bag of the Wassel logo (D-068d), whose two handles and the dip between them draw the
/// shadda of وصّل. Drawn, not an image: sharp at any size and in any colour. The master drawing is
/// `packages/design-system/assets/logos.svg`.
class WasselMark extends StatelessWidget {
  const WasselMark({super.key, required this.size, this.color});

  final double size;

  /// The icon colour around it unless given.
  final Color? color;

  @override
  Widget build(BuildContext context) => CustomPaint(
    size: Size.square(size),
    painter: _MarkPainter(
      color ?? IconTheme.of(context).color ?? Theme.of(context).primaryColor,
    ),
  );
}

/// The bag with the name: وصّل in Arabic (the bag at the right, where reading starts), Wassel
/// otherwise.
class WasselLogo extends StatelessWidget {
  const WasselLogo({
    super.key,
    required this.height,
    required this.semanticLabel,
    this.color,
    this.markColor,
  });

  /// The height of the bag; the name is drawn in proportion.
  final double height;
  final String semanticLabel;
  final Color? color;

  /// The bag's own colour; [color] unless given.
  final Color? markColor;

  @override
  Widget build(BuildContext context) {
    final ink =
        color ?? IconTheme.of(context).color ?? Theme.of(context).primaryColor;
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final box = arabic ? _arabicBox : _latinBox;
    final wordHeight = height * (arabic ? 0.86 : 0.62);
    final word = CustomPaint(
      size: Size(wordHeight * box.width / box.height, wordHeight),
      painter: _WordPainter(ink, arabic: arabic),
    );
    final mark = WasselMark(size: height, color: markColor ?? ink);
    return Semantics(
      label: semanticLabel,
      image: true,
      child: ExcludeSemantics(
        // The order is part of the drawing, not of the text around it.
        child: Directionality(
          textDirection: TextDirection.ltr,
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: arabic
                ? [word, SizedBox(width: height * 0.22), mark]
                : [mark, SizedBox(width: height * 0.22), word],
          ),
        ),
      ),
    );
  }
}

const _arabicBox = Rect.fromLTWH(2, -6, 268, 114);
const _latinBox = Rect.fromLTWH(2, 0, 322, 82);

class _MarkPainter extends CustomPainter {
  const _MarkPainter(this.color);

  final Color color;

  static final _bag = Path()
    ..moveTo(13, 12)
    ..cubicTo(13, 8, 16, 5, 20, 5)
    ..cubicTo(24, 5, 27, 8, 27, 12)
    ..lineTo(27, 25)
    ..arcToPoint(
      const Offset(46, 25),
      radius: const Radius.circular(9.5),
      clockwise: false,
    )
    ..cubicTo(46, 22.5, 47.5, 21, 50, 21)
    ..cubicTo(52.5, 21, 54, 22.5, 54, 25)
    ..arcToPoint(
      const Offset(73, 25),
      radius: const Radius.circular(9.5),
      clockwise: false,
    )
    ..lineTo(73, 12)
    ..cubicTo(73, 8, 76, 5, 80, 5)
    ..cubicTo(84, 5, 87, 8, 87, 12)
    ..lineTo(87, 26)
    ..cubicTo(87, 35, 92, 40, 93, 52)
    ..lineTo(95, 84)
    ..cubicTo(95.5, 91, 91, 96, 84, 96)
    ..lineTo(16, 96)
    ..cubicTo(9, 96, 4.5, 91, 5, 84)
    ..lineTo(7, 52)
    ..cubicTo(8, 40, 13, 35, 13, 26)
    ..close();

  @override
  void paint(Canvas canvas, Size size) {
    canvas
      ..scale(size.width / 100, size.height / 100)
      ..drawPath(
        _bag,
        Paint()
          ..color = color
          ..isAntiAlias = true,
      );
  }

  @override
  bool shouldRepaint(_MarkPainter old) => old.color != color;
}

class _WordPainter extends CustomPainter {
  const _WordPainter(this.color, {required this.arabic});

  final Color color;
  final bool arabic;

  static final _arabic = Path()
    ..addOval(Rect.fromCircle(center: const Offset(243, 48), radius: 17))
    ..moveTo(260, 48)
    ..cubicTo(260, 78, 246, 98, 216, 98)
    ..moveTo(190, 70)
    ..lineTo(62, 70)
    ..moveTo(126, 48)
    ..cubicTo(126, 62, 130, 70, 138, 70)
    ..cubicTo(150, 48, 164, 32, 182, 32)
    ..cubicTo(208, 32, 210, 70, 190, 70)
    ..moveTo(62, 12)
    ..lineTo(62, 72)
    ..cubicTo(62, 106, 12, 106, 12, 74);

  static final _shadda = Path()
    ..moveTo(155, 2)
    ..lineTo(155, 6)
    ..arcToPoint(
      const Offset(171, 6),
      radius: const Radius.circular(8),
      clockwise: false,
    )
    ..lineTo(171, 4)
    ..moveTo(171, 6)
    ..arcToPoint(
      const Offset(187, 6),
      radius: const Radius.circular(8),
      clockwise: false,
    )
    ..lineTo(187, 2);

  static final _latin = Path()
    ..moveTo(10, 38)
    ..lineTo(10, 56)
    ..arcToPoint(
      const Offset(44, 56),
      radius: const Radius.circular(17),
      clockwise: false,
    )
    ..lineTo(44, 46)
    ..moveTo(44, 56)
    ..arcToPoint(
      const Offset(78, 56),
      radius: const Radius.circular(17),
      clockwise: false,
    )
    ..lineTo(78, 38)
    ..addOval(Rect.fromCircle(center: const Offset(116, 55), radius: 18))
    ..moveTo(134, 37)
    ..lineTo(134, 73)
    ..moveTo(188, 42)
    ..cubicTo(180, 35, 160, 35, 160, 46)
    ..cubicTo(160, 58, 188, 52, 188, 64)
    ..cubicTo(188, 76, 166, 76, 157, 68)
    ..moveTo(236, 42)
    ..cubicTo(228, 35, 208, 35, 208, 46)
    ..cubicTo(208, 58, 236, 52, 236, 64)
    ..cubicTo(236, 76, 214, 76, 205, 68)
    ..moveTo(258, 55)
    ..lineTo(294, 55)
    ..arcToPoint(
      const Offset(288, 68),
      radius: const Radius.circular(18),
      largeArc: true,
      clockwise: false,
    )
    ..moveTo(316, 8)
    ..lineTo(316, 66);

  @override
  void paint(Canvas canvas, Size size) {
    final box = arabic ? _arabicBox : _latinBox;
    final pen = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round
      ..strokeWidth = 14;
    canvas
      ..scale(size.width / box.width, size.height / box.height)
      ..translate(-box.left, -box.top)
      ..drawPath(arabic ? _arabic : _latin, pen);
    if (arabic) canvas.drawPath(_shadda, pen..strokeWidth = 8.5);
  }

  @override
  bool shouldRepaint(_WordPainter old) =>
      old.color != color || old.arabic != arabic;
}
