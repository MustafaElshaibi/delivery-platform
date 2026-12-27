import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart' show LatLng;
import 'package:material_ui/material_ui.dart';

import 'map_icon_paths.dart';

/// Who a marker is, told by its shape and not only by its colour: a circle moves (courier), a
/// rounded square stands (store), a drop points at a door (customer). The consoles draw the same
/// ones (`packages/map-web/src/pins.ts`).
enum PinShape { courier, store, customer }

/// The state a marker shows. Fixed colours: they stand on the map, not on the app's surfaces.
enum PinTone {
  courier(Color(0xFFD13B00), Colors.white, Colors.white),
  store(Color(0xFF411517), Colors.white, Colors.white),
  customer(Color(0xFF0A669C), Colors.white, Colors.white),

  /// An old position.
  stale(Color(0xFFFBF7F2), Color(0xFF665349), Color(0xFF7F6D62));

  const PinTone(this.fill, this.glyph, this.ring);

  final Color fill;
  final Color glyph;
  final Color ring;
}

/// The icon of what a courier drives, by the API's name for it.
MapIcon vehicleIcon(String? vehicleType) => switch (vehicleType) {
  'CAR' => MapIcon.car,
  'BICYCLE' => MapIcon.bicycle,
  'ON_FOOT' => MapIcon.walk,
  _ => MapIcon.scooter,
};

/// Reads the path data of [MapIcon] (M, L, H, V, C, A and Z, absolute).
Path iconPath(MapIcon icon) {
  final path = Path();
  var x = 0.0;
  var y = 0.0;
  for (final part in RegExp('([MLHVCAZ])([^MLHVCAZ]*)').allMatches(icon.path)) {
    final n = [
      for (final m in RegExp(r'-?\d+(?:\.\d+)?').allMatches(part[2]!))
        double.parse(m[0]!),
    ];
    switch (part[1]) {
      case 'M':
        path.moveTo(x = n[0], y = n[1]);
      case 'L':
        for (var i = 0; i < n.length; i += 2) {
          path.lineTo(x = n[i], y = n[i + 1]);
        }
      case 'H':
        path.lineTo(x = n[0], y);
      case 'V':
        path.lineTo(x, y = n[0]);
      case 'C':
        for (var i = 0; i < n.length; i += 6) {
          path.cubicTo(
            n[i],
            n[i + 1],
            n[i + 2],
            n[i + 3],
            x = n[i + 4],
            y = n[i + 5],
          );
        }
      case 'A':
        path.arcToPoint(
          Offset(x = n[5], y = n[6]),
          radius: Radius.elliptical(n[0], n[1]),
          rotation: n[2],
          largeArc: n[3] == 1,
          clockwise: n[4] == 1,
        );
      case 'Z':
        path.close();
    }
  }
  return path;
}

/// One marker drawing: 44 by 44, or 44 by 54 for the customer's drop.
class MapPin extends StatelessWidget {
  const MapPin({
    super.key,
    required this.shape,
    required this.icon,
    required this.tone,
  });

  final PinShape shape;
  final MapIcon icon;
  final PinTone tone;

  static Size sizeOf(PinShape shape) =>
      Size(44, shape == PinShape.customer ? 54 : 44);

  @override
  Widget build(BuildContext context) =>
      CustomPaint(size: sizeOf(shape), painter: _PinPainter(shape, icon, tone));
}

class _PinPainter extends CustomPainter {
  const _PinPainter(this.shape, this.icon, this.tone);

  final PinShape shape;
  final MapIcon icon;
  final PinTone tone;

  @override
  void paint(Canvas canvas, Size size) {
    final outline = switch (shape) {
      PinShape.courier =>
        Path()
          ..addOval(Rect.fromCircle(center: const Offset(22, 22), radius: 16)),
      PinShape.store =>
        Path()..addRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(7, 7, 30, 30),
            const Radius.circular(10),
          ),
        ),
      PinShape.customer =>
        Path()
          ..moveTo(22, 50)
          ..cubicTo(22, 50, 37, 35, 37, 21)
          ..arcToPoint(
            const Offset(7, 21),
            radius: const Radius.circular(15),
            clockwise: false,
          )
          ..cubicTo(7, 35, 22, 50, 22, 50)
          ..close(),
    };
    canvas
      ..drawShadow(outline, Colors.black, 2.5, false)
      ..drawPath(outline, Paint()..color = tone.fill)
      ..drawPath(
        outline,
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2.5
          ..color = tone.ring,
      )
      ..translate(12, shape == PinShape.customer ? 11 : 12)
      ..scale(20 / 24)
      ..drawPath(
        iconPath(icon),
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2.2
          ..strokeCap = StrokeCap.round
          ..strokeJoin = StrokeJoin.round
          ..color = tone.glyph,
      );
  }

  @override
  bool shouldRepaint(_PinPainter old) =>
      old.shape != shape || old.icon != icon || old.tone != tone;
}

/// A [MapPin] at [point]: the tip of the customer's drop, or the middle of the others.
Marker pinMarker({
  required Key key,
  required LatLng point,
  required PinShape shape,
  required MapIcon icon,
  required PinTone tone,
}) {
  final size = MapPin.sizeOf(shape);
  return Marker(
    point: point,
    width: size.width,
    height: size.height,
    alignment: shape == PinShape.customer
        ? const Alignment(0, -50 / 54 * 2 + 1)
        : Alignment.center,
    child: MapPin(key: key, shape: shape, icon: icon, tone: tone),
  );
}
