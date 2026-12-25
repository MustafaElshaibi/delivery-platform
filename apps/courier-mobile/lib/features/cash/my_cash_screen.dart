import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../shared/widgets/async_view.dart';
import '../../shared/widgets/ui.dart';
import 'cash_format.dart';
import 'cash_repository.dart';
import 'hand_in_card.dart';

/// "My cash" (T-SETTLEMENT-009): hand-ins waiting for an answer, the platform cash held order by
/// order, open shortages and past hand-ins. A merchant's courier holds the store's cash, which
/// the platform does not count.
class MyCashScreen extends ConsumerWidget {
  const MyCashScreen({super.key});

  Future<void> _refresh(WidgetRef ref) async {
    ref
      ..invalidate(handInHistoryProvider)
      ..invalidate(myCashProvider);
    await ref.read(myCashProvider.future);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context).cash;
    return Scaffold(
      appBar: AppBar(title: Text(s.title)),
      body: RefreshIndicator(
        onRefresh: () => _refresh(ref),
        child: SingleChildScrollView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
          child: AsyncView(
            value: ref.watch(myCashProvider),
            onRetry: () => ref.invalidate(myCashProvider),
            data: (cash) => _MyCashBody(cash),
          ),
        ),
      ),
    );
  }
}

class _MyCashBody extends StatelessWidget {
  const _MyCashBody(this.cash);

  final MyCashDto cash;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context).cash;
    final text = Theme.of(context).textTheme;
    String money(String minor) => formatMoney(
      minor,
      exponent: cash.currencyExponent,
      currency: cash.currency,
    );
    Widget heading(String title) => Padding(
      padding: const EdgeInsets.only(
        top: WasselSpace.s4,
        bottom: WasselSpace.s2,
      ),
      child: Semantics(
        header: true,
        child: Text(title, style: text.titleMedium),
      ),
    );
    final waiting = [
      if (cash.awaitingAnswer.isNotEmpty) ...[
        heading(s.waitingTitle),
        for (final h in cash.awaitingAnswer) ...[
          HandInCard(key: ValueKey(h.id), handIn: h, answerable: true),
          const SizedBox(height: WasselSpace.s2),
        ],
      ],
    ];
    final merchant = cash.kind == MyCashDtoKind.merchant;
    final store = Notice(
      key: const Key('cash-merchant'),
      message: s.merchant(cash.employerName ?? s.theStore),
      icon: Icons.storefront_outlined,
    );
    // A merchant's courier may still hold platform cash from before: that part stays visible.
    if (merchant && cash.heldMinor == '0' && cash.openShortages.isEmpty) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [...waiting, store],
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ...waiting,
        if (merchant) store,
        const SizedBox(height: WasselSpace.s2),
        MoneyBlock(
          label: s.held,
          amount: money(cash.heldMinor),
          amountKey: const Key('cash-held'),
          icon: Icons.payments_outlined,
          tone: cashTone(cash.heldMinor),
        ),
        heading(s.openTitle),
        if (cash.openOrders.isEmpty)
          EmptyPanel(key: const Key('cash-none'), message: s.noOpen)
        else
          Panel(
            padding: const EdgeInsets.symmetric(
              horizontal: WasselSpace.s4,
              vertical: WasselSpace.s1,
            ),
            child: Column(
              children: [
                for (final (i, o) in cash.openOrders.indexed) ...[
                  if (i > 0) const Divider(),
                  AmountTile(
                    key: Key('open-order-${o.orderId}'),
                    title: s.order(orderRef(o.orderNumber)),
                    subtitle: [
                      dayAndTime(context, o.deliveredAt),
                      if (o.openMinor != o.collectedMinor)
                        s.recorded(money(o.collectedMinor)),
                    ].join('\n'),
                    amount: money(o.openMinor),
                  ),
                ],
              ],
            ),
          ),
        if (cash.openOrderCount > cash.openOrders.length)
          Text(
            s.moreOrders(cash.openOrders.length, cash.openOrderCount.toInt()),
            style: text.bodySmall,
          ),
        if (cash.openShortages.isNotEmpty) ...[
          heading(s.shortagesTitle),
          Panel(
            padding: const EdgeInsets.symmetric(
              horizontal: WasselSpace.s4,
              vertical: WasselSpace.s1,
            ),
            child: Column(
              children: [
                for (final (i, d) in cash.openShortages.indexed) ...[
                  if (i > 0) const Divider(),
                  AmountTile(
                    key: Key('shortage-${d.id}'),
                    title: s.shortage,
                    subtitle: [
                      dayAndTime(context, d.createdAt),
                      for (final o in d.orders)
                        s.order(orderRef(o.orderNumber)),
                    ].join('\n'),
                    amount: money(d.amountMinor),
                  ),
                ],
              ],
            ),
          ),
        ],
        heading(s.historyTitle),
        const _History(),
      ],
    );
  }
}

class _History extends ConsumerWidget {
  const _History();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context).cash;
    return AsyncView(
      value: ref.watch(handInHistoryProvider),
      onRetry: () => ref.invalidate(handInHistoryProvider),
      data: (pages) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (pages.items.isEmpty)
            EmptyPanel(key: const Key('hand-ins-none'), message: s.noHistory),
          for (final h in pages.items) ...[
            HandInCard(key: ValueKey('history-${h.id}'), handIn: h),
            const SizedBox(height: WasselSpace.s2),
          ],
          if (pages.nextCursor != null)
            OutlinedButton(
              key: const Key('hand-ins-more'),
              onPressed: () => ref
                  .read(handInHistoryProvider.notifier)
                  .more()
                  .catchError((Object _) {}),
              child: Text(s.loadMore),
            ),
        ],
      ),
    );
  }
}
