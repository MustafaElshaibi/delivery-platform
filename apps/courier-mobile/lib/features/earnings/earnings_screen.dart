import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
import 'store_delivery_note.dart';

typedef Earnings = EarningsDto;

/// The periods the courier can look at, counted on the phone's clock.
enum EarningsPeriod { today, last7Days }

/// Start of [period] in local time: today's midnight, or midnight six days before.
DateTime periodStart(EarningsPeriod period, DateTime now) {
  final midnight = DateTime(now.year, now.month, now.day);
  return period == EarningsPeriod.today
      ? midnight
      : DateTime(midnight.year, midnight.month, midnight.day - 6);
}

/// The courier's pay for delivered deliveries (T-DELIVERY-010, D-011). Read only.
class EarningsRepository {
  EarningsRepository(this._mobile);

  final MobileApi _mobile;

  Future<Earnings> since(DateTime start) async => (await callApi(
    () => _mobile.api.couriers.courierEarningsEarnings(
      since: start.toUtc().toIso8601String(),
    ),
  )).data;
}

final earningsRepositoryProvider = Provider(
  (ref) => EarningsRepository(ref.watch(mobileApiProvider)),
);

/// The clock, replaced in tests.
final clockProvider = Provider<DateTime Function()>((ref) => DateTime.now);

final earningsProvider = FutureProvider.autoDispose
    .family<Earnings, EarningsPeriod>((ref, period) {
      final start = periodStart(period, ref.read(clockProvider)());
      return ref.read(earningsRepositoryProvider).since(start);
    });

class EarningsScreen extends ConsumerStatefulWidget {
  const EarningsScreen({super.key});

  @override
  ConsumerState<EarningsScreen> createState() => _EarningsScreenState();
}

class _EarningsScreenState extends ConsumerState<EarningsScreen> {
  EarningsPeriod _period = EarningsPeriod.today;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context).job;
    final value = ref.watch(earningsProvider(_period));
    return Scaffold(
      appBar: AppBar(title: Text(s.earningsTitle)),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(earningsProvider(_period).future),
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            const StoreDeliveryNote(),
            Card(
              child: ListTile(
                key: const Key('open-statements'),
                leading: const Icon(Icons.receipt_long_outlined),
                title: Text(AppStrings.of(context).statements.entry),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => context.push(Routes.statements),
              ),
            ),
            const SizedBox(height: 8),
            SegmentedButton<EarningsPeriod>(
              key: const Key('earnings-period'),
              segments: [
                ButtonSegment(
                  value: EarningsPeriod.today,
                  label: Text(s.today),
                ),
                ButtonSegment(
                  value: EarningsPeriod.last7Days,
                  label: Text(s.last7Days),
                ),
              ],
              selected: {_period},
              onSelectionChanged: (v) => setState(() => _period = v.first),
            ),
            const SizedBox(height: 16),
            AsyncView(
              value: value,
              onRetry: () => ref.invalidate(earningsProvider(_period)),
              data: (e) => _EarningsBody(earnings: e),
            ),
          ],
        ),
      ),
    );
  }
}

class _EarningsBody extends StatelessWidget {
  const _EarningsBody({required this.earnings});

  final Earnings earnings;

  @override
  Widget build(BuildContext context) {
    final strings = AppStrings.of(context);
    final s = strings.job;
    final theme = Theme.of(context);
    String money(String minor) => formatMoney(
      minor,
      exponent: earnings.currencyExponent,
      currency: earnings.currency,
    );
    final time = MaterialLocalizations.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(s.earningsTotal, style: theme.textTheme.titleSmall),
                Text(
                  money(earnings.totalMinor),
                  key: const Key('earnings-total'),
                  style: theme.textTheme.headlineMedium,
                ),
                Text(
                  s.deliveries(earnings.count.toInt()),
                  key: const Key('earnings-count'),
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 8),
        Text(s.earningsNote, style: theme.textTheme.bodySmall),
        const SizedBox(height: 8),
        if (earnings.deliveries.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 24),
            child: Text(s.earningsNone, key: const Key('earnings-empty')),
          ),
        for (final d in earnings.deliveries)
          ListTile(
            key: Key('earning-${d.deliveryId}'),
            contentPadding: EdgeInsets.zero,
            title: Text(d.storeName),
            subtitle: Text(
              '${time.formatShortMonthDay(d.deliveredAt.toLocal())} · '
              '${time.formatTimeOfDay(TimeOfDay.fromDateTime(d.deliveredAt.toLocal()))}',
            ),
            trailing: Text(
              d.payoutMinor == null ? s.payNotSet : money(d.payoutMinor!),
              style: theme.textTheme.titleMedium,
            ),
          ),
      ],
    );
  }
}
