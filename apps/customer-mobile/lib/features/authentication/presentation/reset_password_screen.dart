import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/errors/failure_message.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/providers.dart';
import '../../../core/routing/gate.dart';
import '../../../shared/widgets/form_parts.dart';

/// Password reset by SMS code. The server answers the same whether or not the number is
/// registered (no account enumeration), and a reset signs out every session.
class ResetPasswordScreen extends ConsumerStatefulWidget {
  const ResetPasswordScreen({super.key});

  @override
  ConsumerState<ResetPasswordScreen> createState() =>
      _ResetPasswordScreenState();
}

class _ResetPasswordScreenState extends ConsumerState<ResetPasswordScreen> {
  final _phoneForm = GlobalKey<FormState>();
  final _codeForm = GlobalKey<FormState>();
  final _phone = TextEditingController();
  final _code = TextEditingController();
  final _password = TextEditingController();
  String? _requestId;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _phone.dispose();
    _code.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _run(Future<void> Function() action) async {
    final s = AppStrings.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
    } catch (error) {
      if (mounted) setState(() => _error = failureMessage(error, s));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _request() async {
    if (!_phoneForm.currentState!.validate()) return;
    await _run(() async {
      final requestId = await ref
          .read(authRepositoryProvider)
          .requestPasswordReset(phone: _phone.text);
      if (mounted) setState(() => _requestId = requestId);
    });
  }

  Future<void> _confirm(String requestId) async {
    if (!_codeForm.currentState!.validate()) return;
    final s = AppStrings.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final router = GoRouter.of(context);
    await _run(() async {
      await ref
          .read(authRepositoryProvider)
          .confirmPasswordReset(
            requestId: requestId,
            code: _code.text,
            newPassword: _password.text,
          );
      messenger.showSnackBar(SnackBar(content: Text(s.passwordChanged)));
      router.go(Routes.signIn);
    });
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final requestId = _requestId;
    return FormPage(
      title: s.resetTitle,
      children: [
        if (requestId == null) ...[
          Text(s.resetIntro),
          const SizedBox(height: 16),
          Form(
            key: _phoneForm,
            child: PhoneField(controller: _phone),
          ),
          const SizedBox(height: 24),
          ErrorText(_error),
          BusyButton(label: s.sendCode, busy: _busy, onPressed: _request),
        ] else ...[
          Text(s.codeSent),
          const SizedBox(height: 16),
          Form(
            key: _codeForm,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                CodeField(controller: _code),
                const SizedBox(height: 16),
                PasswordField(
                  controller: _password,
                  label: s.newPassword,
                  isNew: true,
                  fieldKey: const Key('newPassword'),
                ),
              ],
            ),
          ),
          const SizedBox(height: 24),
          ErrorText(_error),
          BusyButton(
            label: s.savePassword,
            busy: _busy,
            onPressed: () => _confirm(requestId),
          ),
        ],
        const SizedBox(height: 16),
        TextButton(
          onPressed: _busy ? null : () => context.go(Routes.signIn),
          child: Text(s.signIn),
        ),
      ],
    );
  }
}
