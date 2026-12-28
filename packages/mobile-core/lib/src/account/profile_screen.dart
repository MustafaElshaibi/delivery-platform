import 'package:dp_api_client/dp_api_client.dart';
import 'package:material_ui/material_ui.dart';

import '../design/wassel_theme.dart';
import '../design/wassel_tokens.dart';
import '../design/wassel_widgets.dart';
import '../networking/api_failure.dart';
import 'security_repository.dart';
import 'security_screen.dart';
import 'security_strings.dart';

/// Name, phone number and email of the account (T-MOBILE-014), shared by the customer and
/// courier apps. A new phone or email counts only once the code sent to it was typed in; the
/// server asks for the password first and signs the other devices out.
class ProfileScreen extends StatefulWidget {
  const ProfileScreen({
    super.key,
    required this.repository,
    required this.phoneCountryButton,
    required this.phoneCountry,
    this.canRename = true,
    this.onChanged,
  });

  final SecurityRepository repository;

  /// The app's own choice of dialling code, and the country chosen with it.
  final Widget phoneCountryButton;
  final String Function() phoneCountry;

  /// Couriers are known to the store and the customer by the name they were approved with.
  final bool canRename;

  /// The app shows the name and phone elsewhere too.
  final VoidCallback? onChanged;

  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  late Future<MeDto> _me = widget.repository.me();

  void _reload() => setState(() {
    _me = widget.repository.me();
  });

  Future<void> _open(Widget sheet) async {
    final changed = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => sheet,
    );
    if (!mounted || !(changed ?? false)) return;
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(SnackBar(content: Text(SecurityStrings.of(context).saved)));
    widget.onChanged?.call();
    _reload();
  }

  @override
  Widget build(BuildContext context) {
    final s = SecurityStrings.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(s.profile)),
      body: FutureBuilder<MeDto>(
        future: _me,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          if (snapshot.error case final error?) {
            return Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  problemText(context, s.failure(error)),
                  FilledButton(onPressed: _reload, child: Text(s.retry)),
                ],
              ),
            );
          }
          return _details(context, s, snapshot.requireData);
        },
      ),
    );
  }

  Widget _details(BuildContext context, SecurityStrings s, MeDto me) {
    final email = me.email;
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
      children: [
        _Detail(
          key: const Key('profile-name'),
          icon: Icons.person_rounded,
          label: s.name,
          value: me.displayName,
          onChange: widget.canRename
              ? () => _open(
                  _RenameSheet(
                    repository: widget.repository,
                    name: me.displayName,
                  ),
                )
              : null,
          action: s.change,
        ),
        const SizedBox(height: WasselSpace.s3),
        _Detail(
          key: const Key('profile-phone'),
          icon: Icons.phone_rounded,
          label: s.phone,
          value: me.phone ?? s.none,
          ltr: me.phone != null,
          confirmed: me.phone == null ? null : me.phoneVerified,
          onChange: () => _open(
            _ContactSheet(
              repository: widget.repository,
              phone: true,
              phoneCountryButton: widget.phoneCountryButton,
              phoneCountry: widget.phoneCountry,
            ),
          ),
          action: me.phone == null ? s.add : s.change,
        ),
        const SizedBox(height: WasselSpace.s3),
        _Detail(
          key: const Key('profile-email'),
          icon: Icons.mail_rounded,
          label: s.email,
          value: email ?? s.none,
          ltr: email != null,
          confirmed: email == null ? null : me.emailVerified,
          onConfirm: email == null || me.emailVerified
              ? null
              : () => _open(
                  _ContactSheet(repository: widget.repository, verify: email),
                ),
          onChange: () => _open(_ContactSheet(repository: widget.repository)),
          action: email == null ? s.add : s.change,
        ),
      ],
    );
  }
}

class _Detail extends StatelessWidget {
  const _Detail({
    super.key,
    required this.icon,
    required this.label,
    required this.value,
    required this.action,
    this.onChange,
    this.onConfirm,
    this.confirmed,
    this.ltr = false,
  });

  final IconData icon;
  final String label;
  final String value;
  final String action;
  final VoidCallback? onChange;
  final VoidCallback? onConfirm;

  /// Null where there is nothing to confirm.
  final bool? confirmed;
  final bool ltr;

  @override
  Widget build(BuildContext context) {
    final s = SecurityStrings.of(context);
    final theme = Theme.of(context);
    return Panel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              IconTile(icon: icon, color: context.palette.tilePeach, size: 44),
              const SizedBox(width: WasselSpace.s3),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      label,
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                    Text(
                      value,
                      textDirection: ltr ? TextDirection.ltr : null,
                      style: theme.textTheme.titleMedium,
                    ),
                    if (confirmed case final confirmed?) ...[
                      const SizedBox(height: WasselSpace.s1),
                      StatusPill(
                        label: confirmed ? s.confirmed : s.notConfirmed,
                        tone: confirmed ? Tone.good : Tone.waiting,
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
          if (onChange != null || onConfirm != null)
            Wrap(
              alignment: WrapAlignment.end,
              children: [
                if (onConfirm != null)
                  TextButton(
                    key: const Key('confirm-contact'),
                    onPressed: onConfirm,
                    child: Text(s.confirm),
                  ),
                if (onChange != null)
                  TextButton(onPressed: onChange, child: Text(action)),
              ],
            ),
        ],
      ),
    );
  }
}

/// The frame of the sheets: above the keyboard, scrolls when it is short of room.
class _Sheet extends StatelessWidget {
  const _Sheet({
    required this.title,
    required this.children,
    required this.action,
    required this.onAction,
    required this.busy,
    this.error,
  });

  final String title;
  final List<Widget> children;
  final String action;
  final VoidCallback onAction;
  final bool busy;
  final String? error;

  @override
  Widget build(BuildContext context) => SafeArea(
    child: SingleChildScrollView(
      padding: EdgeInsets.fromLTRB(
        24,
        0,
        24,
        24 + MediaQuery.viewInsetsOf(context).bottom,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          Semantics(
            header: true,
            child: Text(title, style: Theme.of(context).textTheme.titleLarge),
          ),
          const SizedBox(height: WasselSpace.s4),
          ...children,
          const SizedBox(height: WasselSpace.s4),
          problemText(context, error),
          FilledButton(
            key: const Key('profile-submit'),
            onPressed: busy ? null : onAction,
            child: busy
                ? const SizedBox.square(
                    dimension: 20,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                : Text(action),
          ),
        ],
      ),
    ),
  );
}

class _RenameSheet extends StatefulWidget {
  const _RenameSheet({required this.repository, required this.name});

  final SecurityRepository repository;
  final String name;

  @override
  State<_RenameSheet> createState() => _RenameSheetState();
}

class _RenameSheetState extends State<_RenameSheet> {
  late final _name = TextEditingController(text: widget.name);
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final s = SecurityStrings.of(context);
    if (_name.text.trim().isEmpty) {
      setState(() => _error = s.required);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.repository.rename(_name.text);
      if (mounted) Navigator.of(context).pop(true);
    } catch (error) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = s.profileFailure(error);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = SecurityStrings.of(context);
    return _Sheet(
      title: s.name,
      action: s.save,
      onAction: _save,
      busy: _busy,
      error: _error,
      children: [
        TextField(
          key: const Key('new-name'),
          controller: _name,
          maxLength: 80,
          textInputAction: TextInputAction.done,
          autofillHints: const [AutofillHints.name],
          decoration: InputDecoration(labelText: s.name),
          onSubmitted: (_) => _save(),
        ),
      ],
    );
  }
}

/// Two steps on one sheet: the new phone or email with the password, then the code sent to it.
/// With [verify], the account's present email, only the code.
class _ContactSheet extends StatefulWidget {
  const _ContactSheet({
    required this.repository,
    this.phone = false,
    this.verify,
    this.phoneCountryButton,
    this.phoneCountry,
  });

  final SecurityRepository repository;
  final bool phone;
  final String? verify;
  final Widget? phoneCountryButton;
  final String Function()? phoneCountry;

  @override
  State<_ContactSheet> createState() => _ContactSheetState();
}

class _ContactSheetState extends State<_ContactSheet> {
  final _value = TextEditingController();
  final _password = TextEditingController();
  final _code = TextEditingController();

  /// Set once a code is on its way.
  String? _challenge;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _value.dispose();
    _password.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<String> _request() {
    if (widget.verify != null) return widget.repository.verifyEmail();
    if (widget.phone) {
      return widget.repository.changePhone(
        _value.text,
        country: widget.phoneCountry!(),
        password: _password.text,
      );
    }
    return widget.repository.changeEmail(_value.text, password: _password.text);
  }

  /// The server wants a recent sign-in for this. The password was just typed; an account with
  /// a second factor is asked for that.
  Future<String?> _requestProven() async {
    try {
      return await _request();
    } on ServerRejection catch (refusal) {
      if (refusal.code != 'RECENT_AUTH_REQUIRED' || !mounted) rethrow;
      if (refusal.details.any((d) => d.issue == 'password')) {
        await widget.repository.confirmIdentity(
          _password.text,
          withPassword: true,
        );
      } else if (!await confirmIdentityDialog(
        context,
        widget.repository,
        withPassword: false,
      )) {
        return null;
      }
      return _request();
    }
  }

  Future<void> _do(Future<void> Function() step) async {
    final s = SecurityStrings.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await step();
    } catch (error) {
      if (mounted) setState(() => _error = s.profileFailure(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _send() {
    if (widget.verify == null &&
        (_value.text.trim().isEmpty || _password.text.isEmpty)) {
      setState(() => _error = SecurityStrings.of(context).required);
      return;
    }
    _do(() async {
      final challenge = await _requestProven();
      if (mounted && challenge != null) setState(() => _challenge = challenge);
    });
  }

  void _confirm() {
    if (_code.text.trim().isEmpty) {
      setState(() => _error = SecurityStrings.of(context).required);
      return;
    }
    _do(() async {
      await widget.repository.confirmCode(_challenge!, _code.text);
      if (mounted) Navigator.of(context).pop(true);
    });
  }

  @override
  Widget build(BuildContext context) {
    final s = SecurityStrings.of(context);
    final waiting = _challenge != null;
    return _Sheet(
      title: widget.phone ? s.changePhone : s.changeEmail,
      action: waiting ? s.confirm : s.sendCode,
      onAction: waiting ? _confirm : _send,
      busy: _busy,
      error: _error,
      children: waiting
          ? [
              Text(s.codeSentTo(widget.verify ?? _value.text.trim())),
              const SizedBox(height: WasselSpace.s4),
              TextField(
                key: const Key('contact-code'),
                controller: _code,
                keyboardType: TextInputType.number,
                textDirection: TextDirection.ltr,
                maxLength: 6,
                autofillHints: const [AutofillHints.oneTimeCode],
                decoration: InputDecoration(
                  labelText: s.sixDigits,
                  counterText: '',
                ),
                onSubmitted: (_) => _confirm(),
              ),
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: TextButton(
                  onPressed: _busy
                      ? null
                      : () => setState(() {
                          _challenge = null;
                          _error = null;
                          _code.clear();
                        }),
                  child: Text(s.startAgain),
                ),
              ),
            ]
          : widget.verify != null
          ? [
              Text(
                widget.verify!,
                textDirection: TextDirection.ltr,
                style: Theme.of(context).textTheme.titleMedium,
              ),
            ]
          : [
              Text(s.changeIntro),
              const SizedBox(height: WasselSpace.s4),
              TextField(
                key: const Key('new-contact'),
                controller: _value,
                keyboardType: widget.phone
                    ? TextInputType.phone
                    : TextInputType.emailAddress,
                textDirection: TextDirection.ltr,
                autocorrect: false,
                autofillHints: [
                  widget.phone
                      ? AutofillHints.telephoneNumber
                      : AutofillHints.email,
                ],
                decoration: InputDecoration(
                  labelText: widget.phone ? s.newPhone : s.newEmail,
                  suffixIcon: widget.phone ? widget.phoneCountryButton : null,
                ),
              ),
              const SizedBox(height: WasselSpace.s3),
              TextField(
                key: const Key('contact-password'),
                controller: _password,
                obscureText: true,
                enableSuggestions: false,
                autocorrect: false,
                textDirection: TextDirection.ltr,
                autofillHints: const [AutofillHints.password],
                decoration: InputDecoration(labelText: s.currentPassword),
                onSubmitted: (_) => _send(),
              ),
            ],
    );
  }
}
