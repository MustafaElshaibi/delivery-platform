import 'dart:async';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import 'cash_block.dart';
import 'change_line.dart';
import 'delivery_time.dart';
import 'job_controller.dart';

/// The pending offer: the courier's pay (D-011) first, then the way in straight lines, the cash
/// to collect, and a countdown by the server's clock. No customer details before acceptance
/// (D-023). Accept and decline are in the bar below (`job_action_bar.dart`).
class OfferCard extends ConsumerStatefulWidget {
  const OfferCard({super.key, required this.state});

  final JobState state;

  @override
  ConsumerState<OfferCard> createState() => _OfferCardState();
}

class _OfferCardState extends ConsumerState<OfferCard> {
  Timer? _tick;
  bool _expired = false;

  /// The seconds this offer had when the courier first saw it, for the length of the bar: every
  /// poll brings a new, smaller `secondsLeft`.
  late int _full = widget.state.offerSecondsLeft;

  @override
  void initState() {
    super.initState();
    _tick = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      setState(() {});
      if (widget.state.offerSecondsLeft == 0 && !_expired) {
        _expired = true;
        unawaited(ref.read(jobProvider.notifier).refresh());
      }
    });
  }

  @override
  void didUpdateWidget(OfferCard old) {
    super.didUpdateWidget(old);
    if (old.state.offer?.offerId != widget.state.offer?.offerId) {
      _expired = false;
      _full = widget.state.offerSecondsLeft;
    }
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context).job;
    final theme = Theme.of(context);
    final palette = context.palette;
    final offer = widget.state.offer!;
    final left = widget.state.offerSecondsLeft;
    final nominations = AppStrings.of(context).nominations;
    // Store leg (D-014): the merchant pays its courier and takes the cash.
    final employer = offer.leg == OfferDtoLeg.store
        ? offer.employerName ?? nominations.theStore
        : null;
    String money(String minor) => formatMoney(
      minor,
      exponent: offer.currencyExponent,
      currency: offer.currency,
    );
    final payout = offer.payoutMinor;
    return Card(
      key: const Key('offer-card'),
      margin: EdgeInsets.zero,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          ColoredBox(
            color: palette.deep,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
              child: Row(
                children: [
                  Expanded(
                    child: Semantics(
                      liveRegion: true,
                      child: Text(
                        s.newOffer,
                        style: theme.textTheme.titleMedium?.copyWith(
                          color: palette.onDeep,
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(width: WasselSpace.s3),
                  Icon(Icons.timer_outlined, size: 20, color: palette.onDeep),
                  const SizedBox(width: WasselSpace.s1),
                  Text(
                    s.secondsLeft(left),
                    key: const Key('offer-countdown'),
                    style: theme.textTheme.titleMedium?.copyWith(
                      color: palette.onDeep,
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
                  ),
                ],
              ),
            ),
          ),
          ExcludeSemantics(
            child: LinearProgressIndicator(
              value: _full == 0 ? 0 : (left / _full).clamp(0, 1).toDouble(),
              minHeight: 6,
              color: theme.colorScheme.primary,
              backgroundColor: palette.sunken,
            ),
          ),
          Padding(
            padding: const EdgeInsets.all(WasselSpace.s4),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (offer.deliveryWindow case final window?) ...[
                  DeliveryTime(
                    key: const Key('offer-window'),
                    localDate: window.localDate,
                    localStart: window.localStart,
                    localEnd: window.localEnd,
                  ),
                  const SizedBox(height: WasselSpace.s4),
                ],
                if (offer.arrival case final due?) ...[
                  ExpectedBy(
                    key: const Key('offer-expected-by'),
                    latest: due.latest,
                    isLate: due.isLate,
                  ),
                  const SizedBox(height: WasselSpace.s4),
                ],
                if (employer != null)
                  Text(
                    nominations.paidBy(employer),
                    key: const Key('offer-paid-by'),
                    style: theme.textTheme.titleLarge,
                  )
                else if (payout != null) ...[
                  Text(s.yourPay, style: theme.textTheme.bodySmall),
                  Text(
                    money(payout),
                    key: const Key('offer-pay'),
                    style: theme.textTheme.displayMedium,
                  ),
                ],
                const SizedBox(height: WasselSpace.s4),
                _Leg(
                  icon: Icons.storefront_rounded,
                  title: offer.storeName,
                  subtitle:
                      '${s.toStore}: ${s.km(_km(offer.distanceToStoreM))}',
                ),
                const SizedBox(height: WasselSpace.s3),
                _Leg(
                  icon: Icons.home_rounded,
                  title: '${s.trip}: ${s.km(_km(offer.tripDistanceM))}',
                  subtitle: s.straightLine,
                ),
                const SizedBox(height: WasselSpace.s4),
                CashBlock(
                  paidOnline: isPaidOnline(
                    offer.paymentMethod?.toJson(),
                    offer.cashToCollectMinor,
                  ),
                  cashToCollectMinor: offer.cashToCollectMinor,
                  amount: money(offer.cashToCollectMinor),
                  amountKey: const Key('offer-cash'),
                  cashNotes: [
                    if (employer != null)
                      Text(
                        nominations.handCashTo(employer),
                        key: const Key('offer-hand-cash'),
                      ),
                    ?changeLine(
                      context,
                      key: const Key('offer-change'),
                      paysWithMinor: offer.customerPaysWithMinor,
                      changeMinor: offer.changeNeededMinor,
                      exponent: offer.currencyExponent.toInt(),
                      currency: offer.currency,
                    ),
                  ],
                ),
                if (offer.additions case final extras?)
                  ..._extras(context, extras, money),
              ],
            ),
          ),
        ],
      ),
    );
  }

  /// The rates fixed with this offer (T-DELIVERY-012); only the ones that are set.
  List<Widget> _extras(
    BuildContext context,
    OfferDtoAdditions extras,
    String Function(String minor) money,
  ) {
    final s = AppStrings.of(context).job;
    final text = Theme.of(context).textTheme;
    final waiting = extras.waiting;
    final cap = waiting?.capMinor;
    final failed = extras.failedDeliveryMinor;
    final back = extras.returnTripMinor;
    return [
      const SizedBox(height: WasselSpace.s4),
      Column(
        key: const Key('offer-extras'),
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(s.extrasTitle, style: text.titleSmall),
          if (waiting != null)
            Text(
              '${s.extraWaiting(money(waiting.perMinuteMinor), waiting.graceMinutes.toInt())}'
              '${cap == null ? '' : ' (${s.extraCap(money(cap))})'}',
              style: text.bodySmall,
            ),
          if (failed != null)
            Text(s.extraFailed(money(failed)), style: text.bodySmall),
          if (back != null)
            Text(s.extraReturn(money(back)), style: text.bodySmall),
        ],
      ),
    ];
  }

  /// Metres to kilometres with one decimal; a straight-line estimate, so no false precision.
  static String _km(num metres) => (metres / 1000).toStringAsFixed(1);
}

/// One leg of the trip.
class _Leg extends StatelessWidget {
  const _Leg({required this.icon, required this.title, required this.subtitle});

  final IconData icon;
  final String title;
  final String subtitle;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Row(
      children: [
        IconTile(icon: icon, color: context.palette.tilePeach, size: 44),
        const SizedBox(width: WasselSpace.s3),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(title, style: theme.textTheme.titleMedium),
              Text(
                subtitle,
                style: theme.textTheme.bodySmall?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }
}
