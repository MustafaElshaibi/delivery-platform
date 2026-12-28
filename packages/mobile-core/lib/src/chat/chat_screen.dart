import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../design/wassel_motion.dart';
import '../design/wassel_theme.dart';
import '../design/wassel_tokens.dart';
import '../design/wassel_widgets.dart';
import '../networking/request_id.dart';
import 'chat_repository.dart';
import 'chat_strings.dart';

/// The messages of one delivery, oldest first, and a box to write in while the delivery runs.
///
/// [refresh] reads them again (a live event); without the live connection the screen asks every
/// [pollEvery] while it is in front. What was typed is never lost to a refresh, and one message
/// keeps its request id until it is sent, so a retry cannot send it twice.
class ChatScreen extends StatefulWidget {
  const ChatScreen({
    super.key,
    required this.repository,
    required this.side,
    this.title,
    this.refresh,
    this.onCall,
    this.pollEvery = const Duration(seconds: 15),
  });

  final ChatRepository repository;
  final ChatSide side;

  /// The other person's name, where the app knows it.
  final String? title;
  final Listenable? refresh;
  final VoidCallback? onCall;
  final Duration pollEvery;

  @override
  State<ChatScreen> createState() => _ChatScreenState();
}

class _ChatScreenState extends State<ChatScreen> {
  final _text = TextEditingController();
  ChatThread? _thread;
  Object? _loadError;
  Object? _sendError;
  bool _busy = false;
  int _generation = 0;
  Timer? _poll;
  late final AppLifecycleListener _lifecycle;

  /// The last message of the other side reported as seen.
  String? _reported;

  String? _key;
  String? _keyContent;

  /// In front of the person: only then is a message seen, and only then is polling worth it.
  bool get _inFront {
    final state = WidgetsBinding.instance.lifecycleState;
    return mounted &&
        (state == null || state == AppLifecycleState.resumed) &&
        (ModalRoute.of(context)?.isCurrent ?? true);
  }

  @override
  void initState() {
    super.initState();
    widget.refresh?.addListener(_load);
    _lifecycle = AppLifecycleListener(onResume: _load);
    _poll = Timer.periodic(widget.pollEvery, (_) {
      if (_inFront) _load();
    });
    _load();
  }

  @override
  void dispose() {
    widget.refresh?.removeListener(_load);
    _lifecycle.dispose();
    _poll?.cancel();
    _text.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final generation = ++_generation;
    try {
      final thread = await widget.repository.load();
      if (!mounted || generation != _generation) return;
      setState(() {
        _thread = thread;
        _loadError = null;
      });
      await _reportSeen();
    } catch (error) {
      if (!mounted || generation != _generation) return;
      setState(() => _loadError = error);
    }
  }

  Future<void> _reportSeen() async {
    final thread = _thread;
    if (thread == null || !thread.open || !_inFront) return;
    final waiting = thread.messages.where((m) => !m.mine && !m.seen);
    if (waiting.isEmpty || waiting.last.id == _reported) return;
    final last = _reported = waiting.last.id;
    try {
      await widget.repository.seen(last);
    } catch (_) {
      // Only a mark: the next load tries again.
      if (_reported == last) _reported = null;
    }
  }

  Future<void> _send() async {
    final body = _text.text.trim();
    if (body.isEmpty || _busy) return;
    if (body != _keyContent) {
      _keyContent = body;
      _key = newRequestId();
    }
    setState(() {
      _busy = true;
      _sendError = null;
    });
    try {
      final thread = await widget.repository.send(
        idempotencyKey: _key!,
        body: body,
      );
      if (!mounted) return;
      // Any read still under way is older than this answer.
      _generation++;
      _text.clear();
      _key = null;
      _keyContent = null;
      setState(() {
        _thread = thread;
        _loadError = null;
        _busy = false;
      });
      unawaited(HapticFeedback.lightImpact());
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _sendError = error;
        _busy = false;
      });
      // A refusal can mean the delivery ended meanwhile; the answer then closes the box.
      await _load();
    }
  }

  void _use(String text) => setState(() {
    _text.value = TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(offset: text.length),
    );
  });

  @override
  Widget build(BuildContext context) {
    final s = ChatStrings.of(context);
    final thread = _thread;
    final loadError = _loadError;
    final onCall = widget.onCall;
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.title ?? s.other(widget.side)),
        actions: [
          if (onCall != null && (thread?.open ?? false))
            IconButton(
              key: const Key('chat-call'),
              tooltip: s.call,
              onPressed: onCall,
              icon: const Icon(Icons.call_outlined),
            ),
        ],
      ),
      body: SafeArea(
        child: thread == null
            ? Center(
                child: loadError == null
                    ? const CircularProgressIndicator()
                    : Padding(
                        padding: const EdgeInsets.all(WasselSpace.s4),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              s.failure(loadError),
                              textAlign: TextAlign.center,
                            ),
                            const SizedBox(height: WasselSpace.s3),
                            FilledButton(
                              key: const Key('chat-retry'),
                              onPressed: _load,
                              child: Text(s.retry),
                            ),
                          ],
                        ),
                      ),
              )
            : Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Expanded(child: _messages(context, s, thread)),
                  if (thread.open)
                    if (_sendError ?? loadError case final Object error)
                      Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: WasselSpace.s4,
                        ),
                        child: Semantics(
                          liveRegion: true,
                          child: Text(
                            s.failure(error),
                            key: const Key('chat-problem'),
                            style: TextStyle(
                              color: Theme.of(context).colorScheme.error,
                            ),
                          ),
                        ),
                      ),
                  if (thread.open)
                    _composer(context, s, thread)
                  else
                    Padding(
                      padding: const EdgeInsets.all(WasselSpace.s4),
                      child: Notice(
                        key: const Key('chat-closed'),
                        message: s.closed,
                        tone: Tone.neutral,
                      ),
                    ),
                ],
              ),
      ),
    );
  }

  /// The newest at the bottom, in view, also when the keyboard opens.
  Widget _messages(BuildContext context, ChatStrings s, ChatThread thread) {
    final messages = thread.messages;
    final theme = Theme.of(context);
    final small = theme.textTheme.bodySmall?.copyWith(
      color: theme.colorScheme.onSurfaceVariant,
    );
    return ListView(
      reverse: true,
      padding: const EdgeInsets.all(WasselSpace.s4),
      children: [
        for (final (i, m) in messages.indexed.toList().reversed)
          Padding(
            key: Key('chat-message-${m.id}'),
            padding: const EdgeInsets.only(bottom: WasselSpace.s2),
            child: () {
              final last = i == messages.length - 1;
              final bubble = _Bubble(
                message: m,
                author: m.mine ? s.you : widget.title ?? s.other(widget.side),
                // Only under the last one: what is true of it is true of those before.
                state: m.mine && last ? (m.seen ? s.seen : s.sent) : null,
              );
              return last ? Appear(child: bubble) : bubble;
            }(),
          ),
        if (thread.open) ...[
          if (messages.isEmpty)
            Padding(
              padding: const EdgeInsets.all(WasselSpace.s6),
              child: Text(
                s.empty(widget.side),
                key: const Key('chat-empty'),
                textAlign: TextAlign.center,
                style: theme.textTheme.bodyLarge,
              ),
            ),
          Padding(
            padding: const EdgeInsets.only(bottom: WasselSpace.s3),
            child: Text(
              s.supportCanRead,
              key: const Key('chat-support-reads'),
              textAlign: TextAlign.center,
              style: small,
            ),
          ),
        ],
      ],
    );
  }

  Widget _composer(BuildContext context, ChatStrings s, ChatThread thread) =>
      Padding(
        padding: const EdgeInsets.all(WasselSpace.s3),
        child: ValueListenableBuilder(
          valueListenable: _text,
          builder: (context, value, _) => Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (value.text.isEmpty) ...[
                SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: Row(
                    children: [
                      for (final (i, text) in s.ready(widget.side).indexed)
                        Padding(
                          padding: const EdgeInsetsDirectional.only(
                            end: WasselSpace.s2,
                          ),
                          child: ActionChip(
                            key: Key('chat-ready-$i'),
                            label: Text(text),
                            onPressed: () => _use(text),
                          ),
                        ),
                    ],
                  ),
                ),
                const SizedBox(height: WasselSpace.s2),
              ],
              Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Expanded(
                    child: TextField(
                      key: const Key('chat-text'),
                      controller: _text,
                      minLines: 1,
                      maxLines: 4,
                      maxLength: chatMessageMax,
                      // The count matters only near the end.
                      buildCounter:
                          (
                            _, {
                            required currentLength,
                            required isFocused,
                            maxLength,
                          }) => currentLength > chatMessageMax - 100
                          ? Text('$currentLength/$chatMessageMax')
                          : null,
                      textCapitalization: TextCapitalization.sentences,
                      decoration: InputDecoration(labelText: s.write),
                    ),
                  ),
                  const SizedBox(width: WasselSpace.s2),
                  IconButton.filled(
                    key: const Key('chat-send'),
                    tooltip: s.send,
                    constraints: const BoxConstraints.tightFor(
                      width: 52,
                      height: 52,
                    ),
                    onPressed: _busy || value.text.trim().isEmpty
                        ? null
                        : _send,
                    icon: _busy
                        ? const SizedBox.square(
                            dimension: 20,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Icon(Icons.send_rounded),
                  ),
                ],
              ),
            ],
          ),
        ),
      );
}

/// One message. The author is read out, so it does not depend on the side or colour.
class _Bubble extends StatelessWidget {
  const _Bubble({required this.message, required this.author, this.state});

  final ChatMessage message;
  final String author;
  final String? state;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final palette = context.palette;
    final mine = message.mine;
    final time = MaterialLocalizations.of(context)
        .formatTimeOfDay(TimeOfDay.fromDateTime(message.createdAt.toLocal()));
    const round = Radius.circular(20);
    const corner = Radius.circular(6);
    return Semantics(
      label: author,
      child: MergeSemantics(
        child: Column(
          crossAxisAlignment: mine
              ? CrossAxisAlignment.end
              : CrossAxisAlignment.start,
          children: [
            ConstrainedBox(
              constraints: BoxConstraints(
                maxWidth: MediaQuery.sizeOf(context).width * 0.78,
              ),
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: mine ? palette.tileButter : theme.colorScheme.surface,
                  borderRadius: BorderRadiusDirectional.only(
                    topStart: round,
                    topEnd: round,
                    bottomStart: mine ? round : corner,
                    bottomEnd: mine ? corner : round,
                  ),
                ),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: WasselSpace.s4,
                    vertical: WasselSpace.s3,
                  ),
                  child: Text(
                    message.body,
                    textDirection: _directionOf(message.body),
                    style: theme.textTheme.bodyLarge?.copyWith(
                      color: mine ? palette.onTile : null,
                    ),
                  ),
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.symmetric(
                horizontal: WasselSpace.s2,
                vertical: 2,
              ),
              child: Text(
                state == null ? time : '$time · $state',
                style: theme.textTheme.bodySmall?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// The direction of the first letter, as people write in either language in both apps.
TextDirection? _directionOf(String text) {
  final first = RegExp(r'[A-Za-z\u0600-\u06FF]').firstMatch(text)?.group(0);
  if (first == null) return null;
  return first.codeUnitAt(0) < 0x600 ? TextDirection.ltr : TextDirection.rtl;
}
