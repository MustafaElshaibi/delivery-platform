import 'dart:async';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../shared/widgets/ui.dart';
import '../evidence/evidence_controller.dart';
import '../evidence/evidence_widgets.dart';
import 'cash_block.dart';
import 'job_controller.dart';
import 'job_repository.dart';

/// The incident causes the API accepts (D-009).
const failureCauses = [
  'CUSTOMER_UNREACHABLE',
  'INCORRECT_ADDRESS',
  'CUSTOMER_REFUSED',
  'GOODS_DAMAGED_OR_MISSING',
  'MERCHANT_ERROR',
  'COURIER_PROBLEM',
  'SAFETY_INCIDENT',
  'PLATFORM_FAILURE',
];

/// Minor units as the plain amount a courier would type ("1700.00"), to prefill the cash field.
String minorAsInput(String minor, int exponent) {
  final digits = BigInt.parse(minor).toString().padLeft(exponent + 1, '0');
  if (exponent == 0) return digits;
  return '${digits.substring(0, digits.length - exponent)}.'
      '${digits.substring(digits.length - exponent)}';
}

Future<void> showDeliveredSheet(BuildContext context, ActiveDelivery d) =>
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      useSafeArea: true,
      builder: (_) => _DeliveredSheet(delivery: d),
    );

Future<void> showProblemSheet(BuildContext context, ActiveDelivery d) =>
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      useSafeArea: true,
      builder: (_) =>
          _ProblemSheet(delivery: DeliveryRef(d.deliveryId, d.storeName)),
    );

Future<void> showGiveBackDialog(BuildContext context) => showDialog<void>(
  context: context,
  // On the work screen's own navigator, like the sheets, so that screen knows it is covered
  // and leaves the error to the dialog.
  useRootNavigator: false,
  builder: (_) => const _GiveBackDialog(),
);

/// Padding that keeps a bottom sheet above the keyboard.
Widget _sheet(BuildContext context, List<Widget> children) => Padding(
  padding: EdgeInsets.only(
    left: 20,
    right: 20,
    bottom: 20 + MediaQuery.viewInsetsOf(context).bottom,
  ),
  child: SingleChildScrollView(
    child: Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: children,
    ),
  ),
);

Widget _error(BuildContext context, Object? problem) {
  if (problem == null) return const SizedBox.shrink();
  return Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: Semantics(
      liveRegion: true,
      child: Notice(
        key: const Key('sheet-problem'),
        message: failureMessage(problem, AppStrings.of(context)),
        icon: Icons.error_outline_rounded,
        tone: Tone.bad,
      ),
    ),
  );
}

class _DeliveredSheet extends ConsumerStatefulWidget {
  const _DeliveredSheet({required this.delivery});

  final ActiveDelivery delivery;

  @override
  ConsumerState<_DeliveredSheet> createState() => _DeliveredSheetState();
}

class _DeliveredSheetState extends ConsumerState<_DeliveredSheet> {
  late final TextEditingController _amount = TextEditingController(
    text: minorAsInput(
      widget.delivery.cashToCollectMinor,
      widget.delivery.currencyExponent,
    ),
  );
  final _pin = TextEditingController();

  @override
  void dispose() {
    _amount.dispose();
    _pin.dispose();
    super.dispose();
  }

  /// D-025: whether the courier must type the customer's code.
  bool get _needsPin =>
      _current.pinRequired && _current.handover?.state.toJson() != 'CONFIRMED';
  bool get _locked => _current.handover?.state.toJson() == 'LOCKED';

  /// The delivery as last loaded: a refused code reloads it, so the attempts left and a lock
  /// show at once (the sheet was opened with the earlier copy).
  ActiveDelivery get _current {
    final latest = ref.read(jobProvider).value?.delivery;
    return latest != null && latest.deliveryId == widget.delivery.deliveryId
        ? latest
        : widget.delivery;
  }

  /// The typed code in ASCII digits (Arabic keyboards type ٠–٩), or null until it is 6 digits.
  String? get _pinValue {
    final v = toAsciiDigits(_pin.text.trim());
    return RegExp(r'^[0-9]{6}$').hasMatch(v) ? v : null;
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context).job;
    final d = widget.delivery;
    final job = ref.watch(jobProvider).value;
    // Paid by card: there is no cash to count, so none to record or to dispute.
    final paid = isPaidOnline(d.paymentMethod?.toJson(), d.cashToCollectMinor);
    final minor = paid
        ? '0'
        : parseMoneyInput(_amount.text, exponent: d.currencyExponent);
    final differs = minor != null && minor != d.cashToCollectMinor;
    final pinMissing = _needsPin && (_locked || _pinValue == null);
    return _sheet(context, [
      if (d.pinRequired) ..._pinSection(context, s),
      if (!paid) ...[
        Text(s.cashTitle, style: Theme.of(context).textTheme.titleLarge),
        const SizedBox(height: 12),
      ],
      CashBlock(
        paidOnline: paid,
        cashToCollectMinor: d.cashToCollectMinor,
        label: s.amountDue,
        amount: formatMoney(
          d.cashToCollectMinor,
          exponent: d.currencyExponent,
          currency: d.currency,
        ),
        cashNotes: [
          if (d.leg == CurrentDeliveryDtoLeg.store)
            Text(
              AppStrings.of(context).nominations.handCashTo(
                d.employerName ?? AppStrings.of(context).nominations.theStore,
              ),
              key: const Key('sheet-hand-cash'),
            ),
        ],
      ),
      if (!paid) ...[
        const SizedBox(height: 16),
        TextField(
          key: const Key('cash-kept'),
          controller: _amount,
          keyboardType: const TextInputType.numberWithOptions(decimal: true),
          textDirection: TextDirection.ltr,
          style: Theme.of(context).textTheme.titleLarge,
          onChanged: (_) => setState(() {}),
          decoration: InputDecoration(
            labelText: s.cashKept,
            helperText: s.cashKeptHelp,
            suffix: Padding(
              padding: const EdgeInsetsDirectional.only(start: WasselSpace.s2),
              child: Text(d.currency),
            ),
            errorText: minor == null ? s.amountInvalid : null,
          ),
        ),
        if (differs) ...[
          const SizedBox(height: 8),
          Notice(
            key: const Key('cash-differs'),
            message: BigInt.parse(minor) > BigInt.parse(d.cashToCollectMinor)
                ? AppStrings.of(context).change.overpayment
                : s.amountDiffers,
          ),
        ],
      ],
      const SizedBox(height: 16),
      _error(context, job?.problem),
      // The usual case is the only main action, and it never records a dispute.
      FilledButton(
        key: const Key('confirm-delivered'),
        style: bigButton(context),
        onPressed: minor == null || pinMissing || (job?.busy ?? false)
            ? null
            : () => _deliver(minor, disputed: false),
        child: ButtonLabel(s.confirmDelivered, busy: job?.busy ?? false),
      ),
      if (!paid) ...[
        const SizedBox(height: 24),
        // A dispute opens a case for support, so it is apart from the main action and confirmed
        // first (an accidental tap on the device recorded one).
        TextButton(
          key: const Key('report-dispute'),
          onPressed: minor == null || pinMissing || (job?.busy ?? false)
              ? null
              : () => _confirmDispute(minor),
          child: Text(s.customerDisputes),
        ),
      ],
    ]);
  }

  Future<void> _deliver(String minor, {required bool disputed}) async {
    final navigator = Navigator.of(context);
    final done = await ref
        .read(jobProvider.notifier)
        .act(
          DeliveryAction.delivered,
          ActionInput(
            collectedMinor: minor,
            disputed: disputed,
            pin: _needsPin ? _pinValue : null,
          ),
        );
    if (done && mounted) navigator.pop();
  }

  /// The code field, or why none is needed. The code confirms the handover only; the cash
  /// below is recorded separately (D-025).
  List<Widget> _pinSection(BuildContext context, JobStrings s) {
    final handover = _current.handover;
    if (!_needsPin) {
      return [
        Notice(
          key: const Key('pin-by-support'),
          message: s.pinBySupport,
          icon: Icons.check_circle_outline_rounded,
          tone: Tone.good,
        ),
        const SizedBox(height: 16),
      ];
    }
    if (_locked) {
      return [
        Notice(
          key: const Key('pin-locked'),
          message: s.pinLockedHelp,
          icon: Icons.lock_outline_rounded,
          tone: Tone.bad,
        ),
        const SizedBox(height: 16),
      ];
    }
    final typed = _pin.text.trim().isNotEmpty;
    return [
      Text(s.pinTitle, style: Theme.of(context).textTheme.titleLarge),
      const SizedBox(height: 4),
      Text(s.pinHelp),
      const SizedBox(height: 8),
      TextField(
        key: const Key('delivery-pin'),
        controller: _pin,
        keyboardType: TextInputType.number,
        textDirection: TextDirection.ltr,
        maxLength: 6,
        style: Theme.of(context).textTheme.titleLarge,
        onChanged: (_) => setState(() {}),
        decoration: InputDecoration(
          labelText: s.pinTitle,
          errorText: typed && _pinValue == null ? s.pinInvalid : null,
          helperText: handover == null
              ? null
              : s.pinAttemptsLeft(handover.attemptsLeft.toInt()),
        ),
      ),
      const SizedBox(height: 16),
    ];
  }

  Future<void> _confirmDispute(String minor) async {
    final s = AppStrings.of(context).job;
    final d = widget.delivery;
    final sure = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: Text(s.disputeTitle),
        content: Text(
          s.disputeBody(
            formatMoney(
              minor,
              exponent: d.currencyExponent,
              currency: d.currency,
            ),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialog).pop(false),
            child: Text(s.cancel),
          ),
          FilledButton(
            key: const Key('confirm-dispute'),
            onPressed: () => Navigator.of(dialog).pop(true),
            child: Text(s.recordDispute),
          ),
        ],
      ),
    );
    if (sure == true && mounted) await _deliver(minor, disputed: true);
  }
}

class _ProblemSheet extends ConsumerStatefulWidget {
  const _ProblemSheet({required this.delivery});

  final DeliveryRef delivery;

  @override
  ConsumerState<_ProblemSheet> createState() => _ProblemSheetState();
}

class _ProblemSheetState extends ConsumerState<_ProblemSheet> {
  String? _cause;
  int _attempts = 0;
  final _note = TextEditingController();

  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context).job;
    final job = ref.watch(jobProvider).value;
    final evidence = AppStrings.of(context).evidence;
    final photos = ref.watch(
      evidenceProvider.select((e) => e.pendingFor(widget.delivery.deliveryId)),
    );
    return _sheet(context, [
      Text(s.problemTitle, style: Theme.of(context).textTheme.titleLarge),
      const SizedBox(height: 4),
      Text(s.problemIntro),
      const SizedBox(height: 8),
      RadioGroup<String>(
        groupValue: _cause,
        onChanged: (v) => setState(() => _cause = v),
        child: Column(
          children: [
            for (final c in failureCauses)
              RadioListTile<String>(
                key: Key('cause-$c'),
                contentPadding: EdgeInsets.zero,
                value: c,
                title: Text(s.cause(c)),
              ),
          ],
        ),
      ),
      if (_cause == 'CUSTOMER_UNREACHABLE')
        Row(
          children: [
            Expanded(child: Text(s.contactAttempts)),
            IconButton.outlined(
              tooltip: s.fewer,
              onPressed: _attempts == 0
                  ? null
                  : () => setState(() => _attempts--),
              icon: const Icon(Icons.remove),
            ),
            ConstrainedBox(
              constraints: const BoxConstraints(minWidth: 44),
              child: Text(
                '$_attempts',
                key: const Key('attempts'),
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.titleLarge,
              ),
            ),
            IconButton.outlined(
              key: const Key('attempts-more'),
              tooltip: s.more,
              onPressed: _attempts >= 20
                  ? null
                  : () => setState(() => _attempts++),
              icon: const Icon(Icons.add),
            ),
          ],
        ),
      TextField(
        key: const Key('problem-note'),
        controller: _note,
        maxLength: 500,
        decoration: InputDecoration(labelText: s.note),
      ),
      const SizedBox(height: 8),
      Text(evidence.photosTitle, style: Theme.of(context).textTheme.titleSmall),
      Text(evidence.photosIntro),
      for (final p in photos) PendingPhotoTile(photo: p, reported: false),
      const SizedBox(height: 8),
      PhotoButtons(delivery: widget.delivery, enabled: !(job?.busy ?? false)),
      const SizedBox(height: 16),
      _error(context, job?.problem),
      FilledButton(
        key: const Key('send-problem'),
        style: bigButton(context),
        onPressed: _cause == null || (job?.busy ?? false)
            ? null
            : () async {
                final navigator = Navigator.of(context);
                final photos = ref.read(evidenceProvider.notifier);
                photos.reportStarted(widget.delivery);
                final done = await ref
                    .read(jobProvider.notifier)
                    .act(
                      DeliveryAction.failed,
                      ActionInput(
                        cause: _cause,
                        contactAttempts: _cause == 'CUSTOMER_UNREACHABLE'
                            ? _attempts
                            : null,
                        note: _note.text,
                      ),
                    );
                if (done) {
                  // The report is in; the photos follow and are retried on their own.
                  unawaited(photos.reportFinished(widget.delivery));
                  if (context.mounted) navigator.pop();
                }
              },
        child: ButtonLabel(
          _cause == null ? s.chooseCause : s.sendReport,
          busy: job?.busy ?? false,
        ),
      ),
    ]);
  }
}

class _GiveBackDialog extends ConsumerStatefulWidget {
  const _GiveBackDialog();

  @override
  ConsumerState<_GiveBackDialog> createState() => _GiveBackDialogState();
}

class _GiveBackDialogState extends ConsumerState<_GiveBackDialog> {
  final _reason = TextEditingController();

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context).job;
    final job = ref.watch(jobProvider).value;
    return AlertDialog(
      title: Text(s.giveBackTitle),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(s.giveBackIntro),
          TextField(
            key: const Key('release-reason'),
            controller: _reason,
            maxLength: 200,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(labelText: s.reason),
          ),
          _error(context, job?.problem),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(s.cancel),
        ),
        FilledButton(
          key: const Key('confirm-release'),
          onPressed: _reason.text.trim().length < 3 || (job?.busy ?? false)
              ? null
              : () async {
                  final navigator = Navigator.of(context);
                  final done = await ref
                      .read(jobProvider.notifier)
                      .act(
                        DeliveryAction.release,
                        ActionInput(reason: _reason.text),
                      );
                  if (done && context.mounted) navigator.pop();
                },
          child: Text(s.giveBack),
        ),
      ],
    );
  }
}
