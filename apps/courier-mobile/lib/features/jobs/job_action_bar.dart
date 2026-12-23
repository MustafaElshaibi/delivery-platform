import 'dart:async';

import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../shared/widgets/ui.dart';
import '../work/duty_controller.dart';
import 'action_sheets.dart';
import 'delivery_steps.dart';
import 'job_controller.dart';
import 'job_repository.dart';

/// What the courier can do next, always in reach of the thumb: accept or decline the offer, or
/// the one next step of the delivery. Nothing while there is no job.
class JobActionBar extends ConsumerWidget {
  const JobActionBar({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (!ref.watch(dutyProvider).hasValue) return const SizedBox.shrink();
    final state = ref.watch(jobProvider).value;
    if (state?.delivery case final delivery?) {
      return _NextStep(delivery: delivery, busy: state!.busy);
    }
    if (state?.offer != null) return _AnswerOffer(state: state!);
    return const SizedBox.shrink();
  }
}

class _AnswerOffer extends ConsumerStatefulWidget {
  const _AnswerOffer({required this.state});

  final JobState state;

  @override
  ConsumerState<_AnswerOffer> createState() => _AnswerOfferState();
}

class _AnswerOfferState extends ConsumerState<_AnswerOffer> {
  late final Timer _tick;

  @override
  void initState() {
    super.initState();
    // Accepting ends with the countdown, not with the next poll.
    _tick = Timer.periodic(const Duration(seconds: 1), (_) => setState(() {}));
  }

  @override
  void dispose() {
    _tick.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context).job;
    final controller = ref.read(jobProvider.notifier);
    final busy = widget.state.busy;
    final accept = FilledButton(
      key: const Key('offer-accept'),
      style: bigButton(context),
      onPressed: busy || widget.state.offerSecondsLeft == 0
          ? null
          : controller.accept,
      child: ButtonLabel(s.accept, busy: busy),
    );
    final decline = OutlinedButton(
      key: const Key('offer-decline'),
      style: bigButton(context),
      onPressed: busy ? null : controller.decline,
      child: Text(s.decline),
    );
    return ActionBar(
      children: [ButtonPair(main: accept, other: decline)],
    );
  }
}

class _NextStep extends ConsumerWidget {
  const _NextStep({required this.delivery, required this.busy});

  final ActiveDelivery delivery;
  final bool busy;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context).job;
    final step = DeliveryStep.of(delivery.status.toJson(), s);
    final label = step.actionLabel;
    final action = step.action;
    if (label == null || action == null) return const SizedBox.shrink();
    final waitingForStore =
        action == DeliveryAction.pickedUp && delivery.orderStatus != 'READY';
    return ActionBar(
      children: [
        if (waitingForStore) ...[
          Notice(
            key: const Key('waiting-ready'),
            message: s.waitingForReady,
            icon: Icons.hourglass_top_rounded,
          ),
          const SizedBox(height: WasselSpace.s2),
        ],
        FilledButton(
          key: const Key('delivery-next'),
          style: bigButton(context),
          onPressed: busy || waitingForStore
              ? null
              : () => action == DeliveryAction.delivered
                    ? showDeliveredSheet(context, delivery)
                    : ref.read(jobProvider.notifier).act(action),
          child: ButtonLabel(label, busy: busy),
        ),
      ],
    );
  }
}
