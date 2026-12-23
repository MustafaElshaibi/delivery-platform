import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/errors/failure_message.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/providers.dart';
import '../../../core/routing/gate.dart';
import '../../../shared/widgets/form_parts.dart';

class SignInScreen extends ConsumerStatefulWidget {
  const SignInScreen({super.key});

  @override
  ConsumerState<SignInScreen> createState() => _SignInScreenState();
}

class _SignInScreenState extends ConsumerState<SignInScreen> {
  final _form = GlobalKey<FormState>();
  final _phone = TextEditingController();
  final _password = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _phone.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_form.currentState!.validate()) return;
    final s = AppStrings.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final result = await ref
          .read(authRepositoryProvider)
          .signIn(phone: _phone.text, password: _password.text);
      // On success the router leaves this screen when the session changes.
      if (result is SignInNeedsMfa && mounted) {
        setState(() => _error = s.mfaNotSupported);
      }
    } catch (error) {
      if (mounted) setState(() => _error = failureMessage(error, s));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final ended =
        ref.watch(sessionStateProvider).value ==
        const SignedOut(SignOutReason.sessionEnded);
    return FormPage(
      title: s.signInTitle,
      welcome: true,
      children: [
        if (ended)
          Card(
            key: const Key('session-ended'),
            color: Theme.of(context).colorScheme.errorContainer,
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Text(s.errSessionEnded),
            ),
          ),
        Form(
          key: _form,
          child: AutofillGroup(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                PhoneField(controller: _phone),
                const SizedBox(height: 16),
                PasswordField(controller: _password),
                const SizedBox(height: 24),
                ErrorText(_error),
                BusyButton(label: s.signIn, busy: _busy, onPressed: _submit),
              ],
            ),
          ),
        ),
        const SizedBox(height: 16),
        TextButton(
          onPressed: _busy ? null : () => context.go(Routes.resetPassword),
          child: Text(s.forgotPassword),
        ),
        TextButton(
          onPressed: _busy ? null : () => context.go(Routes.register),
          child: Text(s.noAccount),
        ),
      ],
    );
  }
}
