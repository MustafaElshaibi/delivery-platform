import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import 'claim_repository.dart';
import 'claim_strings.dart';

/// Item reports about my deliveries, with one answer each.
class ClaimsScreen extends ConsumerWidget {
  const ClaimsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final c = ClaimStrings.of(s.locale.languageCode);
    final claims = ref.watch(claimsProvider);
    return Scaffold(
      appBar: AppBar(title: Text(c.title)),
      body: RefreshIndicator(
        onRefresh: () => ref.refresh(claimsProvider.future),
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.all(16),
          children: [
            Text(c.intro),
            const SizedBox(height: WasselSpace.s3),
            ...claims.when(
              loading: () => [const Center(child: CircularProgressIndicator())],
              error: (error, _) => [
                Text(failureMessage(error, s)),
                TextButton(
                  onPressed: () => ref.invalidate(claimsProvider),
                  child: Text(s.retry),
                ),
              ],
              data: (rows) => [
                if (rows.isEmpty) Text(c.none, key: const Key('claims-empty')),
                for (final claim in rows)
                  _ClaimCard(key: ValueKey(claim.id), claim: claim),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _ClaimCard extends ConsumerStatefulWidget {
  const _ClaimCard({super.key, required this.claim});

  final CourierClaimDto claim;

  @override
  ConsumerState<_ClaimCard> createState() => _ClaimCardState();
}

class _ClaimCardState extends ConsumerState<_ClaimCard> {
  final _note = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  Future<void> _answer(ClaimAnswerInputDtoResponse response) async {
    if (_busy) return;
    final s = AppStrings.of(context);
    final c = ClaimStrings.of(s.locale.languageCode);
    final providers = ProviderScope.containerOf(context, listen: false);
    final note = _note.text.trim();
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(claimRepositoryProvider)
          .answer(widget.claim.id, response, note.isEmpty ? null : note);
      providers.invalidate(claimsProvider);
    } catch (error) {
      final failure = toApiFailure(error);
      final conflict = failure is ServerRejection && failure.statusCode == 409;
      if (conflict) providers.invalidate(claimsProvider);
      if (mounted) {
        setState(
          () =>
              _error = conflict ? c.alreadyAnswered : failureMessage(error, s),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final c = ClaimStrings.of(s.locale.languageCode);
    final theme = Theme.of(context);
    final claim = widget.claim;
    final arabic = s.locale.languageCode != 'en';
    final open =
        claim.status != CourierClaimDtoStatus.decided &&
        claim.status != CourierClaimDtoStatus.replaced;
    final answer = claim.answer;
    final due = claim.answersDueAt.toLocal();
    final material = MaterialLocalizations.of(context);
    String said(String code) => switch (code) {
      'AGREE' => c.agree,
      'DISAGREE' => c.disagree,
      _ => c.unsure,
    };
    Widget button(
      String key,
      String label,
      ClaimAnswerInputDtoResponse value,
    ) => OutlinedButton(
      key: Key('$key-${claim.id}'),
      onPressed: _busy ? null : () => _answer(value),
      child: Text(label),
    );
    return Card(
      key: Key('claim-${claim.id}'),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              '${claim.kind.toJson() == 'WRONG' ? c.wrong : c.missing} · '
              '${c.order(orderRef(claim.orderNumber))}',
              style: theme.textTheme.titleSmall,
            ),
            Text((arabic ? claim.storeNameAr : null) ?? claim.storeName),
            for (final item in claim.items)
              Text(
                '${item.quantity.toInt()} × '
                '${(arabic ? item.nameAr : null) ?? item.name}',
              ),
            if (answer != null)
              Text(c.answered(said(answer.response.toJson())))
            else if (open) ...[
              Text(
                c.answerBy(
                  '${material.formatShortDate(due)} '
                  '${material.formatTimeOfDay(TimeOfDay.fromDateTime(due))}',
                ),
              ),
              TextField(
                key: Key('claim-note-${claim.id}'),
                controller: _note,
                maxLength: 500,
                decoration: InputDecoration(labelText: c.note),
              ),
              Wrap(
                spacing: WasselSpace.s2,
                children: [
                  button(
                    'claim-agree',
                    c.agree,
                    ClaimAnswerInputDtoResponse.agree,
                  ),
                  button(
                    'claim-disagree',
                    c.disagree,
                    ClaimAnswerInputDtoResponse.disagree,
                  ),
                  button(
                    'claim-unsure',
                    c.unsure,
                    ClaimAnswerInputDtoResponse.unsure,
                  ),
                ],
              ),
            ],
            if (!open) Text(c.closed),
            if (_error != null)
              Semantics(
                liveRegion: true,
                child: Text(
                  _error!,
                  style: TextStyle(color: theme.colorScheme.error),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
