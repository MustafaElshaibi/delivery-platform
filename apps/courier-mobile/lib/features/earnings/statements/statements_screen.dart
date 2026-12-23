import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/errors/failure_message.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/routing/gate.dart';
import '../../../shared/widgets/async_view.dart';
import '../store_delivery_note.dart';
import 'statement_logic.dart';
import 'statement_repository.dart';

/// The courier's earnings statements, newest first, paged with the API cursor. Read only.
class StatementsScreen extends ConsumerStatefulWidget {
  const StatementsScreen({super.key});

  @override
  ConsumerState<StatementsScreen> createState() => _StatementsScreenState();
}

class _StatementsScreenState extends ConsumerState<StatementsScreen> {
  final _items = <PartyStatementDto>[];
  String? _next;
  Object? _error;
  Object? _moreError;
  bool _loading = true;
  bool _moreBusy = false;

  /// Bumped by every (re)load; a page that answers for an older one is dropped.
  int _generation = 0;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final generation = ++_generation;
    setState(() {
      // A refresh keeps the list on screen until the new first page arrives.
      _loading = _items.isEmpty;
      _error = null;
      _moreBusy = false;
      _moreError = null;
    });
    try {
      final page = await ref.read(statementRepositoryProvider).list();
      if (!mounted || generation != _generation) return;
      setState(() {
        _items
          ..clear()
          ..addAll(page.items);
        _next = page.nextCursor;
        _moreError = null;
        _loading = false;
      });
    } catch (e) {
      if (!mounted || generation != _generation) return;
      setState(() {
        _error = e;
        _loading = false;
      });
    }
  }

  Future<void> _more() async {
    final cursor = _next;
    if (cursor == null || _moreBusy) return;
    final generation = _generation;
    setState(() {
      _moreBusy = true;
      _moreError = null;
    });
    try {
      final page = await ref
          .read(statementRepositoryProvider)
          .list(cursor: cursor);
      if (!mounted || generation != _generation) return;
      setState(() {
        _items.addAll(page.items);
        _next = page.nextCursor;
        _moreBusy = false;
      });
    } catch (e) {
      if (!mounted || generation != _generation) return;
      setState(() {
        _moreError = e;
        _moreBusy = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final strings = AppStrings.of(context);
    final s = strings.statements;
    final Widget body;
    if (_loading) {
      body = const Center(child: CircularProgressIndicator());
    } else if (_error != null) {
      body = ErrorPanel(error: _error!, onRetry: _load);
    } else if (_items.isEmpty) {
      body = EmptyPanel(key: const Key('statements-empty'), message: s.none);
    } else {
      body = RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Text(s.intro, style: Theme.of(context).textTheme.bodySmall),
            const SizedBox(height: 8),
            for (final st in _items) StatementCard(statement: st),
            if (_moreError != null)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 8),
                child: Text(
                  failureMessage(_moreError!, strings),
                  key: const Key('statements-more-error'),
                ),
              ),
            if (_next != null)
              Align(
                child: TextButton(
                  key: const Key('statements-more'),
                  onPressed: _moreBusy ? null : _more,
                  child: Text(s.loadMore),
                ),
              ),
          ],
        ),
      );
    }
    return Scaffold(
      appBar: AppBar(title: Text(s.title)),
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Padding(
            padding: EdgeInsets.fromLTRB(16, 8, 16, 0),
            child: StoreDeliveryNote(),
          ),
          Expanded(child: body),
        ],
      ),
    );
  }
}

/// One statement in the list: period, status and the totals.
class StatementCard extends StatelessWidget {
  const StatementCard({super.key, required this.statement});

  final PartyStatementDto statement;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context).statements;
    final theme = Theme.of(context);
    final st = statement;
    String money(String minor) => statementMoney(
      minor,
      exponent: st.exponent,
      currency: st.currency,
      rawLabel: s.rawMinor,
    );
    final pos = positionOf(st.netMinor);
    final label = switch (pos.kind) {
      StatementPosition.platformOwes => s.platformOwes,
      StatementPosition.courierOwes => s.courierOwes,
      StatementPosition.even => s.even,
    };
    return Card(
      key: Key('statement-${st.id}'),
      margin: const EdgeInsets.only(bottom: WasselSpace.s3),
      child: InkWell(
        onTap: () => context.push('${Routes.statements}/${st.id}'),
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                statementPeriod(context, st),
                style: theme.textTheme.titleSmall,
              ),
              const SizedBox(height: WasselSpace.s2),
              StatusPill(
                key: Key('statement-status-${st.id}'),
                label: s.status(statusCode(st.status)),
                tone: statementTone(statusCode(st.status)),
              ),
              const SizedBox(height: 8),
              Text(
                pos.kind == StatementPosition.even
                    ? label
                    : '$label: ${money(pos.absolute)}',
                key: Key('statement-net-${st.id}'),
                style: theme.textTheme.titleMedium,
              ),
              Text(
                '${s.paid}: ${money(st.paidMinor)}',
                key: Key('statement-paid-${st.id}'),
              ),
              // A carried-forward balance reappears as "brought forward" on the newer statement,
              // so the old one shows no amount due (it would count twice).
              if (statusCode(st.status) == 'CARRIED_FORWARD')
                Text(s.carriedNote, key: Key('statement-carried-${st.id}'))
              else
                // A negative net (the courier owes) shows no "still to collect" row: collection
                // is staff-side (D-038), the net line above already says who owes whom.
                Text(
                  '${s.stillPayable}: '
                  '${money(stillPayableMinor(st.payableMinor, st.paidMinor))}',
                  key: Key('statement-still-${st.id}'),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

/// "start → end" of a statement, in the phone's language (a first statement has no start).
String statementPeriod(BuildContext context, PartyStatementDto st) {
  final m = MaterialLocalizations.of(context);
  String day(DateTime t) => m.formatMediumDate(t.toLocal());
  final s = AppStrings.of(context).statements;
  return s.period(
    st.periodStart == null ? null : day(st.periodStart!),
    day(st.periodEnd),
  );
}

/// Green once it is paid, amber while money is on its way or unclear.
Tone statementTone(String status) => switch (status) {
  'PAID' => Tone.good,
  'PARTIALLY_PAID' || 'PAYOUT_PROCESSING' || 'PAYOUT_UNKNOWN' => Tone.waiting,
  'PAYOUT_FAILED' => Tone.bad,
  _ => Tone.neutral,
};

/// The wire value of a status (known or from a newer server).
String statusCode(PartyStatementDtoStatus status) => status.toJson();
