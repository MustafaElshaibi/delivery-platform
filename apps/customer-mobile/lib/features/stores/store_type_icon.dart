import 'package:dp_mobile_core/design.dart';
import 'package:material_ui/material_ui.dart';

/// The picture of a store kind, from the type's icon key (ADR-0046). A key this version does not
/// know gets the plain storefront.
IconData storeTypeIcon(String key) => switch (key) {
  'restaurant' => Icons.restaurant_rounded,
  'grocery' => Icons.shopping_basket_rounded,
  'supermarket' => Icons.shopping_cart_rounded,
  'shop' => Icons.shopping_bag_rounded,
  'pharmacy' => Icons.local_pharmacy_rounded,
  'home_kitchen' => Icons.soup_kitchen_rounded,
  'bakery' => Icons.bakery_dining_rounded,
  'flowers' => Icons.local_florist_rounded,
  'electronics' => Icons.devices_rounded,
  _ => Icons.storefront_rounded,
};

/// The tile colour of a store kind: cooked food, fresh goods and the rest look different.
Color storeTypeColor(BuildContext context, String key) {
  final p = context.palette;
  return switch (key) {
    'restaurant' || 'home_kitchen' || 'flowers' => p.tilePeach,
    'grocery' || 'supermarket' || 'pharmacy' => p.tileMint,
    _ => p.tileButter,
  };
}

/// The kind's icon on its colour, where a picture would go. The kind's name is always written
/// next to it, so screen readers skip it.
class StoreTypeTile extends StatelessWidget {
  const StoreTypeTile({super.key, required this.iconKey, this.size = 48});

  final String iconKey;
  final double size;

  @override
  Widget build(BuildContext context) => ExcludeSemantics(
    child: IconTile(
      icon: storeTypeIcon(iconKey),
      color: storeTypeColor(context, iconKey),
      size: size,
    ),
  );
}
