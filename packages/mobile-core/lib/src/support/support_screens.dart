import '../formatting/order_ref.dart';

import 'package:material_ui/material_ui.dart';

import '../networking/api_failure.dart';
import '../networking/request_id.dart';
import 'support_repository.dart';
import 'support_strings.dart';

/// Text the server accepts: no NUL, and its length counted in code points after trimming.
int _length(String text) => text.trim().runes.length;

String _when(BuildContext context, DateTime at) {
  final loc = MaterialLocalizations.of(context);
  final local = at.toLocal();
  return '${loc.formatShortMonthDay(local)} ${loc.formatTimeOfDay(TimeOfDay.fromDateTime(local))}';
}

class _Failed extends StatelessWidget {
  const _Failed({required this.error, required this.onRetry});

  final Object error;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final s = SupportStrings.of(context);
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Semantics(
              liveRegion: true,
              child: Text(s.failure(error), textAlign: TextAlign.center),
            ),
            const SizedBox(height: 16),
            FilledButton(onPressed: onRetry, child: Text(s.retry)),
          ],
        ),
      ),
    );
  }
}

class _Problem extends StatelessWidget {
  const _Problem(this.message);

  final String? message;

  @override
  Widget build(BuildContext context) {
    final text = message;
    if (text == null) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Semantics(
        liveRegion: true,
        child: Text(
          text,
          style: TextStyle(color: Theme.of(context).colorScheme.error),
        ),
      ),
    );
  }
}

/// The account's tickets, newest first, paged with the API cursor. [refresh] fires when the app
/// hears something changed (a notification, a reconnect): the first page is read again.
class SupportListScreen extends StatefulWidget {
  const SupportListScreen({
    super.key,
    required this.repository,
    required this.onOpenTicket,
    required this.onNewTicket,
    this.refresh,
  });

  final SupportRepository repository;

  /// Both complete when the opened screen is left, and the list is then read again.
  final Future<void> Function(String ticketId) onOpenTicket;
  final Future<void> Function() onNewTicket;
  final Listenable? refresh;

  @override
  State<SupportListScreen> createState() => _SupportListScreenState();
}

class _SupportListScreenState extends State<SupportListScreen> {
  final _items = <TicketSummary>[];
  String? _next;
  Object? _error;
  Object? _moreError;
  bool _loaded = false;
  bool _moreBusy = false;

  /// Bumped by every (re)load; a page that answers for an older one is dropped.
  int _generation = 0;

  @override
  void initState() {
    super.initState();
    widget.refresh?.addListener(_load);
    _load();
  }

  @override
  void dispose() {
    widget.refresh?.removeListener(_load);
    super.dispose();
  }

  Future<void> _load() async {
    final generation = ++_generation;
    setState(() {
      _error = null;
      _moreBusy = false;
    });
    try {
      final page = await widget.repository.list();
      if (!mounted || generation != _generation) return;
      setState(() {
        _items
          ..clear()
          ..addAll(page.items);
        _next = page.nextCursor;
        _moreError = null;
        _loaded = true;
      });
    } catch (error) {
      if (!mounted || generation != _generation) return;
      setState(() => _error = error);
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
      final page = await widget.repository.list(cursor: cursor);
      if (!mounted || generation != _generation) return;
      setState(() {
        _items.addAll(page.items);
        _next = page.nextCursor;
        _moreBusy = false;
      });
    } catch (error) {
      if (!mounted || generation != _generation) return;
      setState(() {
        _moreError = error;
        _moreBusy = false;
      });
    }
  }

  Future<void> _then(Future<void> Function() open) async {
    await open();
    if (mounted) await _load();
  }

  @override
  Widget build(BuildContext context) {
    final s = SupportStrings.of(context);
    final error = _error;
    return Scaffold(
      appBar: AppBar(title: Text(s.title)),
      floatingActionButton: FloatingActionButton.extended(
        key: const Key('new-ticket'),
        heroTag: 'new-ticket',
        onPressed: () => _then(widget.onNewTicket),
        icon: const Icon(Icons.add),
        label: Text(s.newTicket),
      ),
      body: !_loaded
          ? error == null
                ? const Center(child: CircularProgressIndicator())
                : _Failed(error: error, onRetry: _load)
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                padding: const EdgeInsets.only(bottom: 88),
                children: [
                  // A failed refresh keeps what was on screen and says why.
                  if (error != null)
                    Padding(
                      padding: const EdgeInsets.all(16),
                      child: _Problem(s.failure(error)),
                    ),
                  if (_items.isEmpty)
                    Padding(
                      padding: const EdgeInsets.all(32),
                      child: Text(s.empty, textAlign: TextAlign.center),
                    ),
                  for (final ticket in _items)
                    ListTile(
                      key: Key('ticket-${ticket.id}'),
                      title: Text(ticket.subject),
                      subtitle: Text(
                        '${s.number(ticket.number)} · ${s.statusName(ticket.status.toJson())}'
                        ' · ${_when(context, ticket.lastMessageAt)}',
                      ),
                      trailing: const Icon(Icons.chevron_right),
                      onTap: () => _then(() => widget.onOpenTicket(ticket.id)),
                    ),
                  if (_moreError case final Object more)
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 16),
                      child: _Problem(s.failure(more)),
                    ),
                  if (_next != null)
                    Center(
                      child: _moreBusy
                          ? const CircularProgressIndicator()
                          : TextButton(
                              key: const Key('more-tickets'),
                              onPressed: _more,
                              child: Text(s.loadMore),
                            ),
                    ),
                ],
              ),
            ),
    );
  }
}

/// Opens a ticket, about [orderId] when it was started from an order.
class NewTicketScreen extends StatefulWidget {
  const NewTicketScreen({
    super.key,
    required this.repository,
    required this.onOpened,
    this.orderId,
  });

  final SupportRepository repository;
  final void Function(String ticketId) onOpened;
  final String? orderId;

  @override
  State<NewTicketScreen> createState() => _NewTicketScreenState();
}

class _NewTicketScreenState extends State<NewTicketScreen> {
  final _form = GlobalKey<FormState>();
  final _subject = TextEditingController();
  final _body = TextEditingController();
  late String? _category = widget.orderId == null ? null : 'ORDER';
  bool _busy = false;
  Object? _error;

  // One Idempotency-Key per content: a retry after a lost response sends the same pair.
  String? _key;
  (String, String, String)? _keyContent;

  @override
  void dispose() {
    _subject.dispose();
    _body.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    setState(() => _error = null);
    if (!_form.currentState!.validate()) return;
    final content = (_category!, _subject.text.trim(), _body.text.trim());
    if (content != _keyContent) {
      _keyContent = content;
      _key = newRequestId();
    }
    setState(() => _busy = true);
    try {
      final ticket = await widget.repository.open(
        idempotencyKey: _key!,
        category: content.$1,
        subject: content.$2,
        body: content.$3,
        orderId: widget.orderId,
      );
      if (!mounted) return;
      widget.onOpened(ticket.id);
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error;
        _busy = false;
      });
    }
  }

  /// The server's refusal of one field, shown under that field.
  String? _fieldError(String field) {
    final error = _error;
    if (error == null) return null;
    final failure = toApiFailure(error);
    if (failure is! ServerRejection ||
        !failure.details.any((d) => d.field == field)) {
      return null;
    }
    final s = SupportStrings.of(context);
    return switch (field) {
      'subject' => s.subjectRule,
      'body' => s.messageRule,
      _ => s.required,
    };
  }

  @override
  Widget build(BuildContext context) {
    final s = SupportStrings.of(context);
    final error = _error;
    return Scaffold(
      appBar: AppBar(title: Text(s.newTicket)),
      body: SafeArea(
        child: Form(
          key: _form,
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              if (widget.orderId != null)
                ListTile(
                  key: const Key('ticket-order'),
                  contentPadding: EdgeInsets.zero,
                  leading: const Icon(Icons.receipt_long),
                  title: Text(s.aboutOrder),
                ),
              DropdownButtonFormField<String>(
                key: const Key('ticket-category'),
                initialValue: _category,
                decoration: InputDecoration(
                  labelText: s.category,
                  errorText: _fieldError('category'),
                ),
                items: [
                  for (final code in ticketCategories)
                    DropdownMenuItem(
                      value: code,
                      child: Text(s.categoryName(code)),
                    ),
                ],
                onChanged: _busy
                    ? null
                    : (value) => setState(() => _category = value),
                validator: (value) => value == null ? s.chooseCategory : null,
              ),
              const SizedBox(height: 12),
              TextFormField(
                key: const Key('ticket-subject'),
                controller: _subject,
                enabled: !_busy,
                maxLength: subjectMax,
                decoration: InputDecoration(
                  labelText: s.subject,
                  errorText: _fieldError('subject'),
                ),
                validator: (value) {
                  final n = _length(value ?? '');
                  if (n == 0) return s.required;
                  return n < subjectMin || n > subjectMax
                      ? s.subjectRule
                      : null;
                },
              ),
              const SizedBox(height: 12),
              TextFormField(
                key: const Key('ticket-body'),
                controller: _body,
                enabled: !_busy,
                minLines: 4,
                maxLines: 10,
                maxLength: bodyMax,
                decoration: InputDecoration(
                  labelText: s.message,
                  errorText: _fieldError('body'),
                ),
                validator: (value) {
                  final n = _length(value ?? '');
                  if (n == 0) return s.required;
                  return n > bodyMax ? s.messageRule : null;
                },
              ),
              const SizedBox(height: 12),
              _Problem(error == null ? null : s.failure(error)),
              FilledButton(
                key: const Key('send-ticket'),
                onPressed: _busy ? null : _send,
                child: _busy
                    ? const SizedBox.square(
                        dimension: 20,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : Text(s.send),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// One ticket with its public conversation and, while the server accepts one, a reply box.
/// [refresh] reads it again quietly, keeping the reply being typed.
class TicketScreen extends StatefulWidget {
  const TicketScreen({
    super.key,
    required this.repository,
    required this.ticketId,
    this.refresh,
    this.onViewOrder,
  });

  final SupportRepository repository;
  final String ticketId;
  final Listenable? refresh;

  /// Where an app has a screen for the ticket's order.
  final void Function(String orderId)? onViewOrder;

  @override
  State<TicketScreen> createState() => _TicketScreenState();
}

class _TicketScreenState extends State<TicketScreen> {
  final _reply = TextEditingController();
  Ticket? _ticket;
  Object? _loadError;
  Object? _sendError;
  bool _busy = false;
  int _generation = 0;

  String? _key;
  String? _keyContent;

  @override
  void initState() {
    super.initState();
    widget.refresh?.addListener(_load);
    _load();
  }

  @override
  void dispose() {
    widget.refresh?.removeListener(_load);
    _reply.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final generation = ++_generation;
    setState(() => _loadError = null);
    try {
      final ticket = await widget.repository.ticket(widget.ticketId);
      if (!mounted || generation != _generation) return;
      setState(() => _ticket = ticket);
    } catch (error) {
      if (!mounted || generation != _generation) return;
      setState(() => _loadError = error);
    }
  }

  Future<void> _send() async {
    final body = _reply.text.trim();
    if (body.isEmpty) return;
    if (body != _keyContent) {
      _keyContent = body;
      _key = newRequestId();
    }
    setState(() {
      _busy = true;
      _sendError = null;
    });
    try {
      final ticket = await widget.repository.reply(
        ticketId: widget.ticketId,
        idempotencyKey: _key!,
        body: body,
      );
      if (!mounted) return;
      // Any read still under way is older than the reply's answer.
      _generation++;
      _reply.clear();
      _key = null;
      _keyContent = null;
      setState(() {
        _ticket = ticket;
        _busy = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _sendError = error;
        _busy = false;
      });
      // A refusal can mean the ticket changed meanwhile (closed, window passed).
      if (toApiFailure(error) is ServerRejection) await _load();
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = SupportStrings.of(context);
    final ticket = _ticket;
    final loadError = _loadError;
    return Scaffold(
      appBar: AppBar(
        title: Text(ticket == null ? s.title : s.number(ticket.number)),
      ),
      body: ticket == null
          ? loadError == null
                ? const Center(child: CircularProgressIndicator())
                : _Failed(error: loadError, onRetry: _load)
          : RefreshIndicator(onRefresh: _load, child: _thread(context, ticket)),
    );
  }

  Widget _thread(BuildContext context, Ticket ticket) {
    final s = SupportStrings.of(context);
    final theme = Theme.of(context);
    final status = ticket.status.toJson();
    final loadError = _loadError;
    final sendError = _sendError;
    final orderId = ticket.orderId;
    final number = ticket.orderNumber;
    final suffix = number == null ? '' : ' ${orderRef(number)}';
    final view = widget.onViewOrder;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        if (loadError != null) _Problem(s.failure(loadError)),
        Text(ticket.subject, style: theme.textTheme.titleLarge),
        const SizedBox(height: 4),
        Text(
          '${s.statusName(status)} · ${s.categoryName(ticket.category.toJson())}',
          key: const Key('ticket-status'),
        ),
        if (orderId != null)
          Align(
            alignment: AlignmentDirectional.centerStart,
            child: view == null
                ? Text('${s.aboutOrder}$suffix')
                : TextButton.icon(
                    key: const Key('view-order'),
                    onPressed: () => view(orderId),
                    icon: const Icon(Icons.receipt_long),
                    label: Text('${s.viewOrder}$suffix'),
                  ),
          ),
        const Divider(height: 24),
        for (final m in ticket.messages)
          _Bubble(
            key: Key('message-${m.id}'),
            mine: m.author.toJson() == 'YOU',
            author: m.author.toJson() == 'YOU' ? s.you : s.support,
            body: m.body,
            at: _when(context, m.createdAt),
          ),
        const SizedBox(height: 8),
        if (ticket.canReply) ...[
          if (status == 'RESOLVED') Text(s.replyReopens),
          TextField(
            key: const Key('reply-text'),
            controller: _reply,
            enabled: !_busy,
            minLines: 2,
            maxLines: 6,
            maxLength: bodyMax,
            decoration: InputDecoration(labelText: s.reply),
          ),
          _Problem(sendError == null ? null : s.failure(sendError)),
          FilledButton(
            key: const Key('send-reply'),
            onPressed: _busy ? null : _send,
            child: Text(s.sendReply),
          ),
        ] else ...[
          _Problem(sendError == null ? null : s.failure(sendError)),
          Text(
            status == 'CLOSED' ? s.closed : s.reopenExpired,
            key: const Key('no-reply'),
          ),
        ],
      ],
    );
  }
}

/// One message. The author is written out, so it does not depend on the side or colour.
class _Bubble extends StatelessWidget {
  const _Bubble({
    super.key,
    required this.mine,
    required this.author,
    required this.body,
    required this.at,
  });

  final bool mine;
  final String author;
  final String body;
  final String at;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return MergeSemantics(
      child: Align(
        alignment: mine
            ? AlignmentDirectional.centerEnd
            : AlignmentDirectional.centerStart,
        child: Card(
          color: mine ? theme.colorScheme.primaryContainer : null,
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(author, style: theme.textTheme.labelLarge),
                Text(body),
                const SizedBox(height: 4),
                Text(at, style: theme.textTheme.bodySmall),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
