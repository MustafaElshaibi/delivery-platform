import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';
import 'package:material_ui/material_ui.dart';

import '../design/wassel_tokens.dart';

bool _dark(BuildContext context) =>
    Theme.of(context).brightness == Brightness.dark;

/// The way to go: the brand colour on a casing that sets it off from the roads. [straight] draws
/// a dashed line instead, for when no road route is known.
List<Polyline> routeLines(
  BuildContext context,
  List<LatLng> points, {
  bool straight = false,
}) {
  final dark = _dark(context);
  final line = dark ? const Color(0xFFFF8142) : const Color(0xFFD13B00);
  final casing = dark ? const Color(0xFF170E0C) : Colors.white;
  return [
    if (!straight)
      Polyline(
        points: points,
        strokeWidth: 9,
        color: casing.withValues(alpha: 0.9),
      ),
    Polyline(
      points: points,
      strokeWidth: straight ? 3 : 5,
      color: line,
      pattern: straight
          ? StrokePattern.dashed(segments: const [8, 7])
          : const StrokePattern.solid(),
    ),
  ];
}

/// Moves a marker from its last place to the new one instead of jumping. No movement when the
/// phone asks for less, or for a leap that is not a drive.
class GlidingPoint extends StatefulWidget {
  const GlidingPoint({
    super.key,
    required this.point,
    required this.builder,
    this.duration = const Duration(milliseconds: 900),
  });

  final LatLng point;
  final Duration duration;
  final Widget Function(BuildContext context, LatLng at) builder;

  @override
  State<GlidingPoint> createState() => _GlidingPointState();
}

class _GlidingPointState extends State<GlidingPoint>
    with SingleTickerProviderStateMixin {
  late final _move = AnimationController(vsync: this, duration: widget.duration)
    ..value = 1;
  late LatLng _from = widget.point;

  LatLng get _now {
    final t = Curves.easeInOut.transform(_move.value);
    final to = widget.point;
    return LatLng(
      _from.latitude + (to.latitude - _from.latitude) * t,
      _from.longitude + (to.longitude - _from.longitude) * t,
    );
  }

  @override
  void didUpdateWidget(GlidingPoint old) {
    super.didUpdateWidget(old);
    if (old.point == widget.point) return;
    final t = Curves.easeInOut.transform(_move.value);
    final here = LatLng(
      _from.latitude + (old.point.latitude - _from.latitude) * t,
      _from.longitude + (old.point.longitude - _from.longitude) * t,
    );
    final still = MediaQuery.disableAnimationsOf(context);
    if (still ||
        const Distance().as(LengthUnit.Meter, here, widget.point) > 2000) {
      _from = widget.point;
      _move.value = 1;
      return;
    }
    _from = here;
    _move.forward(from: 0);
  }

  @override
  void dispose() {
    _move.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
    animation: _move,
    builder: (context, _) => widget.builder(context, _now),
  );
}

/// One round button on a map.
class MapButton extends StatelessWidget {
  const MapButton({
    super.key,
    required this.icon,
    required this.label,
    required this.onPressed,
    this.selected = false,
  });

  final IconData icon;

  /// Read out, and shown on a long press.
  final String label;
  final VoidCallback? onPressed;
  final bool selected;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Material(
      color: selected ? scheme.primary : scheme.surface,
      elevation: 3,
      shape: const CircleBorder(),
      clipBehavior: Clip.antiAlias,
      child: IconButton(
        onPressed: onPressed,
        tooltip: label,
        constraints: const BoxConstraints.tightFor(
          width: WasselSize.touch,
          height: WasselSize.touch,
        ),
        color: selected ? scheme.onPrimary : scheme.onSurface,
        icon: Icon(icon),
      ),
    );
  }
}
