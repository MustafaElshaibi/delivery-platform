import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';
import '../home/home_strings.dart';
import '../shop_providers.dart';

/// The steps an order has passed, with their times. Read again on each live change of the order.
final orderTimelineProvider = FutureProvider.autoDispose
    .family<List<OrderTimelineDto>, String>(
      (ref, orderId) => ref.watch(orderRepositoryProvider).timeline(orderId),
      retry: noRetry,
    );

/// The usual way of an order; what lies ahead is shown from it.
const _way = [
  'PLACED',
  'ACCEPTED',
  'COURIER_FOUND',
  'PREPARING',
  'READY',
  'ON_THE_WAY',
  'DELIVERED',
];

/// The steps still ahead. One that was skipped is not: on the way, nobody waits for "ready".
List<String> stepsAhead(Set<String> passed) {
  if (passed.contains('ENDED')) return const [];
  final last = passed.map(_way.indexOf).fold(-1, (a, b) => b > a ? b : a);
  return [
    for (final (i, step) in _way.indexed)
      if (!passed.contains(step) &&
          // The store and the courier go their ways side by side until the pickup.
          (i > last || (step == 'COURIER_FOUND' && last < 5)))
        step,
  ];
}

/// Everything that happened to an order so far and what comes next, on a sheet (T-DESIGN-007).
Future<void> showOrderUpdates(BuildContext context, String orderId) =>
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _UpdatesSheet(orderId: orderId),
    );

class _UpdatesSheet extends ConsumerWidget {
  const _UpdatesSheet({required this.orderId});

  final String orderId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref.listen(realtimeMessagesProvider, (_, next) {
      if (next.value?.payload['orderId'] == orderId) {
        ref.invalidate(orderTimelineProvider(orderId));
      }
    });
    final h = HomeStrings.of(context);
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final steps = ref.watch(orderTimelineProvider(orderId));
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.8,
        ),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(24, 0, 24, 24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Semantics(
                header: true,
                child: Text(h.updatesTitle, style: theme.textTheme.titleLarge),
              ),
              const SizedBox(height: WasselSpace.s5),
              ...switch (steps) {
                AsyncData(:final value) => _rows(context, s, value),
                AsyncError() => [
                  Text(h.updatesFailed),
                  const SizedBox(height: WasselSpace.s4),
                  FilledButton(
                    onPressed: () =>
                        ref.invalidate(orderTimelineProvider(orderId)),
                    child: Text(s.retry),
                  ),
                ],
                _ => const [
                  Skeleton(
                    child: Column(
                      children: [
                        SkeletonBox(height: 24),
                        SizedBox(height: 20),
                        SkeletonBox(height: 24),
                        SizedBox(height: 20),
                        SkeletonBox(height: 24),
                      ],
                    ),
                  ),
                ],
              },
            ],
          ),
        ),
      ),
    );
  }

  List<Widget> _rows(
    BuildContext context,
    AppStrings s,
    List<OrderTimelineDto> passed,
  ) {
    final english = s.locale.languageCode == 'en';
    final done = [
      for (final e in passed)
        if (timelineText(e.step.toJson(), english: english) case final text?)
          (text: text, at: e.at as DateTime?),
    ];
    final ahead = [
      for (final step in stepsAhead({for (final e in passed) e.step.toJson()}))
        (text: timelineText(step, english: english)!, at: null as DateTime?),
    ];
    final all = [...done, ...ahead];
    return [
      for (final (i, row) in all.indexed)
        Appear(
          index: i,
          child: _UpdateRow(
            text: row.text,
            at: row.at,
            current: i == done.length - 1,
            last: i == all.length - 1,
          ),
        ),
    ];
  }
}

class _UpdateRow extends StatelessWidget {
  const _UpdateRow({
    required this.text,
    required this.at,
    required this.current,
    required this.last,
  });

  final String text;

  /// Null for a step still ahead.
  final DateTime? at;
  final bool current;
  final bool last;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final palette = context.palette;
    final passed = at != null;
    final time = at == null
        ? null
        : MaterialLocalizations.of(context)
              .formatTimeOfDay(TimeOfDay.fromDateTime(at!.toLocal()));
    return MergeSemantics(
      child: IntrinsicHeight(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SizedBox(
              width: 28,
              child: Column(
                children: [
                  Container(
                    width: 24,
                    height: 24,
                    decoration: BoxDecoration(
                      color: passed
                          ? theme.colorScheme.primary
                          : palette.sunken,
                      shape: BoxShape.circle,
                    ),
                    child: passed
                        ? Icon(
                            Icons.check_rounded,
                            size: 16,
                            color: theme.colorScheme.onPrimary,
                          )
                        : null,
                  ),
                  if (!last)
                    Expanded(
                      child: Container(
                        width: 3,
                        color: passed && !current
                            ? theme.colorScheme.primary
                            : palette.sunken,
                      ),
                    ),
                ],
              ),
            ),
            const SizedBox(width: WasselSpace.s4),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.only(bottom: WasselSpace.s5),
                child: Wrap(
                  alignment: WrapAlignment.spaceBetween,
                  spacing: WasselSpace.s3,
                  children: [
                    Text(
                      text,
                      style: theme.textTheme.bodyLarge?.copyWith(
                        fontWeight: current ? FontWeight.w700 : null,
                        color: passed
                            ? null
                            : theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                    if (time != null)
                      Text(
                        time,
                        style: theme.textTheme.bodyMedium?.copyWith(
                          color: theme.colorScheme.onSurfaceVariant,
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// What a step is called; null for one this version does not know.
String? timelineText(String step, {required bool english}) => switch (step) {
  'PLACED' => english ? 'Order sent to the store' : 'أُرسل الطلب إلى المتجر',
  'ACCEPTED' => english ? 'The store accepted it' : 'قبل المتجر الطلب',
  'COURIER_FOUND' => english ? 'Courier found' : 'وجدنا مندوباً لطلبك',
  'PREPARING' => english ? 'Being prepared' : 'يجري تحضير الطلب',
  'READY' => english ? 'Ready at the store' : 'الطلب جاهز في المتجر',
  'COURIER_AT_STORE' =>
    english ? 'The courier reached the store' : 'وصل المندوب إلى المتجر',
  'ON_THE_WAY' => english ? 'On the way to you' : 'الطلب في الطريق إليك',
  'DELIVERED' => english ? 'Delivered' : 'تم التسليم',
  'ENDED' => english ? 'The order ended' : 'انتهى الطلب',
  _ => null,
};
