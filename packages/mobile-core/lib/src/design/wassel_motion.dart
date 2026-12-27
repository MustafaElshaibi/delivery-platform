import 'dart:async';
import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

import 'wassel_theme.dart';
import 'wassel_tokens.dart';

/// Whether things may move: not when the phone asks for less motion, nor while a screen reader
/// drives the app. Everything in this file stands still then, with the same content.
bool motionAllowed(BuildContext context) =>
    !MediaQuery.disableAnimationsOf(context) &&
    !MediaQuery.accessibleNavigationOf(context);

/// Fades and slides [child] in, once. [index] makes the items of a list follow each other; only
/// the first few wait, so a long list is never late.
class Appear extends StatefulWidget {
  const Appear({
    super.key,
    required this.child,
    this.index = 0,
    this.from = const Offset(0, 16),
  });

  final Widget child;
  final int index;

  /// Where it comes from, in logical pixels. The horizontal part follows the reading direction.
  final Offset from;

  @override
  State<Appear> createState() => _AppearState();
}

class _AppearState extends State<Appear> with SingleTickerProviderStateMixin {
  static const _step = 45;
  static const _length = 320;

  // What scrolls into view later comes at once.
  late final int _wait = widget.index < 8 ? widget.index * _step : 0;
  late final _controller = AnimationController(
    vsync: this,
    duration: Duration(milliseconds: _wait + _length),
  );
  late final _shown = CurvedAnimation(
    parent: _controller,
    curve: Interval(_wait / (_wait + _length), 1, curve: Curves.easeOutCubic),
  );

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!motionAllowed(context)) {
      _controller.value = 1;
    } else if (_controller.isDismissed) {
      _controller.forward();
    }
  }

  @override
  void dispose() {
    _shown.dispose();
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final ltr = Directionality.of(context) == TextDirection.ltr;
    return AnimatedBuilder(
      animation: _shown,
      child: widget.child,
      builder: (context, child) => Opacity(
        opacity: _shown.value,
        // What is on its way in can already be read and pressed.
        alwaysIncludeSemantics: true,
        child: Transform.translate(
          offset: Offset(
            (ltr ? widget.from.dx : -widget.from.dx) * (1 - _shown.value),
            widget.from.dy * (1 - _shown.value),
          ),
          child: child,
        ),
      ),
    );
  }
}

/// A short bounce of [child] each time [value] changes: a heart that was pressed, a cart that
/// got fuller.
class PopOn extends StatefulWidget {
  const PopOn({super.key, required this.value, required this.child});

  final Object? value;
  final Widget child;

  @override
  State<PopOn> createState() => _PopOnState();
}

class _PopOnState extends State<PopOn> with SingleTickerProviderStateMixin {
  late final _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 380),
    value: 1,
  );
  late final _scale = TweenSequence([
    TweenSequenceItem(tween: Tween(begin: 1.0, end: 1.28), weight: 30),
    TweenSequenceItem(
      tween: Tween(
        begin: 1.28,
        end: 1.0,
      ).chain(CurveTween(curve: Curves.elasticOut)),
      weight: 70,
    ),
  ]).animate(_controller);

  @override
  void didUpdateWidget(PopOn old) {
    super.didUpdateWidget(old);
    if (old.value != widget.value && motionAllowed(context)) {
      _controller.forward(from: 0);
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) =>
      ScaleTransition(scale: _scale, child: widget.child);
}

/// Grey shapes where content will be, with a light passing over them. Put [SkeletonBox]es in it.
class Skeleton extends StatefulWidget {
  const Skeleton({super.key, required this.child});

  final Widget child;

  @override
  State<Skeleton> createState() => _SkeletonState();
}

class _SkeletonState extends State<Skeleton>
    with SingleTickerProviderStateMixin {
  late final _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1400),
  );

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!motionAllowed(context)) {
      _controller.stop();
    } else if (!_controller.isAnimating) {
      _controller.repeat();
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final base = context.palette.sunken;
    final light = Color.alphaBlend(
      Theme.of(context).colorScheme.surface.withValues(alpha: 0.75),
      base,
    );
    final rtl = Directionality.of(context) == TextDirection.rtl;
    return ExcludeSemantics(
      child: AnimatedBuilder(
        animation: _controller,
        child: widget.child,
        builder: (context, child) {
          final at = _controller.value * 3 - 1.5;
          return ShaderMask(
            blendMode: BlendMode.srcATop,
            shaderCallback: (bounds) => LinearGradient(
              begin: Alignment((rtl ? -at : at) - 0.6, -0.3),
              end: Alignment((rtl ? -at : at) + 0.6, 0.3),
              colors: [base, light, base],
            ).createShader(bounds),
            child: child,
          );
        },
      ),
    );
  }
}

/// One grey shape of a [Skeleton].
class SkeletonBox extends StatelessWidget {
  const SkeletonBox({
    super.key,
    this.width,
    required this.height,
    this.radius = WasselRadius.sm,
  });

  final double? width;
  final double height;
  final double radius;

  @override
  Widget build(BuildContext context) => Container(
    width: width,
    height: height,
    decoration: BoxDecoration(
      color: context.palette.sunken,
      borderRadius: BorderRadius.circular(radius),
    ),
  );
}

/// Shows [children] one after another in the same place. Screen readers get [semanticLabel] only.
/// The first one stays when things may not move, and while its page is covered.
class Rotating extends StatefulWidget {
  const Rotating({
    super.key,
    required this.children,
    required this.semanticLabel,
    this.every = const Duration(seconds: 3),
  });

  final List<Widget> children;
  final String semanticLabel;
  final Duration every;

  @override
  State<Rotating> createState() => _RotatingState();
}

class _RotatingState extends State<Rotating> {
  Timer? _timer;
  int _at = 0;

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(widget.every, (_) {
      if (widget.children.length > 1 &&
          motionAllowed(context) &&
          TickerMode.valuesOf(context).enabled) {
        setState(() => _at++);
      }
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final i = motionAllowed(context) ? _at % widget.children.length : 0;
    return Semantics(
      label: widget.semanticLabel,
      child: ExcludeSemantics(
        child: ClipRect(
          child: AnimatedSwitcher(
            duration: WasselMotion.slow,
            layoutBuilder: (current, previous) => Stack(
              alignment: AlignmentDirectional.centerStart,
              children: [...previous, ?current],
            ),
            transitionBuilder: (child, animation) => SlideTransition(
              position: Tween(
                // The new one comes from below while the old one leaves upwards.
                begin: Offset(0, child.key == ValueKey(i) ? 1 : -1),
                end: Offset.zero,
              ).animate(animation),
              child: FadeTransition(opacity: animation, child: child),
            ),
            child: KeyedSubtree(key: ValueKey(i), child: widget.children[i]),
          ),
        ),
      ),
    );
  }
}

/// Bits of paper falling over [child], once, when it is first shown with [play] or when [play]
/// turns true. They take no touches.
class Celebration extends StatefulWidget {
  const Celebration({super.key, required this.play, required this.child});

  final bool play;
  final Widget child;

  @override
  State<Celebration> createState() => _CelebrationState();
}

class _CelebrationState extends State<Celebration>
    with SingleTickerProviderStateMixin {
  late final _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 2400),
  );
  bool _asked = false;

  void _maybePlay() {
    if (_asked || !widget.play) return;
    _asked = true;
    if (motionAllowed(context)) _controller.forward();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _maybePlay();
  }

  @override
  void didUpdateWidget(Celebration old) {
    super.didUpdateWidget(old);
    _maybePlay();
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final colors = [
      palette.header,
      palette.accent,
      palette.deep,
      Theme.of(context).colorScheme.primary,
      palette.tileMint,
    ];
    return Stack(
      children: [
        widget.child,
        Positioned.fill(
          child: IgnorePointer(
            child: AnimatedBuilder(
              animation: _controller,
              builder: (context, _) => _controller.isAnimating
                  ? CustomPaint(
                      key: const Key('celebration'),
                      painter: _PaperPainter(_controller.value, colors),
                    )
                  : const SizedBox.shrink(),
            ),
          ),
        ),
      ],
    );
  }
}

class _PaperPainter extends CustomPainter {
  _PaperPainter(this.t, this.colors);

  final double t;
  final List<Color> colors;

  @override
  void paint(Canvas canvas, Size size) {
    final random = math.Random(7);
    final height = math.min(size.height, 520);
    for (var i = 0; i < 70; i++) {
      final x = random.nextDouble() * size.width;
      final start = random.nextDouble() * 0.35;
      final speed = 0.7 + random.nextDouble() * 0.6;
      final sway = 10 + random.nextDouble() * 18;
      final turn = random.nextDouble() * math.pi * 2;
      final p = ((t - start) / (1 - start)).clamp(0.0, 1.0);
      if (p == 0) continue;
      canvas
        ..save()
        ..translate(
          x + math.sin(p * 7 + turn) * sway,
          -12 + p * p * speed * height + p * 60,
        )
        ..rotate(turn + p * 9);
      final paint = Paint()
        ..color = colors[i % colors.length].withValues(
          alpha: (1 - p) < 0.25 ? (1 - p) * 4 : 1,
        );
      if (i % 3 == 0) {
        canvas.drawCircle(Offset.zero, 4, paint);
      } else {
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            const Rect.fromLTWH(-4, -7, 8, 14),
            const Radius.circular(2),
          ),
          paint,
        );
      }
      canvas.restore();
    }
  }

  @override
  bool shouldRepaint(_PaperPainter old) => old.t != t;
}

/// The road of the Wassel wordmark, with a scooter that rides in once and stops near the end.
/// Drawn in [color] on what is behind it; decoration only.
class RoadRide extends StatefulWidget {
  const RoadRide({super.key, required this.color, this.height = 30});

  final Color color;
  final double height;

  @override
  State<RoadRide> createState() => _RoadRideState();
}

class _RoadRideState extends State<RoadRide>
    with SingleTickerProviderStateMixin {
  late final _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 2600),
  );
  late final _ride = CurvedAnimation(
    parent: _controller,
    curve: Curves.easeInOutCubic,
  );

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!motionAllowed(context)) {
      _controller.value = 1;
    } else if (_controller.isDismissed) {
      _controller.forward();
    }
  }

  @override
  void dispose() {
    _ride.dispose();
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final rtl = Directionality.of(context) == TextDirection.rtl;
    final icon = widget.height * 0.86;
    return ExcludeSemantics(
      child: SizedBox(
        height: widget.height,
        width: double.infinity,
        child: LayoutBuilder(
          builder: (context, box) => AnimatedBuilder(
            animation: _ride,
            builder: (context, _) {
              final x = _ride.value * (box.maxWidth * 0.82);
              // A small hop per second makes the ride feel like one.
              final hop = _controller.isAnimating
                  ? math.sin(_controller.value * 40).abs() * 2
                  : 0.0;
              return Stack(
                clipBehavior: Clip.none,
                children: [
                  Positioned.fill(
                    child: CustomPaint(
                      painter: _LanePainter(widget.color, _ride.value, rtl),
                    ),
                  ),
                  PositionedDirectional(
                    start: x,
                    // The picture of the scooter has a little air under its wheels.
                    bottom: hop - 1,
                    child: Transform.flip(
                      flipX: rtl,
                      child: Icon(
                        Icons.delivery_dining_rounded,
                        size: icon,
                        color: widget.color,
                      ),
                    ),
                  ),
                  PositionedDirectional(
                    end: 0,
                    bottom: 4,
                    child: Icon(
                      Icons.place_rounded,
                      size: icon * 0.78,
                      color: widget.color,
                    ),
                  ),
                ],
              );
            },
          ),
        ),
      ),
    );
  }
}

class _LanePainter extends CustomPainter {
  _LanePainter(this.color, this.shift, this.rtl);

  final Color color;
  final double shift;
  final bool rtl;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color.withValues(alpha: 0.7)
      ..strokeWidth = 2.5
      ..strokeCap = StrokeCap.round;
    final y = size.height - 2;
    for (var x = 0.0; x < size.width; x += 16) {
      canvas.drawLine(
        Offset(x, y),
        Offset(math.min(x + 8, size.width), y),
        paint,
      );
    }
  }

  @override
  bool shouldRepaint(_LanePainter old) => old.color != color;
}

/// One stop of a [JourneyTrack].
class JourneyStop {
  const JourneyStop(this.icon, this.label);

  final IconData icon;
  final String label;
}

/// The way of an order: stops on a road, filled up to [step]. While [live], a light runs along
/// the part that is under way: it says "in progress", never how far. Decoration: say the state
/// in words beside it.
class JourneyTrack extends StatefulWidget {
  const JourneyTrack({
    super.key,
    required this.stops,
    required this.step,
    this.live = false,
    this.showLabels = true,
  });

  final List<JourneyStop> stops;
  final int step;
  final bool live;
  final bool showLabels;

  @override
  State<JourneyTrack> createState() => _JourneyTrackState();
}

class _JourneyTrackState extends State<JourneyTrack>
    with SingleTickerProviderStateMixin {
  static const _dot = 40.0;

  late final _light = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1600),
  );

  bool get _running => widget.live && widget.step < widget.stops.length - 1;

  void _sync() {
    if (_running && motionAllowed(context)) {
      if (!_light.isAnimating) _light.repeat();
    } else {
      _light.stop();
      _light.value = 0;
    }
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _sync();
  }

  @override
  void didUpdateWidget(JourneyTrack old) {
    super.didUpdateWidget(old);
    _sync();
  }

  @override
  void dispose() {
    _light.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final done = theme.colorScheme.primary;
    final ahead = context.palette.sunken;
    final rtl = Directionality.of(context) == TextDirection.rtl;
    return ExcludeSemantics(
      child: TweenAnimationBuilder<double>(
        tween: Tween(end: widget.step.toDouble()),
        duration: motionAllowed(context)
            ? const Duration(milliseconds: 700)
            : Duration.zero,
        curve: Curves.easeInOutCubic,
        builder: (context, filled, _) => Stack(
          children: [
            Positioned.fill(
              child: AnimatedBuilder(
                animation: _light,
                builder: (context, _) => CustomPaint(
                  painter: _RoadPainter(
                    stops: widget.stops.length,
                    filled: filled,
                    light: _running && _light.isAnimating ? _light.value : null,
                    done: done,
                    ahead: ahead,
                    rtl: rtl,
                    dot: _dot,
                  ),
                ),
              ),
            ),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                for (final (i, stop) in widget.stops.indexed)
                  Expanded(
                    child: Column(
                      children: [
                        PopOn(
                          value: filled >= i - 0.02,
                          child: Container(
                            width: _dot,
                            height: _dot,
                            decoration: BoxDecoration(
                              color: filled >= i - 0.02 ? done : ahead,
                              shape: BoxShape.circle,
                            ),
                            child: Transform.flip(
                              // The scooter faces the way the order travels.
                              flipX: rtl,
                              child: Icon(
                                stop.icon,
                                size: 20,
                                color: filled >= i - 0.02
                                    ? theme.colorScheme.onPrimary
                                    : theme.colorScheme.onSurfaceVariant,
                              ),
                            ),
                          ),
                        ),
                        if (widget.showLabels) ...[
                          const SizedBox(height: 6),
                          Text(
                            stop.label,
                            textAlign: TextAlign.center,
                            style: theme.textTheme.labelMedium?.copyWith(
                              fontWeight: i == widget.step
                                  ? FontWeight.w700
                                  : FontWeight.w400,
                              color: i <= widget.step
                                  ? theme.colorScheme.onSurface
                                  : theme.colorScheme.onSurfaceVariant,
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _RoadPainter extends CustomPainter {
  _RoadPainter({
    required this.stops,
    required this.filled,
    required this.light,
    required this.done,
    required this.ahead,
    required this.rtl,
    required this.dot,
  });

  final int stops;
  final double filled;
  final double? light;
  final Color done;
  final Color ahead;
  final bool rtl;
  final double dot;

  @override
  void paint(Canvas canvas, Size size) {
    final cell = size.width / stops;
    final y = dot / 2;
    double at(double stop) {
      final x = cell * (stop + 0.5);
      return rtl ? size.width - x : x;
    }

    Paint line(Color color) => Paint()
      ..color = color
      ..strokeWidth = 5
      ..strokeCap = StrokeCap.round;
    void draw(double from, double to, Color color) =>
        canvas.drawLine(Offset(at(from), y), Offset(at(to), y), line(color));

    final last = stops - 1.0;
    draw(0, last, ahead);
    if (filled > 0) draw(0, math.min(filled, last), done);
    if (light case final t?) {
      final from = filled.floorToDouble();
      if (from < last) {
        // Between the edges of the two dots, where the road shows.
        final edge = dot / 2 / cell;
        final room = 1 - 2 * edge;
        final head = from + edge + room * math.min(1, t * 1.35);
        final tail = from + edge + room * math.max(0, t * 1.35 - 0.35);
        if (head > tail) draw(tail, head, done.withValues(alpha: 1 - t * 0.4));
      }
    }
  }

  @override
  bool shouldRepaint(_RoadPainter old) =>
      old.filled != filled ||
      old.light != light ||
      old.done != done ||
      old.ahead != ahead ||
      old.rtl != rtl;
}

/// The outline of what is loading, instead of a spinner on an empty page.
class ListSkeleton extends StatelessWidget {
  const ListSkeleton({super.key, this.rows = 4});

  final int rows;

  @override
  // Cut off where there is less room than it takes.
  Widget build(BuildContext context) => SingleChildScrollView(
    physics: const NeverScrollableScrollPhysics(),
    child: Skeleton(
      child: Column(
        children: [
          for (var i = 0; i < rows; i++)
            const Padding(
              padding: EdgeInsets.fromLTRB(16, 8, 16, 8),
              child: Row(
                children: [
                  SkeletonBox(width: 76, height: 76, radius: 14),
                  SizedBox(width: 16),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        SkeletonBox(height: 18),
                        SizedBox(height: 10),
                        FractionallySizedBox(
                          widthFactor: 0.6,
                          child: SkeletonBox(height: 14),
                        ),
                        SizedBox(height: 10),
                        FractionallySizedBox(
                          widthFactor: 0.35,
                          child: SkeletonBox(height: 14),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    ),
  );
}

/// Rings that spread from [child] a few times and then rest: something is being looked for. They
/// stop so that a phone left open for hours does not draw them all day.
class Ripples extends StatefulWidget {
  const Ripples({super.key, required this.child, this.times = 5});

  final Widget child;
  final int times;

  @override
  State<Ripples> createState() => _RipplesState();
}

class _RipplesState extends State<Ripples> with SingleTickerProviderStateMixin {
  late final _controller = AnimationController(
    vsync: this,
    duration: Duration(milliseconds: 1600 * widget.times),
  );

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!motionAllowed(context)) {
      _controller.value = 1;
    } else if (_controller.isDismissed) {
      _controller.forward();
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => CustomPaint(
    painter: _RipplePainter(
      _controller,
      widget.times,
      Theme.of(context).colorScheme.primary,
    ),
    child: widget.child,
  );
}

class _RipplePainter extends CustomPainter {
  _RipplePainter(this.time, this.times, this.color) : super(repaint: time);

  final Animation<double> time;
  final int times;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    if (time.value >= 1) return;
    final round = time.value * times;
    final from = size.shortestSide / 2;
    for (final late in const [0.0, 0.5]) {
      final t = round - late;
      if (t < 0) continue;
      final part = t - t.floorToDouble();
      canvas.drawCircle(
        size.center(Offset.zero),
        from * (1 + part * 0.45),
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 3
          ..color = color.withValues(alpha: (1 - part) * 0.4),
      );
    }
  }

  @override
  bool shouldRepaint(_RipplePainter old) =>
      old.color != color || old.times != times;
}
