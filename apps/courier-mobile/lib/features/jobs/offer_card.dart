import 'dart:async';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import 'job_controller.dart';

/// The pending offer: store, straight-line distances, the courier's pay (D-011), cash to collect
/// and a countdown by the server's clock. No customer details before acceptance (D-023).
class OfferCard extends ConsumerStatefulWidget {
  const OfferCard({super.key, required this.state});

  final JobState state;

  @override
  ConsumerState<OfferCard> createState() => _OfferCardState();
}

class _OfferCardState extends ConsumerState<OfferCard> {
  Timer? _tick;
  bool _expired = false;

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
    final offer = widget.state.offer!;
    final controller = ref.read(jobProvider.notifier);
    final left = widget.state.offerSecondsLeft;
    final busy = widget.state.busy;
    final nominations = AppStrings.of(context).nominations;
    // Store leg (D-014): the merchant pays its courier and takes the cash.
    final employer = offer.leg == OfferDtoLeg.store
        ? offer.employerName ?? nominations.theStore
        : null;
    return Card(
      key: const Key('offer-card'),
      color: theme.colorScheme.tertiaryContainer,
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(s.newOffer, style: theme.textTheme.titleMedium),
                ),
                Semantics(
                  liveRegion: true,
                  child: Text(
                    s.secondsLeft(left),
                    key: const Key('offer-countdown'),
                    style: theme.textTheme.titleMedium,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Text(offer.storeName, style: theme.textTheme.headlineSmall),
            const SizedBox(height: 8),
            Text(
              '${s.toStore}: ${s.km(_km(offer.distanceToStoreM))} · '
              '${s.trip}: ${s.km(_km(offer.tripDistanceM))}',
            ),
            Text(s.straightLine, style: theme.textTheme.bodySmall),
            if (employer != null) ...[
              const SizedBox(height: 8),
              Text(
                nominations.paidBy(employer),
                key: const Key('offer-paid-by'),
                style: theme.textTheme.titleMedium,
              ),
            ] else if (offer.payoutMinor != null) ...[
              const SizedBox(height: 8),
              Text(
                '${s.yourPay}: ${formatMoney(offer.payoutMinor!, exponent: offer.currencyExponent, currency: offer.currency)}',
                key: const Key('offer-pay'),
                style: theme.textTheme.titleLarge,
              ),
            ],
            if (offer.additions case final extras?) ..._extras(context, extras),
            const SizedBox(height: 8),
            Text(
              '${s.cashToCollect}: ${formatMoney(offer.cashToCollectMinor, exponent: offer.currencyExponent, currency: offer.currency)}',
              key: const Key('offer-cash'),
              style: theme.textTheme.titleMedium,
            ),
            if (employer != null)
              Text(
                nominations.handCashTo(employer),
                key: const Key('offer-hand-cash'),
              ),
            const SizedBox(height: 16),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    key: const Key('offer-decline'),
                    onPressed: busy ? null : controller.decline,
                    child: Text(s.decline),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: FilledButton(
                    key: const Key('offer-accept'),
                    onPressed: busy || left == 0 ? null : controller.accept,
                    child: busy
                        ? const SizedBox.square(
                            dimension: 20,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : Text(s.accept),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  /// The rates fixed with this offer (T-DELIVERY-012); only the ones that are set.
  List<Widget> _extras(BuildContext context, OfferDtoAdditions extras) {
    final s = AppStrings.of(context).job;
    final offer = widget.state.offer!;
    String money(String minor) => formatMoney(
      minor,
      exponent: offer.currencyExponent,
      currency: offer.currency,
    );
    final waiting = extras.waiting;
    final cap = waiting?.capMinor;
    final failed = extras.failedDeliveryMinor;
    final back = extras.returnTripMinor;
    return [
      const SizedBox(height: 8),
      Column(
        key: const Key('offer-extras'),
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(s.extrasTitle, style: Theme.of(context).textTheme.titleSmall),
          if (waiting != null)
            Text(
              '${s.extraWaiting(money(waiting.perMinuteMinor), waiting.graceMinutes.toInt())}'
              '${cap == null ? '' : ' (${s.extraCap(money(cap))})'}',
            ),
          if (failed != null) Text(s.extraFailed(money(failed))),
          if (back != null) Text(s.extraReturn(money(back))),
        ],
      ),
    ];
  }

  /// Metres to kilometres with one decimal; a straight-line estimate, so no false precision.
  static String _km(num metres) => (metres / 1000).toStringAsFixed(1);
}
