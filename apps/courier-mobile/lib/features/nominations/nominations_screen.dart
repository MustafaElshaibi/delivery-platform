import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../shared/widgets/async_view.dart';
import 'nomination_repository.dart';

/// The nominations waiting for this courier. They already have a courier profile, so they can
/// only decline; the screen says why.
class NominationsScreen extends ConsumerStatefulWidget {
  const NominationsScreen({super.key});

  @override
  ConsumerState<NominationsScreen> createState() => _NominationsScreenState();
}

class _NominationsScreenState extends ConsumerState<NominationsScreen> {
  bool _busy = false;
  String? _notice;
  Object? _problem;

  Future<void> _decline(Nomination nomination) async {
    final s = AppStrings.of(context).nominations;
    final repository = ref.read(nominationRepositoryProvider);
    final providers = ProviderScope.containerOf(context, listen: false);
    setState(() {
      _busy = true;
      _notice = null;
      _problem = null;
    });
    String? notice;
    Object? problem;
    try {
      await repository.decline(nomination.id);
      notice = s.declined;
    } catch (error) {
      problem = error;
    }
    // Either way the list may have changed (answered, withdrawn or expired meanwhile).
    providers.invalidate(nominationsProvider);
    if (!mounted) return;
    setState(() {
      _busy = false;
      _notice = notice;
      _problem = problem;
    });
  }

  Future<void> _confirmDecline(Nomination nomination) async {
    final s = AppStrings.of(context).nominations;
    final sure = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: Text(s.declineTitle),
        content: Text(s.declineBody),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialog).pop(false),
            child: Text(s.keep),
          ),
          FilledButton(
            key: const Key('confirm-decline'),
            onPressed: () => Navigator.of(dialog).pop(true),
            child: Text(s.decline),
          ),
        ],
      ),
    );
    if (sure == true && mounted) await _decline(nomination);
  }

  @override
  Widget build(BuildContext context) {
    final strings = AppStrings.of(context);
    final s = strings.nominations;
    final value = ref.watch(nominationsProvider);
    final notice = _notice;
    final problem = _problem;
    return Scaffold(
      appBar: AppBar(title: Text(s.title)),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(nominationsProvider.future),
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Text(s.intro),
            const SizedBox(height: 12),
            if (notice != null)
              Semantics(
                liveRegion: true,
                child: Notice(
                  key: const Key('nomination-notice'),
                  message: notice,
                  icon: Icons.check_circle_outline_rounded,
                  tone: Tone.good,
                ),
              ),
            if (problem != null)
              Semantics(
                liveRegion: true,
                child: Notice(
                  key: const Key('nomination-problem'),
                  message: failureMessage(problem, strings),
                  icon: Icons.error_outline_rounded,
                  tone: Tone.bad,
                ),
              ),
            const SizedBox(height: 8),
            AsyncView(
              value: value,
              onRetry: () => ref.invalidate(nominationsProvider),
              data: (items) => items.isEmpty
                  ? EmptyPanel(
                      key: const Key('nominations-empty'),
                      message: s.none,
                    )
                  : Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        for (final n in items)
                          _NominationCard(
                            nomination: n,
                            busy: _busy,
                            onDecline: () => _confirmDecline(n),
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

class _NominationCard extends StatelessWidget {
  const _NominationCard({
    required this.nomination,
    required this.busy,
    required this.onDecline,
  });

  final Nomination nomination;
  final bool busy;
  final VoidCallback onDecline;

  @override
  Widget build(BuildContext context) {
    final strings = AppStrings.of(context);
    final s = strings.nominations;
    final theme = Theme.of(context);
    final vehicle = switch (nomination.vehicleType) {
      MyCourierNominationDtoVehicleType.motorcycle => strings.vehicleMotorcycle,
      MyCourierNominationDtoVehicleType.car => strings.vehicleCar,
      MyCourierNominationDtoVehicleType.bicycle => strings.vehicleBicycle,
      MyCourierNominationDtoVehicleType.onFoot => strings.vehicleOnFoot,
      _ => nomination.vehicleType.toJson(),
    };
    final date = MaterialLocalizations.of(context)
        .formatMediumDate(nomination.expiresAt.toLocal());
    return Card(
      key: Key('nomination-${nomination.id}'),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(nomination.merchantName, style: theme.textTheme.titleLarge),
            const SizedBox(height: 8),
            Text(
              nomination.allBranches
                  ? s.allBranches
                  : s.branches(
                      nomination.branches.map((b) => b.name).join(' · '),
                    ),
            ),
            Text(s.vehicle(vehicle)),
            Text(s.answerBefore(date)),
            const SizedBox(height: 16),
            OutlinedButton(
              key: Key('decline-${nomination.id}'),
              onPressed: busy ? null : onDecline,
              child: Text(s.decline),
            ),
          ],
        ),
      ),
    );
  }
}
