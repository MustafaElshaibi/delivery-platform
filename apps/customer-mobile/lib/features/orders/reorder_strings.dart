import 'package:material_ui/material_ui.dart';

/// Texts of "order again" (T-MOBILE-011).
class ReorderStrings {
  const ReorderStrings._({
    required this.button,
    required this.replaceBody,
    required this.added,
    required this.title,
    required this.nothing,
    required this.priceTitle,
    required this.priceInCart,
    required this.viewCart,
    required this.close,
    required this.removed,
    required this.unavailable,
    required this.optionGone,
    required this.optionsChanged,
    required this.prescription,
    required this.outOfStock,
    required String reducedTpl,
    required String priceTpl,
    required this.storeGone,
  }) : _reduced = reducedTpl,
       _price = priceTpl;

  final String button;
  final String replaceBody;
  final String added;
  final String title;
  final String nothing;
  final String priceTitle;
  final String priceInCart;
  final String viewCart;
  final String close;
  final String removed;
  final String unavailable;
  final String optionGone;
  final String optionsChanged;
  final String prescription;
  final String outOfStock;
  final String storeGone;
  final String _reduced;
  final String _price;

  String reduced(int added, int ordered) => _reduced
      .replaceAll('{added}', '$added')
      .replaceAll('{ordered}', '$ordered');

  /// The amounts are isolated, so each stays whole inside right-to-left text.
  String priceChange(String before, String now) => _price
      .replaceAll('{before}', '\u2068$before\u2069')
      .replaceAll('{now}', '\u2068$now\u2069');

  static ReorderStrings of(BuildContext context) =>
      Localizations.localeOf(context).languageCode == 'en' ? en : ar;

  static const ar = ReorderStrings._(
    button: 'اطلب مرة أخرى',
    replaceBody: 'سلتك فيها منتجات. هل تريد استبدالها بمنتجات هذا الطلب؟',
    added: 'أضيفت منتجات الطلب إلى السلة.',
    title: 'ما الذي تغيّر',
    nothing: 'لا يمكن طلب أي من هذه المنتجات الآن. لم تتغير سلتك.',
    priceTitle: 'أسعار تغيّرت',
    priceInCart: 'تغيّر سعره، والسعر الجديد ظاهر في السلة',
    viewCart: 'عرض السلة',
    close: 'إغلاق',
    removed: 'لم يعد في القائمة',
    unavailable: 'غير متوفر الآن',
    optionGone: 'الحجم أو الخيار لم يعد موجوداً',
    optionsChanged: 'تغيّرت خياراته، أضفه من القائمة',
    prescription: 'يحتاج وصفة طبية ولا يُباع في التطبيق',
    outOfStock: 'نفدت الكمية',
    reducedTpl: 'أضيف {added} من {ordered} فقط، حسب المتوفر',
    priceTpl: 'كان {before}، والآن {now}',
    storeGone: 'هذا المتجر غير متاح الآن.',
  );

  static const en = ReorderStrings._(
    button: 'Order again',
    replaceBody: 'Your cart has items. Replace them with this order?',
    added: 'The order is in your cart.',
    title: 'What changed',
    nothing: 'None of these items can be ordered now. Your cart is unchanged.',
    priceTitle: 'Prices that changed',
    priceInCart: 'Its price changed. The new price is shown in the cart',
    viewCart: 'View cart',
    close: 'Close',
    removed: 'No longer on the menu',
    unavailable: 'Not available now',
    optionGone: 'That size or choice is no longer offered',
    optionsChanged: 'Its choices changed. Add it from the menu',
    prescription: 'Needs a prescription and is not sold in the app',
    outOfStock: 'Out of stock',
    reducedTpl: 'Only {added} of {ordered} added: that is what is in stock',
    priceTpl: 'Was {before}, now {now}',
    storeGone: 'This store is not available now.',
  );
}
