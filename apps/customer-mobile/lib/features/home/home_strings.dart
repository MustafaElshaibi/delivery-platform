import 'package:material_ui/material_ui.dart';

/// Texts of the home's offers, hints and the order under way (T-DESIGN-007).
class HomeStrings {
  const HomeStrings._({
    required this.offersNear,
    required this.offers,
    required this._searchFor,
    required this._readyAround,
    required this.updates,
    required this.updatesTitle,
    required this.updatesFailed,
    required this._items,
    required this.all,
    required this.food,
    required this.shops,
    required this.noneOfThese,
    required this.thatIsAll,
  });

  final String offersNear;
  final String offers;
  final String _searchFor;
  final String _readyAround;
  final String updates;
  final String updatesTitle;
  final String updatesFailed;
  final String Function(int n) _items;
  final String all;
  final String food;
  final String shops;
  final String noneOfThese;
  final String thatIsAll;

  String searchFor(String kind) => _searchFor.replaceAll('{kind}', kind);

  /// [time] is the store's own estimate, so it is never called an arrival time.
  String readyAround(String time) => _readyAround.replaceAll('{time}', time);
  String items(int n) => _items(n);

  static HomeStrings of(BuildContext context) =>
      Localizations.localeOf(context).languageCode == 'en' ? en : ar;

  static final ar = HomeStrings._(
    offersNear: 'عروض بالقرب منك',
    offers: 'عروض',
    searchFor: 'ابحث في {kind}',
    readyAround: 'يجهز عند المتجر حوالي {time}',
    updates: 'كل التحديثات',
    updatesTitle: 'تحديثات طلبك',
    updatesFailed: 'تعذر تحميل التحديثات. حاول مرة أخرى.',
    items: (n) => switch (n) {
      1 => 'منتج واحد',
      2 => 'منتجان',
      _ when n % 100 >= 3 && n % 100 <= 10 => '$n منتجات',
      _ => '$n منتجاً',
    },
    all: 'الكل',
    food: 'طعام',
    shops: 'بقالة ومتاجر',
    noneOfThese: 'لا طلبات من هذا النوع.',
    thatIsAll: 'هذه أحدث طلباتك.',
  );

  static final en = HomeStrings._(
    offersNear: 'Offers near you',
    offers: 'Offers',
    searchFor: 'Search in {kind}',
    readyAround: 'Ready at the store around {time}',
    updates: 'All updates',
    updatesTitle: 'Your order updates',
    updatesFailed: 'The updates could not be loaded. Try again.',
    items: (n) => n == 1 ? '1 item' : '$n items',
    all: 'All',
    food: 'Food',
    shops: 'Groceries and shops',
    noneOfThese: 'No orders of this kind.',
    thatIsAll: 'These are your latest orders.',
  );
}
