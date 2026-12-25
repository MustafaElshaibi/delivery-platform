import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../shared/widgets/ui.dart';
import 'cash_format.dart';
import 'cash_repository.dart';
import 'dispute_sheet.dart';

/// One hand-in: receipt number, date, amount, who received it and its orders. With [answerable]
/// it asks the courier to confirm or dispute it; one answer, never changed.
class HandInCard extends ConsumerStatefulWidget {
  const HandInCard({super.key, required this.handIn, this.answerable = false});

  final HandInDto handIn;
  final bool answerable;

  @override
  ConsumerState<HandInCard> createState() => _HandInCardState();
}

class _HandInCardState extends ConsumerState<HandInCard> {
  /// One key per distinct answer, so that a retry after a lost reply is recognised.
  final _keys = <String, String>{};
  bool _busy = false;
  Object? _problem;

  String _money(String minor) => formatMoney(
    minor,
    exponent: widget.handIn.currencyExponent,
    currency: widget.handIn.currency,
  );

  Future<void> _send({String? claimedMinor, String? note}) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _problem = null;
    });
    final providers = ProviderScope.containerOf(context);
    try {
      await ref
          .read(cashRepositoryProvider)
          .answer(
            handInId: widget.handIn.id,
            idempotencyKey: _keys.putIfAbsent(
              '$claimedMinor|$note',
              newRequestId,
            ),
            claimedMinor: claimedMinor,
            note: note,
          );
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _problem = e;
        _busy = false;
      });
      // Already answered elsewhere: show what the server holds.
      if (toApiFailure(e) case ServerRejection(
        code: 'HAND_IN_ALREADY_ANSWERED',
      )) {
        _reload(providers);
      }
      return;
    }
    if (mounted) setState(() => _busy = false);
    _reload(providers);
  }

  void _reload(ProviderContainer providers) => providers
    ..invalidate(myCashProvider)
    ..invalidate(handInHistoryProvider);

  Future<void> _dispute() async {
    final claim = await showDisputeSheet(context, widget.handIn);
    if (claim != null && mounted) {
      await _send(claimedMinor: claim.claimedMinor, note: claim.note);
    }
  }

  @override
  Widget build(BuildContext context) {
    final strings = AppStrings.of(context);
    final s = strings.cash;
    final h = widget.handIn;
    final text = Theme.of(context).textTheme;
    final answer = h.answer;
    final disputed = answer?.answer.toJson() == 'DISPUTED';
    return Panel(
      padding: const EdgeInsets.all(WasselSpace.s4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            s.receipt('\u2066${h.receiptNumber}\u2069'),
            style: text.titleSmall,
          ),
          Text(_money(h.amountMinor), style: text.titleLarge),
          Text(dayAndTime(context, h.createdAt), style: text.bodySmall),
          Text(s.receivedBy(h.receivedByName), style: text.bodySmall),
          const SizedBox(height: WasselSpace.s2),
          for (final o in h.orders)
            AmountTile(
              title: s.order(orderRef(o.orderNumber)),
              subtitle: dayAndTime(context, o.deliveredAt),
              amount: _money(o.amountMinor),
            ),
          if (answer != null)
            Notice(
              key: Key('hand-in-answer-${h.id}'),
              message: [
                disputed
                    ? s.disputed(_money(answer.claimedMinor ?? '0'))
                    : s.confirmed,
                if (answer.note != null) answer.note!,
                if (h.reviewedAt != null) s.reviewed,
              ].join('\n'),
              icon: disputed
                  ? Icons.error_outline_rounded
                  : Icons.check_circle_outline_rounded,
              tone: disputed ? Tone.bad : Tone.neutral,
            )
          else if (widget.answerable) ...[
            const SizedBox(height: WasselSpace.s2),
            if (_problem != null)
              Padding(
                padding: const EdgeInsets.only(bottom: WasselSpace.s2),
                child: Semantics(
                  liveRegion: true,
                  child: Notice(
                    key: const Key('hand-in-problem'),
                    message: failureMessage(_problem!, strings),
                    icon: Icons.error_outline_rounded,
                    tone: Tone.bad,
                  ),
                ),
              ),
            FilledButton(
              key: Key('hand-in-confirm-${h.id}'),
              onPressed: _busy ? null : () => _send(),
              child: ButtonLabel(s.confirm, busy: _busy),
            ),
            const SizedBox(height: WasselSpace.s2),
            OutlinedButton(
              key: Key('hand-in-wrong-${h.id}'),
              onPressed: _busy ? null : _dispute,
              child: ButtonLabel(s.wrong, busy: false),
            ),
          ] else if (h.answerRequested)
            Notice(message: s.waiting, icon: Icons.schedule_rounded),
        ],
      ),
    );
  }
}
