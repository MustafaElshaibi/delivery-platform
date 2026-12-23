import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../shared/widgets/async_view.dart';
import 'nomination_repository.dart';
import 'nomination_strings.dart';

/// The nominations waiting for this account: accept (Operations then decides) or decline.
class NominationsScreen extends ConsumerStatefulWidget {
  const NominationsScreen({super.key});

  @override
  ConsumerState<NominationsScreen> createState() => _NominationsScreenState();
}

class _NominationsScreenState extends ConsumerState<NominationsScreen> {
  bool _busy = false;
  String? _notice;
  Object? _problem;

  Future<void> _answer(Nomination nomination, {required bool accept}) async {
    final s = NominationStrings.of(context);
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
      if (accept) {
        await repository.accept(nomination.id);
        notice = s.accepted(nomination.merchantName);
      } else {
        await repository.decline(nomination.id);
        notice = s.declined;
      }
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
    final s = NominationStrings.of(context);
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
    if (sure == true && mounted) await _answer(nomination, accept: false);
  }

  String _message(Object problem) {
    final failure = toApiFailure(problem);
    final own = failure is ServerRejection
        ? NominationStrings.of(context).forCode(failure.code)
        : null;
    return own ?? failureMessage(failure, AppStrings.of(context));
  }

  @override
  Widget build(BuildContext context) {
    final s = NominationStrings.of(context);
    final theme = Theme.of(context);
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
                child: Text(
                  notice,
                  key: const Key('nomination-notice'),
                  style: theme.textTheme.titleMedium,
                ),
              ),
            if (problem != null)
              Semantics(
                liveRegion: true,
                child: Text(
                  _message(problem),
                  key: const Key('nomination-problem'),
                  style: TextStyle(color: theme.colorScheme.error),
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
                            onAccept: () => _answer(n, accept: true),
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
    required this.onAccept,
    required this.onDecline,
  });

  final Nomination nomination;
  final bool busy;
  final VoidCallback onAccept;
  final VoidCallback onDecline;

  @override
  Widget build(BuildContext context) {
    final s = NominationStrings.of(context);
    final theme = Theme.of(context);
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
            Text(s.vehicle(s.vehicleName(nomination.vehicleType.toJson()))),
            Text(s.answerBefore(date)),
            const SizedBox(height: 16),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    key: Key('decline-${nomination.id}'),
                    onPressed: busy ? null : onDecline,
                    child: Text(s.decline),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: FilledButton(
                    key: Key('accept-${nomination.id}'),
                    onPressed: busy ? null : onAccept,
                    child: Text(s.accept),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
