import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../evidence/evidence_widgets.dart';
import 'delivery_card.dart';
import 'job_controller.dart';
import 'offer_card.dart';

/// The part of the work screen below the duty header: the active delivery, else the pending offer,
/// else (while online) a waiting line. Notices and errors of the last action sit above it.
class JobSection extends ConsumerWidget {
  const JobSection({super.key, required this.online});

  final bool online;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final strings = AppStrings.of(context);
    final s = strings.job;
    final job = ref.watch(jobProvider);
    final state = job.value;
    if (state == null) {
      if (job.hasError) {
        return Center(
          child: TextButton(
            onPressed: () => ref.invalidate(jobProvider),
            child: Text(strings.retry),
          ),
        );
      }
      return const Padding(
        padding: EdgeInsets.all(24),
        child: Center(child: CircularProgressIndicator()),
      );
    }
    final notice = switch (state.notice) {
      JobNotice.delivered => s.deliveryDone,
      JobNotice.failureReported => s.failureReported,
      JobNotice.released => s.released,
      JobNotice.deliveryChanged => s.deliveryChanged,
      JobNotice.offerGone => s.offerGone,
      null => null,
    };
    // Sheets show their own errors; the card shows the rest.
    final sheetOpen = ModalRoute.of(context)?.isCurrent == false;
    final problem = sheetOpen ? null : state.problem;
    final done = state.notice == JobNotice.delivered;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (notice != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Semantics(
              liveRegion: true,
              child: Celebration(
                play: done,
                child: Notice(
                  key: const Key('job-notice'),
                  message: notice,
                  icon: done
                      ? Icons.check_circle_outline_rounded
                      : Icons.info_outline_rounded,
                  tone: done ? Tone.good : Tone.waiting,
                ),
              ),
            ),
          ),
        if (problem != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Semantics(
              liveRegion: true,
              child: Notice(
                key: const Key('job-problem'),
                message: failureMessage(problem, strings),
                icon: Icons.error_outline_rounded,
                tone: Tone.bad,
              ),
            ),
          ),
        if (state.delivery != null)
          DeliveryCard(state: state)
        else if (state.offer != null)
          Appear(
            key: ValueKey(state.offer!.offerId),
            from: const Offset(0, 48),
            child: OfferCard(state: state),
          ),
        const IncidentCard(),
        if (online && state.delivery == null && state.offer == null)
          EmptyPanel(
            key: const Key('waiting-offers'),
            message: s.waitingForOffers,
            searching: true,
          ),
      ],
    );
  }
}
