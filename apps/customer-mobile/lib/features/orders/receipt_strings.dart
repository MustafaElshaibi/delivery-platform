/// Texts of the receipt and of who sells and delivers (T-ORDER-014), in both languages at once:
/// the receipt can be read in either, whatever language the app is in.
class ReceiptStrings {
  const ReceiptStrings._({
    required this.languageCode,
    required this.languageName,
    required this.open,
    required this.title,
    required this.number,
    required this.ordered,
    required this.delivered,
    required this.soldBy,
    required this.merchant,
    required this.deliveredBy,
    required this.wassel,
    required this.storeCourier,
    required this.byWassel,
    required this.byStore,
    required this.byStoreOrWassel,
    required this.items,
    required this.each,
    required this.subtotal,
    required this.discount,
    required this.deliveryFee,
    required this.serviceFee,
    required this.tax,
    required this.rounding,
    required this.total,
    required this.payment,
    required this.cash,
    required this.online,
    required this.cashRecorded,
    required this.onlinePaid,
    required this.refund,
    required this.support,
    required this.notTaxInvoice,
    required this.copy,
    required this.copied,
    required this.printPdf,
    required this.sharePdf,
    required this.pdfFailed,
  });

  final String languageCode;
  final String languageName;
  final String open;
  final String title;
  final String number;
  final String ordered;
  final String delivered;
  final String soldBy;
  final String merchant;
  final String deliveredBy;
  final String wassel;
  final String storeCourier;

  /// Before ordering and on the order screen: who delivers.
  final String byWassel;
  final String byStore;
  final String byStoreOrWassel;
  final String items;
  final String each;
  final String subtotal;
  final String discount;
  final String deliveryFee;
  final String serviceFee;
  final String tax;
  final String rounding;
  final String total;
  final String payment;
  final String cash;
  final String online;
  final String cashRecorded;
  final String onlinePaid;
  final String refund;
  final String support;
  final String notTaxInvoice;
  final String copy;
  final String copied;
  final String printPdf;
  final String sharePdf;
  final String pdfFailed;

  String soldByNamed(String store) => '$soldBy: $store';

  static ReceiptStrings of(String languageCode) =>
      languageCode == 'en' ? en : ar;

  static const ar = ReceiptStrings._(
    languageCode: 'ar',
    languageName: 'العربية',
    open: 'الإيصال',
    title: 'إيصال',
    number: 'رقم الإيصال',
    ordered: 'وقت الطلب',
    delivered: 'وقت التسليم',
    soldBy: 'البائع',
    merchant: 'التاجر',
    deliveredBy: 'التوصيل بواسطة',
    wassel: 'وصّل',
    storeCourier: 'مندوب المتجر',
    byWassel: 'التوصيل بواسطة وصّل',
    byStore: 'التوصيل بواسطة المتجر',
    byStoreOrWassel: 'التوصيل بواسطة المتجر أو وصّل',
    items: 'الأصناف',
    each: 'سعر الواحد',
    subtotal: 'مجموع الأصناف',
    discount: 'الخصم',
    deliveryFee: 'رسوم التوصيل',
    serviceFee: 'رسوم الخدمة',
    tax: 'الضريبة',
    rounding: 'تقريب النقد',
    total: 'الإجمالي',
    payment: 'الدفع',
    cash: 'نقدًا عند الاستلام',
    online: 'مدفوع إلكترونيًا',
    cashRecorded: 'المبلغ الذي سجّله المندوب',
    onlinePaid: 'المبلغ المدفوع',
    refund: 'مبلغ مسترد',
    support: 'الدعم',
    notTaxInvoice: 'هذا إيصال وليس فاتورة ضريبية.',
    copy: 'نسخ كنص',
    copied: 'تم نسخ الإيصال',
    printPdf: 'طباعة أو حفظ كملف PDF',
    sharePdf: 'مشاركة ملف PDF',
    pdfFailed: 'تعذّر فتح ملف PDF. حاول مرة أخرى.',
  );

  static const en = ReceiptStrings._(
    languageCode: 'en',
    languageName: 'English',
    open: 'Receipt',
    title: 'Receipt',
    number: 'Receipt number',
    ordered: 'Ordered',
    delivered: 'Delivered',
    soldBy: 'Sold by',
    merchant: 'Merchant',
    deliveredBy: 'Delivered by',
    wassel: 'Wassel',
    storeCourier: "The store's own courier",
    byWassel: 'Delivered by Wassel',
    byStore: 'Delivered by the store',
    byStoreOrWassel: 'Delivered by the store or Wassel',
    items: 'Items',
    each: 'Each',
    subtotal: 'Items total',
    discount: 'Discount',
    deliveryFee: 'Delivery fee',
    serviceFee: 'Service fee',
    tax: 'Tax',
    rounding: 'Cash rounding',
    total: 'Total',
    payment: 'Payment',
    cash: 'Cash on delivery',
    online: 'Paid online',
    cashRecorded: 'Cash recorded by the courier',
    onlinePaid: 'Amount paid',
    refund: 'Refunded',
    support: 'Support',
    notTaxInvoice: 'This is a receipt, not a tax invoice.',
    copy: 'Copy as text',
    copied: 'Receipt copied',
    printPdf: 'Print or save as PDF',
    sharePdf: 'Share the PDF',
    pdfFailed: 'The PDF could not be opened. Try again.',
  );
}
