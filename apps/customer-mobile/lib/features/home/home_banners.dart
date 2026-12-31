import 'dart:async';
import 'dart:math' as math;

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/routing/gate.dart';
import '../shop_providers.dart';

/// The market's banners (T-CONTENT-001). They move on by themselves until the customer touches
/// them, and never where motion is unwanted; then the customer swipes. Takes no room without
/// banners, while they load and when they cannot be read.
class HomeBanners extends ConsumerStatefulWidget {
  const HomeBanners({super.key});

  /// A banner is no wider than this on a large screen.
  static const _maxWidth = 480.0;

  /// How long each banner stays.
  static const stay = Duration(seconds: 6);

  @override
  ConsumerState<HomeBanners> createState() => _HomeBannersState();
}

class _HomeBannersState extends ConsumerState<HomeBanners> {
  final _scroll = ScrollController();
  Timer? _timer;
  int _count = 0;
  double _step = 1;
  int _at = 0;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(() {
      final at = _atEnd ? _count - 1 : (_scroll.offset / _step).round();
      if (at != _at) setState(() => _at = at);
    });
    _timer = Timer.periodic(HomeBanners.stay, (_) => _next());
  }

  @override
  void dispose() {
    _timer?.cancel();
    _scroll.dispose();
    super.dispose();
  }

  bool get _atEnd =>
      _scroll.offset >= _scroll.position.maxScrollExtent - 1 && _count > 1;

  /// How far a banner is from where it rests, in banners; negative once it was passed. The last
  /// one rests at the end of the row, which can be less than a whole step on.
  double _placesAway(int i) {
    if (!_scroll.hasClients || !_scroll.position.hasContentDimensions) {
      return i.toDouble();
    }
    final rest = math.min(i * _step, _scroll.position.maxScrollExtent);
    return (rest - _scroll.offset) / _step;
  }

  void _next() {
    if (!mounted || _count < 2 || !_scroll.hasClients) return;
    if (!motionAllowed(context) || !TickerMode.valuesOf(context).enabled) {
      return;
    }
    unawaited(
      _scroll.animateTo(
        _atEnd
            ? 0
            : math.min((_at + 1) * _step, _scroll.position.maxScrollExtent),
        duration: const Duration(milliseconds: 600),
        curve: Curves.easeInOutCubic,
      ),
    );
  }

  /// Whoever touches them reads at their own pace from then on.
  void _touched() {
    _timer?.cancel();
    _timer = null;
  }

  @override
  Widget build(BuildContext context) {
    final banners = switch (ref.watch(bannersProvider)) {
      AsyncData(:final value) => value,
      _ => const <PublicBannerDto>[],
    };
    if (banners.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(top: WasselSpace.s4),
      child: LayoutBuilder(
        builder: (context, constraints) {
          // With several, the next one shows at the edge so the row is seen to scroll.
          final room = constraints.maxWidth - 32;
          final width = math.min(
            banners.length == 1 ? room : room * 0.9,
            HomeBanners._maxWidth,
          );
          _count = banners.length;
          _step = width + WasselSpace.s3;
          return Column(
            children: [
              SizedBox(
                height: width / 2,
                child: Listener(
                  onPointerDown: (_) => _touched(),
                  child: ListView.separated(
                    controller: _scroll,
                    physics: _SnapPhysics(_step),
                    key: const Key('home-banners'),
                    scrollDirection: Axis.horizontal,
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    itemCount: banners.length,
                    separatorBuilder: (_, _) =>
                        const SizedBox(width: WasselSpace.s3),
                    itemBuilder: (context, i) => SizedBox(
                      width: width,
                      child: CoverTurn(
                        listenable: _scroll,
                        offset: () => _placesAway(i),
                        child: _Banner(banner: banners[i]),
                      ),
                    ),
                  ),
                ),
              ),
              if (banners.length > 1) _Dots(count: banners.length, at: _at),
            ],
          );
        },
      ),
    );
  }
}

/// Which banner is in view. The banners say what they are; the dots are for the eye.
class _Dots extends StatelessWidget {
  const _Dots({required this.count, required this.at});

  final int count;
  final int at;

  @override
  Widget build(BuildContext context) => ExcludeSemantics(
    child: Padding(
      padding: const EdgeInsets.only(top: WasselSpace.s3),
      child: Wrap(
        spacing: 6,
        children: [
          for (var i = 0; i < count; i++)
            AnimatedContainer(
              key: Key('banner-dot-$i${i == at ? '-on' : ''}'),
              duration: motionAllowed(context)
                  ? WasselMotion.base
                  : Duration.zero,
              width: i == at ? 22 : 8,
              height: 8,
              decoration: BoxDecoration(
                color: i == at
                    ? Theme.of(context).colorScheme.primary
                    : context.palette.border,
                borderRadius: BorderRadius.circular(WasselRadius.full),
              ),
            ),
        ],
      ),
    ),
  );
}

/// A swipe ends with a banner at the edge, not between two.
class _SnapPhysics extends ScrollPhysics {
  const _SnapPhysics(this.step, {super.parent});

  final double step;

  @override
  _SnapPhysics applyTo(ScrollPhysics? ancestor) =>
      _SnapPhysics(step, parent: buildParent(ancestor));

  @override
  Simulation? createBallisticSimulation(
    ScrollMetrics position,
    double velocity,
  ) {
    if (position.outOfRange) {
      return super.createBallisticSimulation(position, velocity);
    }
    // The last stop is the end of the row, which can be less than a whole step on.
    final before = (position.pixels / step).floorToDouble() * step;
    final after = math.min(before + step, position.maxScrollExtent);
    final target = velocity.abs() < 50
        ? (position.pixels - before < after - position.pixels ? before : after)
        : velocity > 0
        ? after
        : before;
    if ((target - position.pixels).abs() < 0.5) return null;
    return ScrollSpringSimulation(
      spring,
      position.pixels,
      target,
      velocity,
      tolerance: toleranceFor(position),
    );
  }
}

class _Banner extends StatelessWidget {
  const _Banner({required this.banner});

  final PublicBannerDto banner;

  /// Where tapping leads; null for a banner that only shows something.
  String? get _target {
    final link = banner.link;
    if (link == null) return null;
    if (link.type == PublicBannerLinkDtoType.store) {
      final id = link.storeId;
      return id == null ? null : Routes.store(id);
    }
    if (link.type == PublicBannerLinkDtoType.storeType) {
      final code = link.storeTypeCode;
      return code == null ? null : Routes.kind(code);
    }
    // A kind of link this version of the app does not know.
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final arabic = AppStrings.of(context).locale.languageCode == 'ar';
    final label = arabic ? banner.altAr : banner.altEn;
    final target = _target;
    final waiting = ColoredBox(
      color: theme.colorScheme.surfaceContainerHighest,
    );
    final picture = Image.network(
      banner.imageUrl,
      fit: BoxFit.cover,
      // Decoded at the size shown, not at the size uploaded.
      cacheWidth:
          (math.min(MediaQuery.sizeOf(context).width, HomeBanners._maxWidth) *
                  MediaQuery.devicePixelRatioOf(context))
              .round(),
      excludeFromSemantics: true,
      // A picture can be transparent, and dark on nothing cannot be read in the dark theme.
      frameBuilder: (_, child, frame, synchronous) =>
          frame == null && !synchronous
          ? waiting
          : ColoredBox(color: Colors.white, child: child),
      // What the picture says, so the banner still tells and still opens without it.
      errorBuilder: (_, _, _) => ColoredBox(
        color: theme.colorScheme.secondaryContainer,
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(WasselSpace.s3),
            child: ExcludeSemantics(
              child: Text(
                label,
                textAlign: TextAlign.center,
                maxLines: 3,
                overflow: TextOverflow.ellipsis,
                style: theme.textTheme.titleMedium?.copyWith(
                  color: theme.colorScheme.onSecondaryContainer,
                ),
              ),
            ),
          ),
        ),
      ),
    );
    return Semantics(
      key: Key('banner-${banner.id}'),
      container: true,
      image: true,
      button: target != null,
      label: label,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(WasselRadius.card),
        child: Stack(
          fit: StackFit.expand,
          children: [
            picture,
            if (target != null)
              Material(
                type: MaterialType.transparency,
                child: InkWell(onTap: () => context.push(target)),
              ),
          ],
        ),
      ),
    );
  }
}
