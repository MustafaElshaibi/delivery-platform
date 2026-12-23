import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/errors/failure_message.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/providers.dart';
import '../../../core/routing/gate.dart';
import '../../../shared/widgets/form_parts.dart';

class RegisterScreen extends ConsumerStatefulWidget {
  const RegisterScreen({super.key});

  @override
  ConsumerState<RegisterScreen> createState() => _RegisterScreenState();
}

class _RegisterScreenState extends ConsumerState<RegisterScreen> {
  final _form = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _phone = TextEditingController();
  final _password = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _name.dispose();
    _phone.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_form.currentState!.validate()) return;
    final s = AppStrings.of(context);
    final pending = ref.read(pendingChallengeProvider.notifier);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final challenge = await ref
          .read(authRepositoryProvider)
          .register(
            name: _name.text,
            phone: _phone.text,
            password: _password.text,
          );
      // The server already sent the SMS code; the router moves on to phone verification.
      pending.set(challenge);
    } catch (error) {
      if (mounted) setState(() => _error = failureMessage(error, s));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    return FormPage(
      title: s.registerTitle,
      welcome: true,
      children: [
        Form(
          key: _form,
          child: AutofillGroup(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                TextFormField(
                  key: const Key('name'),
                  controller: _name,
                  textCapitalization: TextCapitalization.words,
                  autofillHints: const [AutofillHints.name],
                  decoration: InputDecoration(labelText: s.name),
                  validator: (v) =>
                      (v == null || v.trim().isEmpty) ? s.required : null,
                ),
                const SizedBox(height: 16),
                PhoneField(controller: _phone),
                const SizedBox(height: 16),
                PasswordField(controller: _password, isNew: true),
                const SizedBox(height: 24),
                ErrorText(_error),
                BusyButton(label: s.register, busy: _busy, onPressed: _submit),
              ],
            ),
          ),
        ),
        const SizedBox(height: 16),
        TextButton(
          onPressed: _busy ? null : () => context.go(Routes.signIn),
          child: Text(s.haveAccount),
        ),
      ],
    );
  }
}
