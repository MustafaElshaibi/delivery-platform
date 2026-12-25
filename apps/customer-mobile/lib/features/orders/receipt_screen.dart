import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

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
          child: _Body(receipt: r, strings: t),
        ),
      ),
    );
  }
}

class _Body extends StatelessWidget {
  const _Body({required this.receipt, required this.strings});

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
          FilledButton.icon(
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
