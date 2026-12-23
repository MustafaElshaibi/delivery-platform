import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

import 'store_type_icon.dart';

/// A store's logo where the kind's tile would be (T-MERCHANT-008), at the same size, so nothing
/// moves. The tile shows without a logo, while it loads and when it cannot be fetched. The name
/// is always written next to it, so screen readers skip it.
class StoreLogo extends StatelessWidget {
  const StoreLogo({
    super.key,
    required this.url,
    required this.iconKey,
    this.size = 48,
  });

  final String? url;
  final String iconKey;
  final double size;

  @override
  Widget build(BuildContext context) {
    final tile = StoreTypeTile(iconKey: iconKey, size: size);
    final url = this.url;
    if (url == null) return tile;
    return ClipRRect(
      borderRadius: BorderRadius.circular(12),
      child: Image.network(
        url,
        width: size,
        height: size,
        fit: BoxFit.cover,
        // Decoded at the size shown, not at the size uploaded.
        cacheWidth: (size * MediaQuery.devicePixelRatioOf(context)).round(),
        excludeFromSemantics: true,
        frameBuilder: (_, child, frame, synchronous) =>
            frame == null && !synchronous ? tile : child,
        errorBuilder: (_, _, _) => tile,
      ),
    );
  }
}

/// The top of a store's page: the cover with the logo on it. Its height is set before anything
/// loads; a plain box stands in for a cover that is loading or cannot be fetched.
class StoreCover extends StatelessWidget {
  const StoreCover({
    super.key,
    required this.coverUrl,
    required this.logoUrl,
    required this.iconKey,
  });

  final String coverUrl;
  final String? logoUrl;
  final String iconKey;

  @override
  Widget build(BuildContext context) {
    final media = MediaQuery.of(context);
    // Lower on short screens, so the menu keeps its room.
    final height = math.min(128.0, media.size.height * 0.2);
    final placeholder = ColoredBox(
      color: Theme.of(context).colorScheme.surfaceContainerHighest,
    );
    return SizedBox(
      height: height,
      width: double.infinity,
      child: Stack(
        fit: StackFit.expand,
        children: [
          LayoutBuilder(
            builder: (_, constraints) => Image.network(
              coverUrl,
              fit: BoxFit.cover,
              cacheWidth: (constraints.maxWidth * media.devicePixelRatio)
                  .round(),
              excludeFromSemantics: true,
              frameBuilder: (_, child, frame, synchronous) =>
                  frame == null && !synchronous ? placeholder : child,
              errorBuilder: (_, _, _) => placeholder,
            ),
          ),
          if (logoUrl != null)
            PositionedDirectional(
              start: 16,
              bottom: 8,
              child: StoreLogo(url: logoUrl, iconKey: iconKey, size: 56),
            ),
        ],
      ),
    );
  }
}
