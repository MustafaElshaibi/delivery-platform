import 'dart:async';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../shop_providers.dart';
import 'order_screens.dart';
import 'order_tracking.dart' show trackingClockProvider;

/// One Idempotency-Key per proposal and decision (the whole request), kept while the app runs:
/// trying again after a lost answer, even from a reopened screen, replays the first result.
final _answerKeysProvider = Provider<Map<(String, bool), String>>((ref) => {});

/// Proposals that can no longer be answered from this screen: their time passed while shown, or
/// the server said so. Forgotten with the screen; the server decides again on the next visit.
class ClosedAmendments extends Notifier<Set<String>> {
  @override
  Set<String> build() => const {};

  void add(String amendmentId) {
    if (ref.mounted) state = {...state, amendmentId};
  }
}

final closedAmendmentsProvider =
    NotifierProvider.autoDispose<ClosedAmendments, Set<String>>(
      ClosedAmendments.new,
    );

/// The code of the last refused answer per order, so the notice survives the reload.
class RefusedAnswers extends Notifier<Map<String, String>> {
  @override
  Map<String, String> build() => const {};

  void set(String orderId, String? code) {
    if (!ref.mounted) return;
    final next = {...state}..remove(orderId);
    if (code != null) next[orderId] = code;
    state = next;
  }
}

final refusedAnswersProvider =
    NotifierProvider.autoDispose<RefusedAnswers, Map<String, String>>(
      RefusedAnswers.new,
    );

/// Why the last answer was not recorded.
class AmendmentRefusedNotice extends ConsumerWidget {
  const AmendmentRefusedNotice({super.key, required this.orderId});

  final String orderId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final code = ref.watch(refusedAnswersProvider)[orderId];
    final text = code == null
        ? null
        : AppStrings.of(context).amendmentRefusal(code);
    if (text == null) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Semantics(
        liveRegion: true,
        child: Notice(
          key: const Key('amendment-refused'),
          tone: Tone.bad,
          message: text,
        ),
      ),
    );
  }
}

/// Sends one answer and reads the order again. Returns the message to show where the customer
/// pressed, or null when the server decided (accepted or refused) and the order says the rest.
/// Holds no context or ref across the request: the screen may be gone when it ends.
Future<String?> _send(
  BuildContext context,
  WidgetRef ref, {
  required String orderId,
  required String amendmentId,
  required bool approve,
}) async {
  final s = AppStrings.of(context);
  final key = ref.read(_answerKeysProvider).putIfAbsent((
    amendmentId,
    approve,
  ), newRequestId);
  final providers = ProviderScope.containerOf(context, listen: false);
  final repository = ref.read(orderRepositoryProvider);
  final refused = ref.read(refusedAnswersProvider.notifier);
  final closed = ref.read(closedAmendmentsProvider.notifier);
  try {
    await repository.answerAmendment(
      orderId: orderId,
      amendmentId: amendmentId,
      approve: approve,
      idempotencyKey: key,
    );
    refused.set(orderId, null);
  } catch (error) {
    final failure = toApiFailure(error);
    if (failure is! ServerRejection ||
        s.amendmentRefusal(failure.code) == null) {
      return failureMessage(error, s);
    }
    refused.set(orderId, failure.code);
    if (failure.code == 'AMENDMENT_DEADLINE_PASSED' ||
        failure.code == 'ACCEPTANCE_DEADLINE_PASSED') {
      closed.add(amendmentId);
    }
  }
  providers
    ..invalidate(orderProvider(orderId))
    ..invalidate(ordersProvider)
    ..invalidate(activeOrderProvider);
  return null;
}

/// A change the store proposes, waiting for the customer's answer (D-015, T-ORDER-013). Every
/// amount is the server's; nothing is added up here. Keyed by the proposal's id, so a new
/// proposal starts from nothing.
class AmendmentCard extends ConsumerStatefulWidget {
  const AmendmentCard({super.key, required this.order});

  final OrderDto order;

  @override
  ConsumerState<AmendmentCard> createState() => _AmendmentCardState();
}

class _AmendmentCardState extends ConsumerState<AmendmentCard>
    with WidgetsBindingObserver, AutomaticKeepAliveClientMixin {
  Timer? _deadline;
  bool _busy = false;
  String? _error;

  OrderDtoPendingAmendment get _pending => widget.order.pendingAmendment!;

  /// Scrolled out of view, a request in flight and the deadline must not be forgotten.
  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    // Only a deadline that passes while shown closes the card. One that is already past by the
    // device's clock when the server still calls the proposal pending is left to the server:
    // the response carries no server time, and a phone running ahead must not block the answer.
    if (_pending.deadlineAt.isAfter(ref.read(trackingClockProvider)())) {
      _watchDeadline();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // Timers may not have run while the app was away.
    if (state == AppLifecycleState.resumed && _deadline != null) {
      _watchDeadline();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _deadline?.cancel();
    super.dispose();
  }

  void _watchDeadline() {
    _deadline?.cancel();
    _deadline = null;
    final left = _pending.deadlineAt.difference(
      ref.read(trackingClockProvider)(),
    );
    if (left > Duration.zero) {
      _deadline = Timer(left, _watchDeadline);
      return;
    }
    // Not during a build: this may run from initState or a lifecycle callback.
    scheduleMicrotask(() {
      if (!mounted) return;
      ref.read(closedAmendmentsProvider.notifier).add(_pending.id);
      ref
        ..invalidate(orderProvider(widget.order.id))
        ..invalidate(ordersProvider)
        ..invalidate(activeOrderProvider);
    });
  }

  Future<void> _accept() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final providers = ProviderScope.containerOf(context, listen: false);
    final orderId = widget.order.id;
    final error = await _send(
      context,
      ref,
      orderId: orderId,
      amendmentId: _pending.id,
      approve: true,
    );
    // Stay disabled until the order has been read again, or a second tap could follow.
    if (error == null) {
      try {
        await providers.read(orderProvider(orderId).future);
      } catch (_) {
        // The screen shows the failed reload itself.
      }
    }
    if (!mounted) return;
    setState(() {
      _busy = false;
      _error = error;
    });
  }

  void _decline() => unawaited(
    showModalBottomSheet<void>(
      context: context,
      // Closed only by its buttons: an attempt in flight must be seen to its end.
      isDismissible: false,
      enableDrag: false,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) =>
          _DeclineSheet(orderId: widget.order.id, amendmentId: _pending.id),
    ),
  );

  /// The time of day on this device, with the date when it is not today. A later order's
  /// times are all on the store city's clock (T-ORDER-011), so this one is too.
  String _clockTime(BuildContext context, DateTime at) {
    if (widget.order.deliveryWindow case final window?) {
      final moment = storeMoment(
        at,
        startsAt: window.startsAt,
        localDate: window.localDate,
        localStart: window.localStart,
        languageCode: AppStrings.of(context).locale.languageCode,
      );
      if (moment != null) return moment;
    }
    final loc = MaterialLocalizations.of(context);
    final local = at.toLocal();
    final time = loc.formatTimeOfDay(TimeOfDay.fromDateTime(local));
    final now = ref.read(trackingClockProvider)().toLocal();
    return DateUtils.isSameDay(local, now)
        ? time
        : '${loc.formatShortMonthDay(local)} $time';
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final order = widget.order;
    final pending = _pending;
    final storeValue = ref.watch(storeProvider(order.storeId));
    final store = storeValue.value;
    final over = ref.watch(closedAmendmentsProvider).contains(pending.id);
    final proposed = {
      for (final line in pending.lines) line.orderItemId: line.quantity.toInt(),
    };
    // The order's own expiry wins when both deadlines fall together (D-027).
    final accept = order.acceptanceDeadline;
    final noAnswer = accept != null && !pending.deadlineAt.isBefore(accept)
        ? s.amIfExpires
        : switch (pending.onExpiry) {
            PendingAmendmentDtoOnExpiry.cancel => s.amIfCancel,
            PendingAmendmentDtoOnExpiry.removeAndContinue => s.amIfRemove,
            // A value this version does not know: say nothing rather than guess.
            _ => null,
          };

    return Card(
      key: const Key('amendment-card'),
      margin: const EdgeInsets.only(bottom: 16),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Semantics(
              header: true,
              liveRegion: true,
              child: Text(s.amTitle, style: theme.textTheme.titleMedium),
            ),
            const SizedBox(height: 8),
            for (final item in order.items)
              if ((proposed[item.orderItemId] ?? item.quantity.toInt()) <
                  item.quantity.toInt())
                _MissingLine(
                  key: Key('amendment-line-${item.orderItemId}'),
                  item: item,
                  proposed: proposed[item.orderItemId]!,
                ),
            const Divider(height: 24),
            if (store != null)
              ..._amounts(s, store.currency.exponent.toInt())
            else if (storeValue.hasError) ...[
              Text(s.amNoAmounts),
              OutlinedButton(
                key: const Key('amendment-retry'),
                onPressed: () => ref.invalidate(storeProvider(order.storeId)),
                child: Text(s.retry),
              ),
            ] else
              const Center(child: CircularProgressIndicator()),
            const SizedBox(height: 12),
            if (over)
              Semantics(
                liveRegion: true,
                child: Text(
                  s.amTimeOver,
                  key: const Key('amendment-time-over'),
                  style: TextStyle(color: theme.colorScheme.error),
                ),
              )
            else ...[
              Text(
                s.amAnswerBy(_clockTime(context, pending.deadlineAt)),
                key: const Key('amendment-deadline'),
                style: theme.textTheme.titleSmall,
              ),
              if (noAnswer != null) Text(noAnswer),
              Text(s.amMinimum),
            ],
            if (_error != null) ...[
              const SizedBox(height: 8),
              Semantics(
                liveRegion: true,
                child: Text(
                  _error!,
                  style: TextStyle(color: theme.colorScheme.error),
                ),
              ),
            ],
            if (store != null) ...[
              const SizedBox(height: 16),
              FilledButton(
                key: const Key('amendment-accept'),
                onPressed: over || _busy ? null : _accept,
                child: _busy
                    ? const SizedBox.square(
                        dimension: 20,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : Text(s.amAccept, textAlign: TextAlign.center),
              ),
              const SizedBox(height: 8),
              OutlinedButton(
                key: const Key('amendment-decline'),
                onPressed: over || _busy ? null : _decline,
                child: Text(s.amDecline, textAlign: TextAlign.center),
              ),
            ],
          ],
        ),
      ),
    );
  }

  List<Widget> _amounts(AppStrings s, int exponent) {
    final order = widget.order;
    String money(String minor) =>
        formatMoney(minor, exponent: exponent, currency: order.currency);
    // Compared, never added up.
    final now = BigInt.parse(order.totals.discountMinor);
    final then = BigInt.parse(_pending.proposedDiscountMinor);
    return [
      _Amount(
        key: const Key('amendment-current-total'),
        label: s.amCurrentTotal,
        value: money(order.totals.payableMinor),
      ),
      _Amount(
        key: const Key('amendment-new-total'),
        label: s.amNewTotal,
        value: money(_pending.proposedPayableMinor),
        strong: true,
      ),
      if (now != BigInt.zero || then != BigInt.zero) ...[
        _Amount(
          key: const Key('amendment-current-discount'),
          label: s.amCurrentDiscount,
          value: money(order.totals.discountMinor),
        ),
        _Amount(
          key: const Key('amendment-new-discount'),
          label: s.amNewDiscount,
          value: money(_pending.proposedDiscountMinor),
        ),
        if (then < now)
          Text(then == BigInt.zero ? s.amDiscountGone : s.amDiscountSmaller),
      ],
    ];
  }
}

class _MissingLine extends StatelessWidget {
  const _MissingLine({super.key, required this.item, required this.proposed});

  final OrderItemDto item;
  final int proposed;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final old = item.quantity.toInt();
    final detail = [
      if (item.variantName != null) item.variantName!,
      ...item.options.map((o) => o.name),
    ].join(' · ');
    return MergeSemantics(
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(
              proposed == 0
                  ? Icons.remove_circle_outline
                  : Icons.arrow_downward,
              size: 20,
              color: theme.colorScheme.error,
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(localizedName(s, item.productName, item.productNameAr)),
                  if (detail.isNotEmpty)
                    Text(detail, style: theme.textTheme.bodySmall),
                  proposed == 0
                      ? Text(s.amRemoved(old))
                      : Text(
                          s.amReduced(old, proposed),
                          semanticsLabel: s.amReducedSpoken(old, proposed),
                        ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _Amount extends StatelessWidget {
  const _Amount({
    super.key,
    required this.label,
    required this.value,
    this.strong = false,
  });

  final String label;
  final String value;
  final bool strong;

  @override
  Widget build(BuildContext context) {
    final style = strong ? Theme.of(context).textTheme.titleMedium : null;
    return MergeSemantics(
      // With large text the amount moves under its label instead of overflowing.
      child: Wrap(
        alignment: WrapAlignment.spaceBetween,
        spacing: 8,
        children: [
          Text(label, style: style),
          Text(value, style: style),
        ],
      ),
    );
  }
}

/// Declining cancels the whole order, so it asks once more. It answers only the proposal it was
/// opened for.
class _DeclineSheet extends ConsumerStatefulWidget {
  const _DeclineSheet({required this.orderId, required this.amendmentId});

  final String orderId;
  final String amendmentId;

  @override
  ConsumerState<_DeclineSheet> createState() => _DeclineSheetState();
}

class _DeclineSheetState extends ConsumerState<_DeclineSheet> {
  bool _busy = false;
  String? _error;

  Future<void> _confirm() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final error = await _send(
      context,
      ref,
      orderId: widget.orderId,
      amendmentId: widget.amendmentId,
      approve: false,
    );
    if (!mounted) return;
    if (error == null) {
      Navigator.of(context).pop();
      return;
    }
    setState(() {
      _busy = false;
      _error = error;
    });
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final order = ref.watch(orderProvider(widget.orderId)).value;
    final closed = ref.watch(closedAmendmentsProvider);
    // The order behind the sheet moved on: a new proposal, none, or its time is over.
    final stale =
        !_busy &&
        ((order != null && order.pendingAmendment?.id != widget.amendmentId) ||
            closed.contains(widget.amendmentId));
    return PopScope(
      canPop: !_busy,
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(s.amDeclineTitle, style: theme.textTheme.titleLarge),
            const SizedBox(height: 8),
            Text(s.amDeclineBody),
            for (final message in [if (stale) s.amSheetStale, ?_error]) ...[
              const SizedBox(height: 8),
              Semantics(
                liveRegion: true,
                child: Text(
                  message,
                  style: TextStyle(color: theme.colorScheme.error),
                ),
              ),
            ],
            const SizedBox(height: 24),
            FilledButton(
              key: const Key('amendment-decline-confirm'),
              onPressed: _busy || stale ? null : _confirm,
              child: _busy
                  ? const SizedBox.square(
                      dimension: 20,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : Text(s.amDeclineConfirm, textAlign: TextAlign.center),
            ),
            TextButton(
              key: const Key('amendment-decline-back'),
              onPressed: _busy ? null : () => Navigator.of(context).pop(),
              child: Text(s.amDeclineBack),
            ),
          ],
        ),
      ),
    );
  }
}
