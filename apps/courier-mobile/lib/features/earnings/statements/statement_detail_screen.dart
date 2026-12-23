import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/errors/failure_message.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../shared/widgets/async_view.dart';
import '../../../shared/widgets/ui.dart';
import 'statement_logic.dart';
import 'statement_repository.dart';
import 'statements_screen.dart';

/// One statement: position, payments sent (masked destination only) and its lines, paged with
/// the API's `nextAfterLine`. Read only.
class StatementDetailScreen extends ConsumerStatefulWidget {
  const StatementDetailScreen({super.key, required this.statementId});

  final String statementId;

  @override
  ConsumerState<StatementDetailScreen> createState() => _DetailState();
}

class _DetailState extends ConsumerState<StatementDetailScreen> {
  PartyStatementWithPayoutsDto? _first;
  final _lines = <StatementLineDto>[];
  num? _next;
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
      final d = await ref
          .read(statementRepositoryProvider)
          .detail(widget.statementId);
      if (!mounted) return;
      setState(() {
        _first = d;
        _lines
          ..clear()
          ..addAll(d.lines);
        _next = d.nextAfterLine;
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
    final after = _next;
    if (after == null || _moreBusy) return;
    setState(() {
      _moreBusy = true;
      _moreError = null;
    });
    try {
      final d = await ref
          .read(statementRepositoryProvider)
          .detail(widget.statementId, afterLine: after);
      if (!mounted) return;
      setState(() {
        _lines.addAll(d.lines);
        _next = d.nextAfterLine;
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
    final first = _first;
    final Widget body;
    if (_loading) {
      body = const Center(child: CircularProgressIndicator());
    } else if (_error != null || first == null) {
      body = ErrorPanel(error: _error ?? StateError('no data'), onRetry: _load);
    } else {
      body = ListView(
        padding: const EdgeInsets.all(16),
        children: [
          _Summary(statement: first.statement),
          const SizedBox(height: 16),
          Text(s.payouts, style: Theme.of(context).textTheme.titleMedium),
          if (first.payouts.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Text(s.noPayouts, key: const Key('statement-no-payouts')),
            ),
          for (final p in first.payouts)
            _PayoutTile(payout: p, statement: first.statement),
          const SizedBox(height: 16),
          Text(s.lines, style: Theme.of(context).textTheme.titleMedium),
          if (_lines.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Text(s.noLines, key: const Key('statement-no-lines')),
            ),
          for (final l in _lines)
            _LineTile(line: l, statement: first.statement),
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Text(
              s.showing(_lines.length, first.statement.lineCount.toInt()),
              key: const Key('lines-count'),
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
          if (_moreError != null)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Text(
                failureMessage(_moreError!, strings),
                key: const Key('lines-more-error'),
              ),
            ),
          if (_next != null)
            Align(
              child: TextButton(
                key: const Key('lines-more'),
                onPressed: _moreBusy ? null : _more,
                child: Text(s.moreLines),
              ),
            ),
        ],
      );
    }
    return Scaffold(
      appBar: AppBar(title: Text(s.title)),
      body: body,
    );
  }
}

String _money(PartyStatementDto st, String minor, StatementStrings s) =>
    statementMoney(
      minor,
      exponent: st.exponent,
      currency: st.currency,
      rawLabel: s.rawMinor,
    );

class _Summary extends StatelessWidget {
  const _Summary({required this.statement});

  final PartyStatementDto statement;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context).statements;
    final theme = Theme.of(context);
    final st = statement;
    String money(String minor) => _money(st, minor, s);
    final pos = positionOf(st.netMinor);
    final label = switch (pos.kind) {
      StatementPosition.platformOwes => s.platformOwes,
      StatementPosition.courierOwes => s.courierOwes,
      StatementPosition.even => s.even,
    };
    Widget row(String name, String value, String key) => Padding(
      padding: const EdgeInsets.only(top: WasselSpace.s2),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(child: Text(name)),
          const SizedBox(width: WasselSpace.s3),
          Expanded(
            child: Text(value, key: Key(key), textAlign: TextAlign.end),
          ),
        ],
      ),
    );
    return Card(
      margin: EdgeInsets.zero,
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              statementPeriod(context, st),
              key: const Key('statement-period'),
              style: theme.textTheme.titleSmall,
            ),
            const SizedBox(height: WasselSpace.s2),
            StatusPill(
              key: const Key('statement-status'),
              label: s.status(statusCode(st.status)),
              tone: statementTone(statusCode(st.status)),
            ),
            const SizedBox(height: WasselSpace.s3),
            Text(
              pos.kind == StatementPosition.even
                  ? label
                  : '$label: ${money(pos.absolute)}',
              key: const Key('statement-position'),
              style: theme.textTheme.titleLarge,
            ),
            row(
              s.broughtForward,
              money(st.broughtForwardMinor),
              'statement-brought-forward',
            ),
            row(s.periodNet, money(st.periodNetMinor), 'statement-period-net'),
            row(s.paid, money(st.paidMinor), 'statement-paid'),
            // Carried forward: the balance reappears as "brought forward" on the newer statement,
            // so no amount due here. A negative net (the courier owes) shows no "still to
            // collect" row either: collection is staff-side (D-038).
            if (statusCode(st.status) == 'CARRIED_FORWARD')
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(s.carriedNote, key: const Key('statement-carried')),
              )
            else
              row(
                s.stillPayable,
                money(stillPayableMinor(st.payableMinor, st.paidMinor)),
                'statement-still',
              ),
          ],
        ),
      ),
    );
  }
}

class _PayoutTile extends StatelessWidget {
  const _PayoutTile({required this.payout, required this.statement});

  final PartyPayoutDto payout;
  final PartyStatementDto statement;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context).statements;
    final m = MaterialLocalizations.of(context);
    final sent = payout.sentAt?.toLocal();
    final method = payout.method.toJson();
    return AmountTile(
      key: Key('payout-${payout.id}'),
      title: s.payout(payoutWordingOf(payout.status)),
      titleKey: Key('payout-status-${payout.id}'),
      subtitle: [
        s.method(method),
        // Masked destination only, in a left-to-right isolate.
        '${s.destination}: \u2066${payout.maskedDestination}\u2069',
        if (sent != null)
          '${s.sentAt}: ${m.formatShortDate(sent)} '
              '${m.formatTimeOfDay(TimeOfDay.fromDateTime(sent))}',
      ].join(' · '),
      amount: _money(statement, payout.amountMinor, s),
    );
  }
}

class _LineTile extends StatelessWidget {
  const _LineTile({required this.line, required this.statement});

  final StatementLineDto line;
  final PartyStatementDto statement;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context).statements;
    final m = MaterialLocalizations.of(context);
    final at = line.occurredAt?.toLocal();
    final broughtForward = line.lineType.toJson() == 'BROUGHT_FORWARD';
    final order = line.orderId;
    return AmountTile(
      key: Key('line-${line.lineNo}'),
      title: broughtForward
          ? s.broughtForward
          : s.lineKind(line.kind, line.effectMinor),
      subtitle: [
        if (at != null)
          '${m.formatShortDate(at)} '
              '${m.formatTimeOfDay(TimeOfDay.fromDateTime(at))}',
        if (order != null)
          '${s.order}: \u2066${order.substring(0, order.length < 8 ? order.length : 8)}\u2069',
      ].join(' · '),
      amount: _money(statement, line.effectMinor, s),
    );
  }
}
