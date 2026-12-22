import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../evidence/evidence_widgets.dart';
import 'delivery_card.dart';
import 'job_controller.dart';
import 'offer_card.dart';

/// The part of the work screen below the duty card: the active delivery, else the pending offer,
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
    final theme = Theme.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (notice != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Semantics(
              liveRegion: true,
              child: Text(
                notice,
                key: const Key('job-notice'),
                style: theme.textTheme.titleSmall,
                textAlign: TextAlign.center,
              ),
            ),
          ),
        if (problem != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Semantics(
              liveRegion: true,
              child: Text(
                failureMessage(problem, strings),
                key: const Key('job-problem'),
                style: TextStyle(color: theme.colorScheme.error),
                textAlign: TextAlign.center,
              ),
            ),
          ),
        if (state.delivery != null)
          DeliveryCard(state: state)
        else if (state.offer != null)
          OfferCard(state: state)
        else if (online)
          Text(
            s.waitingForOffers,
            key: const Key('waiting-offers'),
            textAlign: TextAlign.center,
          ),
        const IncidentCard(),
      ],
    );
  }
}
