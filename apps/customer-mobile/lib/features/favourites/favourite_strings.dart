import 'package:material_ui/material_ui.dart';

/// Texts of favourite stores (T-MOBILE-011).
class FavouriteStrings {
  const FavouriteStrings._({
    required this.title,
    required this.add,
    required this.remove,
    required this.emptyTitle,
    required this.empty,
    required this.noneHere,
    required this.someElsewhere,
    required this.full,
  });

  final String title;
  final String add;
  final String remove;
  final String emptyTitle;
  final String empty;

  /// Favourites exist, but none can be shown at this address.
  final String noneHere;
  final String someElsewhere;
  final String full;

  static FavouriteStrings of(BuildContext context) =>
      Localizations.localeOf(context).languageCode == 'en' ? en : ar;

  static const ar = FavouriteStrings._(
    title: 'المفضلة',
    add: 'أضف إلى المفضلة',
    remove: 'أزل من المفضلة',
    emptyTitle: 'لا متاجر مفضلة بعد',
    empty: 'افتح متجراً واضغط على القلب لتجده هنا.',
    noneHere: 'متاجرك المفضلة غير متاحة لهذا العنوان الآن.',
    someElsewhere: 'بعض متاجرك المفضلة غير متاحة لهذا العنوان الآن.',
    full: 'وصلت إلى الحد الأقصى للمفضلة. أزل متجراً لتضيف غيره.',
  );

  static const en = FavouriteStrings._(
    title: 'Favourites',
    add: 'Add to favourites',
    remove: 'Remove from favourites',
    emptyTitle: 'No favourite stores yet',
    empty: 'Open a store and tap the heart to find it here.',
    noneHere: 'Your favourite stores are not available at this address now.',
    someElsewhere:
        'Some of your favourite stores are not available at this address now.',
    full: 'Your favourites are full. Remove a store to add another.',
  );
}
