import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/routing/gate.dart';
import '../earnings/earnings_screen.dart';

/// Today's pay between jobs, a tap away from the details. Loading and a failed request show
/// nothing: the work screen never waits for it, and the earnings tab has the retry.
class TodayCard extends ConsumerWidget {
  const TodayCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final earnings = ref.watch(earningsProvider(EarningsPeriod.today)).value;
    if (earnings == null) return const SizedBox.shrink();
    final s = AppStrings.of(context).job;
    final theme = Theme.of(context);
    return Card(
      key: const Key('today-earnings'),
      margin: EdgeInsets.zero,
      child: InkWell(
        onTap: () => context.go(Routes.earnings),
        child: Padding(
          padding: const EdgeInsets.all(WasselSpace.s4),
          child: Row(
            children: [
              IconTile(
                icon: Icons.payments_rounded,
                color: context.palette.tileMint,
              ),
              const SizedBox(width: WasselSpace.s4),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(s.earnedToday, style: theme.textTheme.bodySmall),
                    Text(
                      formatMoney(
                        earnings.totalMinor,
                        exponent: earnings.currencyExponent,
                        currency: earnings.currency,
                      ),
                      style: theme.textTheme.titleLarge,
                    ),
                    Text(
                      s.deliveries(earnings.count.toInt()),
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                  ],
                ),
              ),
              const Icon(Icons.chevron_right),
            ],
          ),
        ),
      ),
    );
  }
}
