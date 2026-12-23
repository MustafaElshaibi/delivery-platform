import 'package:material_ui/material_ui.dart';

/// The picture of a store kind, from the type's icon key (ADR-0046). A key this version does not
/// know gets the plain storefront.
IconData storeTypeIcon(String key) => switch (key) {
  'restaurant' => Icons.restaurant,
  'grocery' => Icons.local_grocery_store,
  'supermarket' => Icons.shopping_basket,
  'shop' => Icons.shopping_bag,
  'pharmacy' => Icons.local_pharmacy,
  'home_kitchen' => Icons.soup_kitchen,
  'bakery' => Icons.bakery_dining,
  'flowers' => Icons.local_florist,
  'electronics' => Icons.devices,
  _ => Icons.storefront,
};

/// A calm tile with the kind's icon, where a picture would go (stores have none yet). The kind's
/// name is always written next to it, so screen readers skip it.
class StoreTypeTile extends StatelessWidget {
  const StoreTypeTile({super.key, required this.iconKey, this.size = 48});

  final String iconKey;
  final double size;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return ExcludeSemantics(
      child: Container(
        width: size,
        height: size,
        decoration: BoxDecoration(
          color: scheme.secondaryContainer,
          borderRadius: BorderRadius.circular(12),
        ),
        child: Icon(
          storeTypeIcon(iconKey),
          size: size / 2,
          color: scheme.onSecondaryContainer,
        ),
      ),
    );
  }
}
