import 'dart:math' as math;

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/routing/gate.dart';
import '../shop_providers.dart';

/// The market's banners (T-CONTENT-001), in a row the customer swipes; it never moves by itself.
/// Takes no room without banners, while they load and when they cannot be read.
class HomeBanners extends ConsumerWidget {
  const HomeBanners({super.key});

  /// A banner is no wider than this on a large screen.
  static const _maxWidth = 480.0;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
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
            _maxWidth,
          );
          return SizedBox(
            height: width / 2,
            child: ListView.separated(
              key: const Key('home-banners'),
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: 16),
              itemCount: banners.length,
              separatorBuilder: (_, _) => const SizedBox(width: WasselSpace.s3),
              itemBuilder: (context, i) => SizedBox(
                width: width,
                child: _Banner(banner: banners[i]),
              ),
            ),
          );
        },
      ),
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
