import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
import '../../shared/widgets/ui.dart';
import '../cash/my_cash_entry.dart';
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
      appBar: AppBar(
        automaticallyImplyLeading: false,
        title: Text(s.earningsTitle),
      ),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(earningsProvider(_period).future),
        child: SingleChildScrollView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              SegmentedButton<EarningsPeriod>(
                key: const Key('earnings-period'),
                showSelectedIcon: false,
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
              const SizedBox(height: WasselSpace.s4),
              const StoreDeliveryNote(),
              const MyCashEntry(),
              const SizedBox(height: WasselSpace.s2),
              Card(
                margin: EdgeInsets.zero,
                child: ListTile(
                  key: const Key('open-statements'),
                  minTileHeight: 60,
                  leading: const Icon(Icons.receipt_long_outlined),
                  title: Text(AppStrings.of(context).statements.entry),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => context.push(Routes.statements),
                ),
              ),
              const SizedBox(height: WasselSpace.s3),
              AsyncView(
                value: value,
                onRetry: () => ref.invalidate(earningsProvider(_period)),
                data: (e) => _EarningsBody(earnings: e),
              ),
            ],
          ),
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
    final text = Theme.of(context).textTheme;
    final palette = context.palette;
    String money(String minor) => formatMoney(
      minor,
      exponent: earnings.currencyExponent,
      currency: earnings.currency,
    );
    final time = MaterialLocalizations.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Panel(
          color: palette.deep,
          padding: const EdgeInsets.all(WasselSpace.s5),
          child: DefaultTextStyle.merge(
            style: TextStyle(color: palette.onDeep),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(s.earningsTotal),
                Text(
                  money(earnings.totalMinor),
                  key: const Key('earnings-total'),
                  style: text.displayMedium?.copyWith(color: palette.accent),
                ),
                Text(
                  s.deliveries(earnings.count.toInt()),
                  key: const Key('earnings-count'),
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: WasselSpace.s2),
        Text(s.earningsNote, style: text.bodySmall),
        const SizedBox(height: WasselSpace.s3),
        if (earnings.deliveries.isEmpty)
          EmptyPanel(key: const Key('earnings-empty'), message: s.earningsNone)
        else
          Panel(
            padding: const EdgeInsets.symmetric(
              horizontal: WasselSpace.s4,
              vertical: WasselSpace.s1,
            ),
            child: Column(
              children: [
                for (final (i, d) in earnings.deliveries.indexed) ...[
                  if (i > 0) const Divider(),
                  AmountTile(
                    key: Key('earning-${d.deliveryId}'),
                    title: d.storeName,
                    subtitle:
                        '${time.formatShortMonthDay(d.deliveredAt.toLocal())} · '
                        '${time.formatTimeOfDay(TimeOfDay.fromDateTime(d.deliveredAt.toLocal()))}',
                    amount: d.payoutMinor == null
                        ? s.payNotSet
                        : money(d.payoutMinor!),
                  ),
                ],
              ],
            ),
          ),
      ],
    );
  }
}
