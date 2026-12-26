import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/formatting.dart';

import '../later/later_strings.dart';
import 'receipt_strings.dart';

/// One line of a receipt: a label with its value, or a text on its own.
typedef ReceiptRow = ({String label, String? value, bool strong});

/// The receipt as blocks of lines in one language. The screen draws these and "Copy as text"
/// joins them, so the two cannot say different things.
List<List<ReceiptRow>> receiptBlocks(ReceiptDto r, ReceiptStrings t) {
  String money(String minor) =>
      formatMoney(minor, exponent: r.currencyExponent, currency: r.currency);
  // Kept left to right inside Arabic text: a date, a number or a phone would otherwise reorder.
  String ltr(String value) => '\u2066$value\u2069';
  String named(String name, String? nameAr) =>
      t.languageCode == 'ar' ? (nameAr ?? name) : name;
  ReceiptRow row(String label, String value, {bool strong = false}) =>
      (label: label, value: value, strong: strong);
  ReceiptRow text(String label, {bool strong = false}) =>
      (label: label, value: null, strong: strong);
  final totals = r.totals;
  final support = r.support;
  final cash = r.payment.method == ReceiptPaymentDtoMethod.cash;

  return [
    [
      row(t.number, ltr(r.number)),
      row(t.ordered, ltr(r.orderedAtLocal)),
      if (r.deliveryWindow case final window?)
        if (storeWindow(
              localDate: window.localDate,
              localStart: window.localStart,
              localEnd: window.localEnd,
              languageCode: t.languageCode,
            )
            case final text?)
          row(LaterStrings.of(t.languageCode).chosenDeliveryTime, text),
      row(t.delivered, ltr(r.deliveredAtLocal)),
      row(t.soldBy, named(r.seller.storeName, r.seller.storeNameAr)),
      row(t.merchant, named(r.seller.merchantName, r.seller.merchantNameAr)),
      row(
        t.deliveredBy,
        r.deliveredBy == ReceiptDtoDeliveredBy.store
            ? t.storeCourier
            : t.wassel,
      ),
    ],
    [
      text(t.items, strong: true),
      for (final item in r.items) ...[
        row(
          [
            '${item.quantity} × '
                '\u2068${named(item.productName, item.productNameAr)}\u2069',
            if (item.variantName != null) item.variantName!,
          ].join(' · '),
          money(item.lineTotalMinor),
        ),
        text('${t.each}: ${money(item.unitPriceMinor)}'),
        for (final option in item.options)
          text(
            isZeroMinor(option.priceMinor)
                ? '${option.groupName}: ${option.name}'
                : '${option.groupName}: ${option.name} '
                      '(+${money(option.priceMinor)})',
          ),
      ],
    ],
    [
      row(t.subtotal, money(totals.itemsSubtotalMinor)),
      if (!isZeroMinor(totals.discountMinor))
        row(switch (r.discount) {
          final d? => '${t.discount}: ${named(d.label, d.labelAr)}',
          null => t.discount,
        }, money('-${totals.discountMinor}')),
      row(t.deliveryFee, money(totals.deliveryFeeMinor)),
      for (final (label, minor) in [
        (t.serviceFee, totals.serviceFeeMinor),
        (t.tax, totals.taxMinor),
        (t.rounding, totals.cashRoundingMinor),
      ])
        if (!isZeroMinor(minor)) row(label, money(minor)),
      row(t.total, money(totals.payableMinor), strong: true),
    ],
    [
      row(t.payment, cash ? t.cash : t.online),
      if (r.payment.paidMinor case final paid?)
        row(cash ? t.cashRecorded : t.onlinePaid, money(paid)),
      for (final refund in r.refunds)
        row(
          '${t.refund} ${ltr(refund.refundedAtLocal)}',
          money(refund.amountMinor),
        ),
    ],
    [
      if (support != null)
        row(
          t.support,
          [
            if (support.phone case final phone?) ltr(phone),
            if (support.email case final email?) ltr(email),
          ].join(' · '),
        ),
      text(t.notTaxInvoice, strong: true),
    ],
  ];
}

/// The receipt as plain text, to paste into a message or a note.
String receiptText(ReceiptDto r, ReceiptStrings t) => [
  t.title,
  for (final block in receiptBlocks(r, t))
    [
      for (final line in block)
        line.value == null ? line.label : '${line.label}: ${line.value}',
    ].join('\n'),
].join('\n\n');
