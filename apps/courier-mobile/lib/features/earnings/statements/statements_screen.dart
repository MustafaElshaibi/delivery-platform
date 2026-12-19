import 'package:dp_api_client/dp_api_client.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/errors/failure_message.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/routing/gate.dart';
import '../../../shared/widgets/async_view.dart';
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

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final page = await ref.read(statementRepositoryProvider).list();
      if (!mounted) return;
      setState(() {
        _items
          ..clear()
          ..addAll(page.items);
        _next = page.nextCursor;
        _moreError = null;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e;
        _loading = false;
      });
    }
  }

  Future<void> _more() async {
    final cursor = _next;
    if (cursor == null || _moreBusy) return;
    setState(() {
      _moreBusy = true;
      _moreError = null;
    });
    try {
      final page = await ref
          .read(statementRepositoryProvider)
          .list(cursor: cursor);
      if (!mounted) return;
      setState(() {
        _items.addAll(page.items);
        _next = page.nextCursor;
        _moreBusy = false;
      });
    } catch (e) {
      if (!mounted) return;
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
      body: body,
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
              const SizedBox(height: 4),
              Text(
                s.status(statusCode(st.status)),
                key: Key('statement-status-${st.id}'),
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

/// The wire value of a status (known or from a newer server).
String statusCode(PartyStatementDtoStatus status) => status.toJson();
