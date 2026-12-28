import 'package:material_ui/material_ui.dart';

import '../networking/api_failure.dart';
import 'security_repository.dart';
import 'security_strings.dart';

String _when(BuildContext context, DateTime at) {
  final loc = MaterialLocalizations.of(context);
  final local = at.toLocal();
  return '${loc.formatShortMonthDay(local)} ${loc.formatTimeOfDay(TimeOfDay.fromDateTime(local))}';
}

Widget problemText(BuildContext context, String? message) {
  if (message == null) return const SizedBox.shrink();
  return Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: Semantics(
      liveRegion: true,
      child: Text(
        message,
        style: TextStyle(color: Theme.of(context).colorScheme.error),
      ),
    ),
  );
}

/// True once the server accepted a fresh proof; false when the person gave up.
Future<bool> confirmIdentityDialog(
  BuildContext context,
  SecurityRepository repository, {
  required bool withPassword,
}) async {
  final proved = await showDialog<bool>(
    context: context,
    builder: (_) =>
        _ProofDialog(repository: repository, withPassword: withPassword),
  );
  return proved ?? false;
}

class _ProofDialog extends StatefulWidget {
  const _ProofDialog({required this.repository, required this.withPassword});

  final SecurityRepository repository;
  final bool withPassword;

  @override
  State<_ProofDialog> createState() => _ProofDialogState();
}

class _ProofDialogState extends State<_ProofDialog> {
  final _proof = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _proof.dispose();
    super.dispose();
  }

  Future<void> _confirm() async {
    if (_busy || _proof.text.trim().isEmpty) return;
    final s = SecurityStrings.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.repository.confirmIdentity(
        _proof.text,
        withPassword: widget.withPassword,
      );
      if (mounted) Navigator.of(context).pop(true);
    } catch (error) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = s.failure(error);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = SecurityStrings.of(context);
    return AlertDialog(
      title: Text(s.confirmTitle),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            problemText(context, _error),
            TextField(
              key: const Key('proof'),
              controller: _proof,
              obscureText: widget.withPassword,
              autofocus: true,
              textDirection: TextDirection.ltr,
              autofillHints: [
                widget.withPassword
                    ? AutofillHints.password
                    : AutofillHints.oneTimeCode,
              ],
              decoration: InputDecoration(
                labelText: widget.withPassword ? s.currentPassword : s.code,
              ),
              onSubmitted: (_) => _confirm(),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: _busy ? null : () => Navigator.of(context).pop(false),
          child: Text(s.cancel),
        ),
        FilledButton(
          key: const Key('confirm-proof'),
          onPressed: _busy ? null : _confirm,
          child: Text(s.confirm),
        ),
      ],
    );
  }
}

/// Change password and signed-in devices (ASVS 6.2.2, 7.5.2).
class SecurityScreen extends StatefulWidget {
  const SecurityScreen({super.key, required this.repository});

  final SecurityRepository repository;

  @override
  State<SecurityScreen> createState() => _SecurityScreenState();
}

class _SecurityScreenState extends State<SecurityScreen> {
  late Future<List<DeviceSession>> _sessions = widget.repository.sessions();

  void _reload() {
    setState(() {
      _sessions = widget.repository.sessions();
    });
  }

  @override
  Widget build(BuildContext context) {
    final s = SecurityStrings.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(s.title)),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(16),
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 480),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  _PasswordForm(
                    repository: widget.repository,
                    onChanged: _reload,
                  ),
                  const Divider(height: 48),
                  _Devices(
                    repository: widget.repository,
                    sessions: _sessions,
                    onChanged: _reload,
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _PasswordForm extends StatefulWidget {
  const _PasswordForm({required this.repository, required this.onChanged});

  final SecurityRepository repository;
  final VoidCallback onChanged;

  @override
  State<_PasswordForm> createState() => _PasswordFormState();
}

class _PasswordFormState extends State<_PasswordForm> {
  final _form = GlobalKey<FormState>();
  final _current = TextEditingController();
  final _next = TextEditingController();
  final _repeat = TextEditingController();
  bool _busy = false;
  bool _done = false;
  String? _currentError;
  String? _newError;
  String? _error;

  @override
  void dispose() {
    _current.dispose();
    _next.dispose();
    _repeat.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    setState(() {
      _done = false;
      _currentError = _newError = _error = null;
    });
    if (!_form.currentState!.validate()) return;
    final s = SecurityStrings.of(context);
    setState(() => _busy = true);
    try {
      await widget.repository.changePassword(
        currentPassword: _current.text,
        newPassword: _next.text,
      );
      if (!mounted) return;
      _current.clear();
      _next.clear();
      _repeat.clear();
      setState(() => _done = true);
      widget.onChanged();
    } catch (error) {
      if (!mounted) return;
      final failure = toApiFailure(error);
      final code = failure is ServerRejection ? failure.code : null;
      setState(() {
        if (code == 'INVALID_CREDENTIALS') {
          _currentError = s.currentWrong;
        } else if (code == 'WEAK_PASSWORD') {
          _newError = s.weakPassword;
        } else {
          _error = s.failure(error);
        }
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _field({
    required String name,
    required TextEditingController controller,
    required String label,
    required String autofill,
    required String? Function(String) validate,
    String? error,
  }) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: TextFormField(
      key: Key(name),
      controller: controller,
      obscureText: true,
      enableSuggestions: false,
      autocorrect: false,
      textDirection: TextDirection.ltr,
      autofillHints: [autofill],
      decoration: InputDecoration(
        labelText: label,
        errorText: error,
        errorMaxLines: 4,
      ),
      validator: (v) => validate(v ?? ''),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final s = SecurityStrings.of(context);
    return Form(
      key: _form,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(s.password, style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 4),
          Text(s.passwordIntro),
          const SizedBox(height: 16),
          _field(
            name: 'current-password',
            controller: _current,
            label: s.currentPassword,
            autofill: AutofillHints.password,
            error: _currentError,
            validate: (v) => v.isEmpty ? s.required : null,
          ),
          _field(
            name: 'new-password',
            controller: _next,
            label: s.newPassword,
            autofill: AutofillHints.newPassword,
            error: _newError,
            validate: (v) =>
                v.length < 10 || v.length > 128 ? s.passwordRule : null,
          ),
          _field(
            name: 'repeat-password',
            controller: _repeat,
            label: s.repeatPassword,
            autofill: AutofillHints.newPassword,
            validate: (v) => v != _next.text ? s.mismatch : null,
          ),
          problemText(context, _error),
          if (_done)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Semantics(
                liveRegion: true,
                child: Text(s.passwordChanged),
              ),
            ),
          FilledButton(
            key: const Key('change-password'),
            onPressed: _busy ? null : _submit,
            child: _busy
                ? const SizedBox.square(
                    dimension: 20,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                : Text(s.password),
          ),
        ],
      ),
    );
  }
}

class _Devices extends StatefulWidget {
  const _Devices({
    required this.repository,
    required this.sessions,
    required this.onChanged,
  });

  final SecurityRepository repository;
  final Future<List<DeviceSession>> sessions;
  final VoidCallback onChanged;

  @override
  State<_Devices> createState() => _DevicesState();
}

class _DevicesState extends State<_Devices> {
  bool _busy = false;
  String? _error;

  Future<void> _end(Future<void> Function() action) async {
    final s = SecurityStrings.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      try {
        await action();
      } on ServerRejection catch (refusal) {
        // Ending a session asks for a recent proof (ASVS 7.5.2); then do what was asked.
        if (refusal.code != 'RECENT_AUTH_REQUIRED' || !mounted) rethrow;
        final proved = await confirmIdentityDialog(
          context,
          widget.repository,
          withPassword: refusal.details.any((d) => d.issue == 'password'),
        );
        if (proved) await action();
      }
    } catch (error) {
      if (mounted) setState(() => _error = s.failure(error));
    } finally {
      if (mounted) {
        setState(() => _busy = false);
        widget.onChanged();
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = SecurityStrings.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(s.devices, style: Theme.of(context).textTheme.titleMedium),
        const SizedBox(height: 4),
        Text(s.devicesIntro),
        const SizedBox(height: 8),
        problemText(context, _error),
        FutureBuilder<List<DeviceSession>>(
          future: widget.sessions,
          builder: (context, snapshot) {
            if (snapshot.connectionState != ConnectionState.done) {
              return const Center(child: CircularProgressIndicator());
            }
            final error = snapshot.error;
            if (error != null) {
              return Column(
                children: [
                  problemText(context, s.failure(error)),
                  TextButton(onPressed: widget.onChanged, child: Text(s.retry)),
                ],
              );
            }
            final sessions = snapshot.requireData;
            return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                for (final session in sessions)
                  ListTile(
                    key: Key('session-${session.id}'),
                    contentPadding: EdgeInsets.zero,
                    title: Text(
                      [s.app(session.app), ?session.platform].join(' · '),
                    ),
                    subtitle: Text(
                      '${s.lastUsed}: ${_when(context, session.lastUsed)}',
                    ),
                    trailing: session.current
                        ? Text(s.thisDevice)
                        : TextButton(
                            onPressed: _busy
                                ? null
                                : () => _end(
                                    () => widget.repository.end(session.id),
                                  ),
                            child: Text(s.endSession),
                          ),
                  ),
                if (sessions.any((d) => !d.current))
                  OutlinedButton(
                    key: const Key('end-other-sessions'),
                    onPressed: _busy
                        ? null
                        : () => _end(widget.repository.endOthers),
                    child: Text(s.endOthers),
                  ),
              ],
            );
          },
        ),
      ],
    );
  }
}
