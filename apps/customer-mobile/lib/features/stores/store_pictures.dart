import 'package:dp_mobile_core/design.dart';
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
      borderRadius: BorderRadius.circular(WasselRadius.control),
      child: Image.network(
        url,
        width: size,
        height: size,
        fit: BoxFit.cover,
        // Decoded at the size shown, not at the size uploaded.
        cacheWidth: (size * MediaQuery.devicePixelRatioOf(context)).round(),
        excludeFromSemantics: true,
        // A logo can be transparent, and dark on nothing cannot be read in the dark theme.
        frameBuilder: (_, child, frame, synchronous) =>
            frame == null && !synchronous
            ? tile
            : ColoredBox(color: Colors.white, child: child),
        errorBuilder: (_, _, _) => tile,
      ),
    );
  }
}

/// A store's cover, twice as wide as it is high. Its height is set before anything loads; the
/// kind's colour stands in for a cover that is loading or cannot be fetched.
class StoreCover extends StatelessWidget {
  const StoreCover({super.key, required this.coverUrl, required this.iconKey});

  final String coverUrl;
  final String iconKey;

  @override
  Widget build(BuildContext context) {
    final placeholder = ColoredBox(
      color: storeTypeColor(context, iconKey),
      child: const SizedBox.expand(),
    );
    return AspectRatio(
      aspectRatio: 2,
      child: Image.network(
        coverUrl,
        fit: BoxFit.cover,
        cacheWidth:
            (MediaQuery.sizeOf(context).width *
                    MediaQuery.devicePixelRatioOf(context))
                .round(),
        excludeFromSemantics: true,
        frameBuilder: (_, child, frame, synchronous) =>
            frame == null && !synchronous ? placeholder : child,
        errorBuilder: (_, _, _) => placeholder,
      ),
    );
  }
}
