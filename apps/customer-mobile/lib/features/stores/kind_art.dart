import 'package:material_ui/material_ui.dart';

/// Wassel's own drawing of a store kind, from the type's icon key (ADR-0046). It sits on the
/// kind's tile, which has the same colours in both themes. A key this version does not know gets
/// a shop front. The kind's name is always written next to it, so screen readers skip it.
class KindArt extends StatelessWidget {
  const KindArt({super.key, required this.iconKey, required this.size});

  final String iconKey;
  final double size;

  @override
  Widget build(BuildContext context) => ExcludeSemantics(
    child: CustomPaint(size: Size.square(size), painter: _KindPainter(iconKey)),
  );
}

const _ink = Color(0xFF411517);
const _orange = Color(0xFFFF5A00);
const _amber = Color(0xFFE98A2B);
const _bun = Color(0xFFF2A548);
const _honey = Color(0xFFFFC629);
const _red = Color(0xFFD8362A);
const _green = Color(0xFF4C9A3C);
const _leaf = Color(0xFF8CC63F);
const _cream = Color(0xFFFFF8EC);
const _brown = Color(0xFF6B3A20);
const _steel = Color(0xFFB9C3CC);
const _sky = Color(0xFF7CC8F8);
const _pink = Color(0xFFF48FA6);

/// Draws on a square of 64.
class _KindPainter extends CustomPainter {
  const _KindPainter(this.iconKey);

  final String iconKey;

  @override
  void paint(Canvas canvas, Size size) {
    canvas
      ..save()
      ..scale(size.width / 64);
    // The ground everything stands on.
    canvas.drawOval(
      const Rect.fromLTWH(10, 56, 44, 6),
      Paint()..color = _ink.withValues(alpha: 0.12),
    );
    // Its side, in shade: the same drawing a few steps down and away, so it stands off the tile.
    canvas.saveLayer(
      const Rect.fromLTWH(-4, -4, 74, 74),
      Paint()
        ..colorFilter = ColorFilter.mode(
          _ink.withValues(alpha: 0.5),
          BlendMode.srcATop,
        ),
    );
    for (final step in const [2.4, 1.6, 0.8]) {
      canvas
        ..save()
        ..translate(step, step);
      _draw(canvas);
      canvas.restore();
    }
    canvas.restore();
    _draw(canvas);
    canvas.restore();
  }

  void _draw(Canvas canvas) {
    switch (iconKey) {
      case 'restaurant':
        _burger(canvas);
      case 'grocery':
        _basket(canvas);
      case 'supermarket':
        _cart(canvas);
      case 'shop':
        _shoppingBag(canvas);
      case 'pharmacy':
        _medicine(canvas);
      case 'home_kitchen':
        _pot(canvas);
      case 'bakery':
        _cake(canvas);
      case 'flowers':
        _flowers(canvas);
      case 'electronics':
        _phone(canvas);
      default:
        _shopFront(canvas);
    }
  }

  static Paint _fill(Color color) => Paint()
    ..color = color
    ..isAntiAlias = true;

  static Paint _line(Color color, double width) => Paint()
    ..color = color
    ..style = PaintingStyle.stroke
    ..strokeWidth = width
    ..strokeCap = StrokeCap.round
    ..strokeJoin = StrokeJoin.round;

  static void _box(
    Canvas c,
    double l,
    double t,
    double w,
    double h,
    double r,
    Color color,
  ) => c.drawRRect(
    RRect.fromRectAndRadius(Rect.fromLTWH(l, t, w, h), Radius.circular(r)),
    _fill(color),
  );

  static void _leafAt(
    Canvas c,
    double x,
    double y,
    double turn,
    Color color, [
    double length = 14,
  ]) {
    c
      ..save()
      ..translate(x, y)
      ..rotate(turn)
      ..drawPath(
        Path()
          ..quadraticBezierTo(-length * 0.45, -length * 0.5, 0, -length)
          ..quadraticBezierTo(length * 0.45, -length * 0.5, 0, 0),
        _fill(color),
      )
      ..restore();
  }

  void _burger(Canvas c) {
    c.drawPath(
      Path()
        ..moveTo(9, 28)
        ..cubicTo(9, 12, 20, 6, 32, 6)
        ..cubicTo(44, 6, 55, 12, 55, 28)
        ..close(),
      _fill(_bun),
    );
    c.drawPath(
      Path()
        ..moveTo(15, 20)
        ..cubicTo(18, 13, 24, 10.5, 31, 10),
      _line(const Color(0xFFFFCE8A), 3),
    );
    for (final (x, y) in const [(26, 17), (36, 13), (43, 20), (33, 22)]) {
      c.drawOval(
        Rect.fromCenter(
          center: Offset(x.toDouble(), y.toDouble()),
          width: 4,
          height: 2.4,
        ),
        _fill(_cream),
      );
    }
    // Lettuce: a frill under the bun.
    final frill = Path()..moveTo(7, 28);
    for (var x = 7.0; x < 57; x += 10) {
      frill.quadraticBezierTo(x + 5, 40, x + 10, 30);
    }
    c.drawPath(
      frill
        ..lineTo(57, 28)
        ..close(),
      _fill(_leaf),
    );
    _box(c, 10, 33, 44, 4, 2, _red);
    _box(c, 8, 37, 48, 9, 4.5, _brown);
    c.drawPath(
      Path()
        ..moveTo(12, 36)
        ..lineTo(52, 36)
        ..lineTo(43, 44)
        ..lineTo(34, 37)
        ..close(),
      _fill(_honey),
    );
    c.drawRRect(
      RRect.fromRectAndCorners(
        const Rect.fromLTWH(10, 47, 44, 11),
        topLeft: const Radius.circular(3),
        topRight: const Radius.circular(3),
        bottomLeft: const Radius.circular(9),
        bottomRight: const Radius.circular(9),
      ),
      _fill(_bun),
    );
  }

  void _basket(Canvas c) {
    _leafAt(c, 20, 32, -0.5, _green, 24);
    _leafAt(c, 22, 32, 0.05, _leaf, 27);
    // A carrot, a tomato and a loaf look out of the bag.
    c.drawPath(
      Path()
        ..moveTo(27, 34)
        ..lineTo(31, 9)
        ..quadraticBezierTo(37, 8, 38, 12)
        ..lineTo(36, 34)
        ..close(),
      _fill(_amber),
    );
    _leafAt(c, 34, 11, 0.3, _green, 9);
    c.drawCircle(const Offset(46, 25), 9, _fill(_red));
    _leafAt(c, 46, 18, -0.9, _green, 7);
    _leafAt(c, 46, 18, 0.9, _green, 7);
    c.drawPath(
      Path()
        ..moveTo(9, 29)
        ..lineTo(55, 29)
        ..lineTo(51, 55)
        ..quadraticBezierTo(50.5, 58.5, 47, 58.5)
        ..lineTo(17, 58.5)
        ..quadraticBezierTo(13.5, 58.5, 13, 55)
        ..close(),
      _fill(_orange),
    );
    c.drawPath(
      Path()
        ..moveTo(23, 37)
        ..quadraticBezierTo(32, 50, 41, 37),
      _line(_cream, 3.4),
    );
  }

  void _cart(Canvas c) {
    _box(c, 24, 9, 12, 20, 2.5, _sky);
    _box(c, 24, 15, 12, 6, 0, _cream);
    _box(c, 37, 14, 13, 15, 2.5, _honey);
    c
      ..drawCircle(const Offset(43.5, 21), 3.2, _fill(_red))
      ..drawPath(
        Path()
          ..moveTo(15, 26)
          ..lineTo(56, 26)
          ..lineTo(51, 45)
          ..lineTo(20, 45)
          ..close(),
        _fill(_orange),
      )
      ..drawPath(
        Path()
          ..moveTo(5, 14)
          ..lineTo(12, 14)
          ..lineTo(20.5, 50)
          ..lineTo(51, 50),
        _line(_ink, 3.4),
      );
    for (final x in const [27.0, 35.5, 44.0]) {
      c.drawLine(Offset(x, 30), Offset(x, 41), _line(_cream, 2.4));
    }
    for (final x in const [25.0, 46.0]) {
      c
        ..drawCircle(Offset(x, 56), 4.4, _fill(_ink))
        ..drawCircle(Offset(x, 56), 1.6, _fill(_cream));
    }
  }

  void _shoppingBag(Canvas c) {
    c
      ..drawPath(
        Path()
          ..moveTo(22, 24)
          ..cubicTo(22, 3, 42, 3, 42, 24),
        _line(_ink, 3.4),
      )
      ..drawPath(
        Path()
          ..moveTo(11, 19)
          ..lineTo(53, 19)
          ..lineTo(56, 53)
          ..quadraticBezierTo(56, 58.5, 51, 58.5)
          ..lineTo(13, 58.5)
          ..quadraticBezierTo(8, 58.5, 8, 53)
          ..close(),
        _fill(_red),
      )
      ..drawPath(
        Path()
          ..moveTo(11, 19)
          ..lineTo(53, 19)
          ..lineTo(53.7, 27)
          ..lineTo(10.3, 27)
          ..close(),
        _fill(const Color(0xFFB2261C)),
      )
      ..drawPath(
        Path()
          ..moveTo(32, 32)
          ..lineTo(35.2, 38.6)
          ..lineTo(42.4, 39.6)
          ..lineTo(37.2, 44.6)
          ..lineTo(38.4, 51.8)
          ..lineTo(32, 48.4)
          ..lineTo(25.6, 51.8)
          ..lineTo(26.8, 44.6)
          ..lineTo(21.6, 39.6)
          ..lineTo(28.8, 38.6)
          ..close(),
        _fill(_honey),
      );
  }

  void _medicine(Canvas c) {
    _box(c, 13, 19, 29, 39.5, 6, _amber);
    _box(c, 10, 8, 35, 11, 3.5, _cream);
    for (final x in const [17.0, 24.0, 31.0, 38.0]) {
      c.drawLine(Offset(x, 11), Offset(x, 16), _line(_steel, 2));
    }
    _box(c, 13, 28, 29, 20, 0, _cream);
    _box(c, 24.8, 31.5, 5.4, 13, 1.4, _green);
    _box(c, 21, 35.3, 13, 5.4, 1.4, _green);
    // A capsule leaning on the bottle.
    c
      ..save()
      ..translate(48, 47)
      ..rotate(0.5);
    _box(c, -5.5, -12, 11, 24, 5.5, _cream);
    c
      ..clipRect(const Rect.fromLTWH(-6, 0, 12, 13))
      ..drawRRect(
        RRect.fromRectAndRadius(
          const Rect.fromLTWH(-5.5, -12, 11, 24),
          const Radius.circular(5.5),
        ),
        _fill(_red),
      )
      ..restore();
  }

  void _pot(Canvas c) {
    for (final x in const [23.0, 32.0, 41.0]) {
      c.drawPath(
        Path()
          ..moveTo(x, 17)
          ..cubicTo(x - 5, 12, x + 5, 9, x, 3),
        _line(_ink.withValues(alpha: 0.35), 2.8),
      );
    }
    _box(c, 3, 33, 10, 6.5, 3.2, _ink);
    _box(c, 51, 33, 10, 6.5, 3.2, _ink);
    c.drawRRect(
      RRect.fromRectAndCorners(
        const Rect.fromLTWH(9, 28, 46, 30.5),
        bottomLeft: const Radius.circular(12),
        bottomRight: const Radius.circular(12),
      ),
      _fill(_red),
    );
    _box(c, 14, 35, 5, 15, 2.5, const Color(0xFFF07A6B));
    _box(c, 6, 22, 52, 7.5, 3.7, const Color(0xFFB2261C));
    _box(c, 27, 17, 10, 6, 3, _ink);
    _leafAt(c, 32, 51, -0.6, _honey, 12);
    _leafAt(c, 32, 51, 0.6, _honey, 12);
    _leafAt(c, 32, 51, 0, _cream, 14);
  }

  void _cake(Canvas c) {
    c.drawPath(
      Path()
        ..moveTo(6, 27)
        ..lineTo(48, 15)
        ..quadraticBezierTo(58, 19, 58, 27)
        ..close(),
      _fill(_cream),
    );
    _box(c, 6, 27, 52, 31, 3, _bun);
    _box(c, 6, 36, 52, 5, 0, _cream);
    _box(c, 6, 46, 52, 5, 0, _red);
    final icing = Path()..moveTo(6, 27);
    for (var x = 6.0; x < 57; x += 10.4) {
      icing.quadraticBezierTo(x + 5.2, 41, x + 10.4, 27);
    }
    c
      ..drawPath(icing..close(), _fill(_pink))
      ..drawCircle(const Offset(37, 13), 7, _fill(_red))
      ..drawCircle(const Offset(35, 11), 1.8, _fill(_cream))
      ..drawPath(
        Path()
          ..moveTo(37, 7)
          ..quadraticBezierTo(38, 2, 44, 2),
        _line(_green, 2.4),
      );
  }

  void _flowers(Canvas c) {
    for (final (x, y, r) in const [
      (32.0, 34.0, -0.7),
      (32.0, 34.0, 0.7),
      (32.0, 34.0, 0.0),
    ]) {
      _leafAt(c, x, y, r, _green, 26);
    }
    void bloom(double x, double y, Color petal, Color heart) {
      for (var i = 0; i < 6; i++) {
        c
          ..save()
          ..translate(x, y)
          ..rotate(i * 1.0472)
          ..drawOval(const Rect.fromLTWH(-3.6, -10, 7.2, 9.5), _fill(petal))
          ..restore();
      }
      c.drawCircle(Offset(x, y), 3.6, _fill(heart));
    }

    bloom(18, 20, _pink, _honey);
    bloom(46, 20, _cream, _amber);
    bloom(32, 13, _orange, _honey);
    c
      ..drawPath(
        Path()
          ..moveTo(12, 30)
          ..lineTo(52, 30)
          ..lineTo(37, 58.5)
          ..lineTo(27, 58.5)
          ..close(),
        _fill(_cream),
      )
      ..drawPath(
        Path()
          ..moveTo(52, 30)
          ..lineTo(37, 58.5)
          ..lineTo(30, 58.5)
          ..close(),
        _fill(const Color(0xFFF1D9B8)),
      );
    _box(c, 23, 44, 18, 5, 2.5, _red);
  }

  void _phone(Canvas c) {
    _box(c, 12, 5, 29, 53.5, 6, _ink);
    _box(c, 15, 10, 23, 42, 3, _sky);
    _box(c, 18, 14, 17, 11, 2.5, _cream);
    _box(c, 18, 29, 7.5, 7.5, 2, _orange);
    _box(c, 27.5, 29, 7.5, 7.5, 2, _honey);
    _box(c, 18, 39, 7.5, 7.5, 2, _leaf);
    _box(c, 27.5, 39, 7.5, 7.5, 2, _pink);
    // Headphones over the corner.
    c.drawArc(
      const Rect.fromLTWH(34, 27, 25, 26),
      3.14,
      3.14,
      false,
      _line(_red, 4),
    );
    _box(c, 31.5, 39, 8, 15, 4, _red);
    _box(c, 53.5, 39, 8, 15, 4, _red);
  }

  void _shopFront(Canvas c) {
    _box(c, 10, 24, 44, 34.5, 3, _cream);
    _box(c, 15, 36, 15, 14, 2, _sky);
    _box(c, 35, 35, 13, 23.5, 2, _brown);
    c.drawCircle(const Offset(45, 47), 1.6, _fill(_honey));
    const width = 10.4;
    for (var i = 0; i < 5; i++) {
      final x = 6 + i * width;
      c.drawRRect(
        RRect.fromRectAndCorners(
          Rect.fromLTWH(x, 9, width, 21),
          topLeft: Radius.circular(i == 0 ? 5 : 0),
          topRight: Radius.circular(i == 4 ? 5 : 0),
          bottomLeft: const Radius.circular(5.2),
          bottomRight: const Radius.circular(5.2),
        ),
        _fill(i.isEven ? _orange : Colors.white),
      );
    }
  }

  @override
  bool shouldRepaint(_KindPainter old) => old.iconKey != iconKey;
}
