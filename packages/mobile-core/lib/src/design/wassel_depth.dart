import 'dart:math' as math;

import 'package:flutter/semantics.dart' show SemanticsRole;
import 'package:material_ui/material_ui.dart';

import 'wassel_logo.dart';
import 'wassel_motion.dart';
import 'wassel_theme.dart';
import 'wassel_tokens.dart';

/// Depth and touch (T-DESIGN-008): things that lean, sink, turn and roll. Like everything in
/// `wassel_motion.dart` they stand still, with the same content, where motion is unwanted, and
/// nothing here keeps drawing once it has come to rest.

/// How strongly far things look smaller. One value, so that everything shares one viewpoint.
const _perspective = 0.0014;

/// Leans [child] towards the finger, a little, and lets it spring back. It only listens: taps,
/// drags and scrolling reach the child as without it.
class Tilt extends StatefulWidget {
  const Tilt({super.key, required this.child, this.most = 0.14});

  final Widget child;

  /// The largest angle, in radians.
  final double most;

  @override
  State<Tilt> createState() => _TiltState();
}

class _TiltState extends State<Tilt> with SingleTickerProviderStateMixin {
  late final _press = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 120),
    reverseDuration: const Duration(milliseconds: 520),
  );
  late final _amount = CurvedAnimation(
    parent: _press,
    curve: Curves.easeOut,
    // Read backwards: it swings a little past flat before it rests.
    reverseCurve: Curves.easeInBack,
  );

  /// Where the finger is, from the middle: -1 to 1 each way.
  Offset _at = Offset.zero;

  void _down(PointerDownEvent event) {
    final size = context.size;
    if (size == null || size.isEmpty || !motionAllowed(context)) return;
    _at = Offset(
      (event.localPosition.dx / size.width * 2 - 1).clamp(-1, 1),
      (event.localPosition.dy / size.height * 2 - 1).clamp(-1, 1),
    );
    _press.forward();
  }

  @override
  void dispose() {
    _amount.dispose();
    _press.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Listener(
    onPointerDown: _down,
    onPointerUp: (_) => _press.reverse(),
    onPointerCancel: (_) => _press.reverse(),
    child: AnimatedBuilder(
      animation: _amount,
      child: widget.child,
      builder: (context, child) {
        final t = _amount.value;
        return Transform(
          alignment: Alignment.center,
          transform: Matrix4.identity()
            ..setEntry(3, 2, _perspective)
            ..rotateX(-_at.dy * widget.most * t)
            ..rotateY(_at.dx * widget.most * t)
            ..scaleByDouble(1 - 0.03 * t, 1 - 0.03 * t, 1, 1),
          child: child,
        );
      },
    ),
  );
}

/// A tile with an edge below it, like a key: it sinks when pressed.
class KeyTile extends StatefulWidget {
  const KeyTile({
    super.key,
    required this.color,
    required this.onTap,
    required this.child,
    this.depth = 5,
    this.radius = WasselRadius.card,
  });

  final Color color;
  final VoidCallback onTap;
  final Widget child;
  final double depth;
  final double radius;

  @override
  State<KeyTile> createState() => _KeyTileState();
}

class _KeyTileState extends State<KeyTile> {
  bool _down = false;

  @override
  Widget build(BuildContext context) {
    final shape = BorderRadius.circular(widget.radius);
    final edge = Color.lerp(
      widget.color,
      Color(WasselColors.light.deep),
      0.22,
    )!;
    return Tilt(
      most: 0.1,
      child: DecoratedBox(
        decoration: BoxDecoration(color: edge, borderRadius: shape),
        child: AnimatedPadding(
          duration: motionAllowed(context) ? WasselMotion.fast : Duration.zero,
          curve: Curves.easeOut,
          padding: EdgeInsets.only(
            top: _down ? widget.depth * 0.8 : 0,
            bottom: _down ? widget.depth * 0.2 : widget.depth,
          ),
          child: Material(
            color: widget.color,
            borderRadius: shape,
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              onTap: widget.onTap,
              onHighlightChanged: (down) => setState(() => _down = down),
              child: widget.child,
            ),
          ),
        ),
      ),
    );
  }
}

/// Turns the items of a sideways row as they leave the middle, like cards on a wheel. [offset]
/// says how many places an item is from its resting place, negative before it.
class CoverTurn extends StatelessWidget {
  const CoverTurn({
    super.key,
    required this.listenable,
    required this.offset,
    required this.child,
  });

  final Listenable listenable;
  final double Function() offset;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    if (!motionAllowed(context)) return child;
    final way = Directionality.of(context) == TextDirection.rtl ? -1 : 1;
    return AnimatedBuilder(
      animation: listenable,
      child: child,
      builder: (context, child) {
        final t = offset().clamp(-1.0, 1.0) * way;
        return Transform(
          alignment: t > 0 ? Alignment.centerLeft : Alignment.centerRight,
          transform: Matrix4.identity()
            ..setEntry(3, 2, _perspective)
            ..rotateY(t * 0.5)
            ..scaleByDouble(1 - t.abs() * 0.06, 1 - t.abs() * 0.06, 1, 1),
          child: child,
        );
      },
    );
  }
}

/// A text whose digits roll to their new value: a price, a count. A text that is not plain digits
/// and Latin letters (its order would depend on its neighbours) simply changes.
class RollingText extends StatefulWidget {
  const RollingText(this.text, {super.key, this.style});

  final String text;
  final TextStyle? style;

  @override
  State<RollingText> createState() => _RollingTextState();
}

class _RollingTextState extends State<RollingText>
    with SingleTickerProviderStateMixin {
  static final _plain = RegExp(r'^[\x20-\x7e\u00a0]+$');

  late final _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 420),
    value: 1,
  );
  late String _before = widget.text;

  @override
  void didUpdateWidget(RollingText old) {
    super.didUpdateWidget(old);
    if (old.text == widget.text) return;
    _before = old.text;
    if (motionAllowed(context) &&
        _plain.hasMatch(old.text) &&
        _plain.hasMatch(widget.text)) {
      _controller.forward(from: 0);
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  /// A larger number comes from below, a smaller one from above.
  bool get _up {
    BigInt number(String text) =>
        BigInt.tryParse(text.replaceAll(RegExp('[^0-9]'), '')) ?? BigInt.zero;
    return number(widget.text) >= number(_before);
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
    animation: _controller,
    builder: (context, _) {
      if (!_controller.isAnimating) {
        return Text(widget.text, style: widget.style);
      }
      final way = _up ? 1.0 : -1.0;
      final now = widget.text.characters.toList();
      // Compared from the end, where the units are.
      final old = _before.characters.toList().reversed.toList();
      return Semantics(
        label: widget.text,
        child: ExcludeSemantics(
          child: Row(
            mainAxisSize: MainAxisSize.min,
            textDirection: TextDirection.ltr,
            children: [
              for (final (i, char) in now.indexed)
                _digit(
                  char,
                  now.length - 1 - i < old.length
                      ? old[now.length - 1 - i]
                      : '',
                  way,
                ),
            ],
          ),
        ),
      );
    },
  );

  Widget _digit(String to, String from, double way) {
    if (to == from) return Text(to, style: widget.style);
    final t = Curves.easeOutBack.transform(_controller.value);
    return ClipRect(
      child: Stack(
        alignment: Alignment.center,
        children: [
          FractionalTranslation(
            translation: Offset(0, way * (1 - t)),
            child: Text(to, style: widget.style),
          ),
          Positioned.fill(
            child: FractionalTranslation(
              translation: Offset(0, -way * t),
              child: Text(
                from,
                style: widget.style,
                textAlign: TextAlign.center,
                softWrap: false,
                overflow: TextOverflow.visible,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Small sparks around [child] when [on] turns true: a heart that was given.
class Burst extends StatefulWidget {
  const Burst({super.key, required this.on, required this.child});

  final bool on;
  final Widget child;

  @override
  State<Burst> createState() => _BurstState();
}

class _BurstState extends State<Burst> with SingleTickerProviderStateMixin {
  late final _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 620),
    value: 1,
  );

  @override
  void didUpdateWidget(Burst old) {
    super.didUpdateWidget(old);
    if (widget.on && !old.on && motionAllowed(context)) {
      _controller.forward(from: 0);
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => CustomPaint(
    painter: _BurstPainter(_controller, [
      context.palette.accent,
      Theme.of(context).colorScheme.primary,
      context.palette.success,
      context.palette.accent,
    ]),
    child: widget.child,
  );
}

class _BurstPainter extends CustomPainter {
  _BurstPainter(this.time, this.colors) : super(repaint: time);

  final Animation<double> time;
  final List<Color> colors;

  @override
  void paint(Canvas canvas, Size size) {
    final t = time.value;
    if (t >= 1) return;
    final far = Curves.easeOutCubic.transform(t);
    final middle = size.center(Offset.zero);
    for (var i = 0; i < 12; i++) {
      final angle = i * math.pi / 6;
      final reach = size.shortestSide * (0.45 + (i.isEven ? 0.75 : 0.5) * far);
      canvas.drawCircle(
        middle + Offset(math.cos(angle), math.sin(angle)) * reach,
        (i.isEven ? 3.0 : 2.0) * (1 - t),
        Paint()..color = colors[i % colors.length],
      );
    }
  }

  @override
  bool shouldRepaint(_BurstPainter old) => old.colors != colors;
}

/// What a [MorphButton] is doing.
enum MorphState { ready, busy, done }

/// The main button of a step: its label becomes a turning ring while it works, then a tick.
class MorphButton extends StatelessWidget {
  const MorphButton({
    super.key,
    required this.label,
    required this.state,
    required this.onPressed,
  });

  /// How long the tick is worth waiting for before the page goes on.
  static const showDone = Duration(milliseconds: 360);

  final String label;
  final MorphState state;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final still = !motionAllowed(context);
    final done = state == MorphState.done;
    final success = context.palette.success;
    return FilledButton(
      style: done
          ? FilledButton.styleFrom(
              disabledBackgroundColor: success,
              disabledForegroundColor: scheme.surface,
            )
          : null,
      onPressed: state == MorphState.ready ? onPressed : null,
      child: AnimatedSwitcher(
        duration: still ? Duration.zero : const Duration(milliseconds: 420),
        transitionBuilder: (child, animation) => ScaleTransition(
          // Past its size and back: only the size may, an opacity stays within 0 and 1.
          scale: animation.drive(CurveTween(curve: Curves.easeOutBack)),
          child: FadeTransition(
            opacity: animation.drive(CurveTween(curve: const Interval(0, 0.5))),
            child: child,
          ),
        ),
        child: switch (state) {
          MorphState.ready => Text(label, key: const ValueKey('label')),
          MorphState.busy => const SizedBox.square(
            key: ValueKey('busy'),
            dimension: 22,
            child: CircularProgressIndicator(strokeWidth: 2.5),
          ),
          MorphState.done => const Icon(
            Icons.check_rounded,
            key: ValueKey('done'),
            size: 28,
          ),
        },
      ),
    );
  }
}

/// One place of a [SlidingNavBar].
class NavPlace {
  const NavPlace({
    this.key,
    required this.icon,
    required this.selectedIcon,
    required this.label,
  });

  final Key? key;
  final IconData icon;
  final IconData selectedIcon;
  final String label;
}

/// The bottom bar of an app, whose mark slides to the place that was chosen.
class SlidingNavBar extends StatelessWidget {
  const SlidingNavBar({
    super.key,
    required this.places,
    required this.selected,
    required this.onSelect,
  });

  final List<NavPlace> places;
  final int selected;
  final ValueChanged<int> onSelect;

  static const _mark = Size(64, 32);

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final duration = motionAllowed(context)
        ? const Duration(milliseconds: 420)
        : Duration.zero;
    final material = MaterialLocalizations.of(context);
    return Material(
      color: scheme.surface,
      shape: Border(top: BorderSide(color: context.palette.border)),
      child: SafeArea(
        top: false,
        // Large text must not push the page away; the label is also what a screen reader says.
        child: MediaQuery.withClampedTextScaling(
          maxScaleFactor: 1.3,
          child: Semantics(
            role: SemanticsRole.tabBar,
            explicitChildNodes: true,
            child: Stack(
              children: [
                PositionedDirectional(
                  top: 8,
                  start: 0,
                  end: 0,
                  height: _mark.height,
                  child: AnimatedAlign(
                    duration: duration,
                    curve: Curves.easeOutBack,
                    alignment: AlignmentDirectional(
                      -1 + 2 * selected / (places.length - 1),
                      0,
                    ),
                    child: FractionallySizedBox(
                      widthFactor: 1 / places.length,
                      child: Center(
                        child: Container(
                          width: _mark.width,
                          height: _mark.height,
                          decoration: BoxDecoration(
                            color: scheme.primaryContainer,
                            borderRadius: BorderRadius.circular(
                              WasselRadius.full,
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
                Row(
                  children: [
                    for (final (i, place) in places.indexed)
                      Expanded(
                        child: Semantics(
                          role: SemanticsRole.tab,
                          selected: i == selected,
                          button: true,
                          label:
                              '${place.label}\n${material.tabLabel(tabIndex: i + 1, tabCount: places.length)}',
                          onTap: () => onSelect(i),
                          excludeSemantics: true,
                          child: InkResponse(
                            key: place.key,
                            onTap: () => onSelect(i),
                            radius: 44,
                            child: Padding(
                              padding: const EdgeInsets.fromLTRB(4, 8, 4, 10),
                              child: Column(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  SizedBox(
                                    height: _mark.height,
                                    child: PopOn(
                                      value: i == selected,
                                      child: Icon(
                                        i == selected
                                            ? place.selectedIcon
                                            : place.icon,
                                        color: i == selected
                                            ? scheme.onPrimaryContainer
                                            : scheme.onSurfaceVariant,
                                      ),
                                    ),
                                  ),
                                  const SizedBox(height: 4),
                                  Text(
                                    place.label,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: Theme.of(context)
                                        .textTheme
                                        .labelMedium
                                        ?.copyWith(
                                          fontWeight: i == selected
                                              ? FontWeight.w700
                                              : FontWeight.w400,
                                          color: i == selected
                                              ? scheme.onSurface
                                              : scheme.onSurfaceVariant,
                                        ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// The Wassel bag as a solid thing: it turns once as it appears, follows a sideways finger and
/// swings back. [inside] stands in the bag and looks out of it. Decoration: say what it means in
/// words beside it.
class Bag3D extends StatefulWidget {
  const Bag3D({super.key, this.size = 150, this.inside});

  /// The height of the whole picture; it is as wide.
  final double size;
  final Widget? inside;

  @override
  State<Bag3D> createState() => _Bag3DState();
}

class _Bag3DState extends State<Bag3D> with SingleTickerProviderStateMixin {
  static const _rest = -0.5;

  late final _turn = AnimationController.unbounded(vsync: this, value: _rest);
  bool _shown = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_shown) return;
    _shown = true;
    if (motionAllowed(context)) {
      _turn.value = _rest - math.pi * 2;
      _turn.animateTo(
        _rest,
        duration: const Duration(milliseconds: 1500),
        curve: Curves.easeOutCubic,
      );
    }
  }

  void _release() {
    // The nearest way round to where it rests.
    final rounds = ((_turn.value - _rest) / (math.pi * 2)).round();
    _turn.value -= rounds * math.pi * 2;
    _turn.animateTo(
      _rest,
      duration: const Duration(milliseconds: 900),
      curve: Curves.elasticOut,
    );
  }

  @override
  void dispose() {
    _turn.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final still = !motionAllowed(context);
    final bag = SizedBox.square(
      dimension: widget.size,
      child: AnimatedBuilder(animation: _turn, builder: _build),
    );
    return ExcludeSemantics(
      child: still
          ? bag
          : GestureDetector(
              onHorizontalDragUpdate: (d) =>
                  _turn.value += d.delta.dx / widget.size * 2.2,
              onHorizontalDragEnd: (_) => _release(),
              onHorizontalDragCancel: _release,
              child: bag,
            ),
    );
  }

  Widget _build(BuildContext context, Widget? _) {
    final unit = widget.size;
    final wide = unit * 0.5, high = unit * 0.56, deep = unit * 0.3;
    final paper = context.palette.header;
    final ink = Color(WasselColors.light.deep);
    // Seen from a little above.
    final view = Matrix4.identity()
      ..setEntry(3, 2, _perspective * 150 / unit)
      ..rotateX(0.24)
      ..rotateY(_turn.value);

    /// One wall, [angle] round from the front and [out] from the middle.
    ({double far, Widget wall}) wall(double angle, double width, double out) {
      final facing = math.cos(_turn.value + angle);
      final outside = facing > 0;
      // Light from the upper left; the inside is in the shade.
      final light = outside
          ? 0.5 + 0.5 * math.cos(_turn.value + angle + 0.6)
          : 0.0;
      final color = Color.lerp(
        ink,
        paper,
        outside ? 0.62 + 0.38 * light : 0.4,
      )!;
      final printed = angle == 0 || angle == math.pi;
      return (
        far: facing * out,
        wall: Transform(
          alignment: Alignment.center,
          transform: view.clone()
            ..rotateY(angle)
            ..translateByDouble(0, unit * 0.12, -out, 1),
          child: SizedBox(
            width: width,
            height: high + unit * 0.2,
            child: CustomPaint(
              painter: _WallPainter(
                color: color,
                fold: Color.lerp(color, ink, 0.16)!,
                handle: printed ? Color.lerp(ink, paper, 0.25) : null,
                top: unit * 0.2,
              ),
              child: printed && outside
                  ? Padding(
                      padding: EdgeInsets.only(top: unit * 0.24),
                      child: Center(
                        child: WasselMark(
                          size: wide * 0.62,
                          color: context.palette.onHeader,
                        ),
                      ),
                    )
                  : null,
            ),
          ),
        ),
      );
    }

    final walls = [
      wall(0, wide, deep / 2),
      wall(math.pi, wide, deep / 2),
      wall(math.pi / 2, deep, wide / 2),
      wall(-math.pi / 2, deep, wide / 2),
    ]..sort((a, b) => a.far.compareTo(b.far));
    return Stack(
      alignment: Alignment.center,
      clipBehavior: Clip.none,
      children: [
        Positioned(
          bottom: unit * 0.01,
          child: Container(
            width: unit * 0.62,
            height: unit * 0.09,
            decoration: BoxDecoration(
              borderRadius: BorderRadius.all(
                Radius.elliptical(unit * 0.31, unit * 0.045),
              ),
              color: ink.withValues(alpha: 0.14),
            ),
          ),
        ),
        walls[0].wall,
        walls[1].wall,
        if (widget.inside case final inside?)
          Transform.translate(offset: Offset(0, -unit * 0.17), child: inside),
        walls[2].wall,
        walls[3].wall,
      ],
    );
  }
}

/// A wall of the bag, with a fold near its lower edge and, on two of them, the handle above it.
class _WallPainter extends CustomPainter {
  _WallPainter({
    required this.color,
    required this.fold,
    required this.handle,
    required this.top,
  });

  final Color color;
  final Color fold;
  final Color? handle;
  final double top;

  @override
  void paint(Canvas canvas, Size size) {
    if (handle case final handle?) {
      canvas.drawPath(
        Path()
          ..moveTo(size.width * 0.3, top + 4)
          ..cubicTo(
            size.width * 0.3,
            -top * 0.15,
            size.width * 0.7,
            -top * 0.15,
            size.width * 0.7,
            top + 4,
          ),
        Paint()
          ..color = handle
          ..style = PaintingStyle.stroke
          ..strokeCap = StrokeCap.round
          ..strokeWidth = size.width * 0.055,
      );
    }
    final wall = Rect.fromLTWH(0, top, size.width, size.height - top);
    // A hair wider, so that no light shows where two walls meet.
    canvas.drawRect(wall.inflate(0.4), Paint()..color = color);
    canvas.drawRect(
      Rect.fromLTWH(0, top, size.width, wall.height * 0.07),
      Paint()..color = fold,
    );
  }

  @override
  bool shouldRepaint(_WallPainter old) =>
      old.color != color || old.fold != fold || old.handle != handle;
}
