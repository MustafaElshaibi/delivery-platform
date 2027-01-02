import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/external_apps.dart';
import '../../core/l10n/app_strings.dart';
import '../../shared/widgets/async_view.dart';
import '../shop_providers.dart';
import 'receipt_content.dart';
import 'receipt_strings.dart';

final receiptProvider = FutureProvider.autoDispose.family<ReceiptDto, String>(
  (ref, orderId) => ref.watch(orderRepositoryProvider).receipt(orderId),
  retry: noRetry,
);

/// The receipt of a delivered order (T-ORDER-014), first in the app's language; a button shows
/// it in the other one.
class ReceiptScreen extends ConsumerStatefulWidget {
  const ReceiptScreen({super.key, required this.orderId});

  final String orderId;

  @override
  ConsumerState<ReceiptScreen> createState() => _ReceiptScreenState();
}

class _ReceiptScreenState extends ConsumerState<ReceiptScreen> {
  String? _language;

  @override
  Widget build(BuildContext context) {
    final appLanguage = AppStrings.of(context).locale.languageCode;
    final t = ReceiptStrings.of(_language ?? appLanguage);
    final other = ReceiptStrings.of(t.languageCode == 'ar' ? 'en' : 'ar');
    final receipt = receiptProvider(widget.orderId);
    return Scaffold(
      appBar: AppBar(
        title: Text(ReceiptStrings.of(appLanguage).title),
        actions: [
          TextButton(
            key: const Key('receipt-language'),
            onPressed: () => setState(() => _language = other.languageCode),
            child: Text(other.languageName),
          ),
        ],
      ),
      body: AsyncView(
        value: ref.watch(receipt),
        onRetry: () => ref.invalidate(receipt),
        data: (r) => Directionality(
          textDirection: t.languageCode == 'ar'
              ? TextDirection.rtl
              : TextDirection.ltr,
          child: _Body(orderId: widget.orderId, receipt: r, strings: t),
        ),
      ),
    );
  }
}

class _Body extends StatelessWidget {
  const _Body({
    required this.orderId,
    required this.receipt,
    required this.strings,
  });

  final String orderId;
  final ReceiptDto receipt;
  final ReceiptStrings strings;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final block in receiptBlocks(receipt, strings)) ...[
            for (final line in block)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 2),
                // With large text the value moves under its label.
                child: Wrap(
                  alignment: WrapAlignment.spaceBetween,
                  spacing: 8,
                  children: [
                    Text(
                      line.label,
                      style: line.strong ? theme.textTheme.titleMedium : null,
                    ),
                    if (line.value case final value?)
                      Text(
                        value,
                        style: line.strong ? theme.textTheme.titleMedium : null,
                      ),
                  ],
                ),
              ),
            const Divider(height: 24),
          ],
          const SizedBox(height: WasselSpace.s2),
          _PdfButtons(orderId: orderId, receipt: receipt, strings: strings),
          const SizedBox(height: WasselSpace.s2),
          TextButton.icon(
            key: const Key('receipt-copy'),
            icon: const Icon(Icons.copy_rounded),
            label: Text(strings.copy),
            onPressed: () async {
              final messenger = ScaffoldMessenger.of(context);
              await Clipboard.setData(
                ClipboardData(text: receiptText(receipt, strings)),
              );
              messenger.showSnackBar(SnackBar(content: Text(strings.copied)));
            },
          ),
        ],
      ),
    );
  }
}

/// The receipt as a PDF in the platform's design, made by the server: to print, save or share.
class _PdfButtons extends ConsumerStatefulWidget {
  const _PdfButtons({
    required this.orderId,
    required this.receipt,
    required this.strings,
  });

  final String orderId;
  final ReceiptDto receipt;
  final ReceiptStrings strings;

  @override
  ConsumerState<_PdfButtons> createState() => _PdfButtonsState();
}

class _PdfButtonsState extends ConsumerState<_PdfButtons> {
  bool _busy = false;

  Future<void> _open({required bool share}) async {
    final messenger = ScaffoldMessenger.of(context);
    final t = widget.strings;
    final output = ref.read(pdfOutputProvider);
    final orders = ref.read(orderRepositoryProvider);
    setState(() => _busy = true);
    try {
      final pdf = await orders.receiptPdf(widget.orderId, t.languageCode);
      final number = widget.receipt.number.replaceAll(
        RegExp('[^0-9A-Za-z]'),
        '',
      );
      final name = 'wassel-receipt-$number.pdf';
      await (share ? output.share(pdf, name) : output.print(pdf, name));
    } on Object {
      messenger.showSnackBar(SnackBar(content: Text(t.pdfFailed)));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      FilledButton.icon(
        key: const Key('receipt-print'),
        icon: const Icon(Icons.print_rounded),
        label: Text(widget.strings.printPdf),
        onPressed: _busy ? null : () => _open(share: false),
      ),
      const SizedBox(height: WasselSpace.s2),
      OutlinedButton.icon(
        key: const Key('receipt-share'),
        icon: const Icon(Icons.share_rounded),
        label: Text(widget.strings.sharePdf),
        onPressed: _busy ? null : () => _open(share: true),
      ),
    ],
  );
}
