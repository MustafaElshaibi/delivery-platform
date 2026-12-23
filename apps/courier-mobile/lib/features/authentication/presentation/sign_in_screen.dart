import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/errors/failure_message.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/providers.dart';
import '../../../core/routing/gate.dart';
import '../../../shared/widgets/form_parts.dart';

/// Courier sign-in. There is no registration: couriers apply and Operations approves them
/// (D-022), and only approved couriers may sign in (`CLIENT_NOT_ALLOWED` otherwise).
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
    // A suspension revokes courier sessions (D-022): say why the courier is back here.
    final ended =
        ref.watch(sessionStateProvider).value ==
        const SignedOut(SignOutReason.sessionEnded);
    return FormPage(
      welcome: true,
      title: s.signInTitle,
      children: [
        if (ended)
          Padding(
            padding: const EdgeInsets.only(bottom: WasselSpace.s4),
            child: Notice(
              key: const Key('session-ended'),
              message: s.sessionEndedNotice,
              tone: Tone.bad,
            ),
          ),
        Text(s.signInIntro),
        const SizedBox(height: 16),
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
      ],
    );
  }
}
