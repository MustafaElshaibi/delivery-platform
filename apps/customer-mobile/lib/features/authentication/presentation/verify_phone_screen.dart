import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/errors/failure_message.dart';
import '../../../core/l10n/app_strings.dart';
import '../../../core/providers.dart';
import '../../../shared/widgets/form_parts.dart';

/// Confirms the account's phone with the SMS code (required before ordering, D-021).
///
/// Right after registration a code is already on its way, so this screen never requests one by
/// itself; after an app restart the user taps "Send code".
class VerifyPhoneScreen extends ConsumerStatefulWidget {
  const VerifyPhoneScreen({super.key});

  @override
  ConsumerState<VerifyPhoneScreen> createState() => _VerifyPhoneScreenState();
}

class _VerifyPhoneScreenState extends ConsumerState<VerifyPhoneScreen> {
  final _form = GlobalKey<FormState>();
  final _code = TextEditingController();
  bool _busy = false;
  String? _error;
  String? _notice;

  @override
  void dispose() {
    _code.dispose();
    super.dispose();
  }

  Future<void> _run(Future<void> Function() action) async {
    setState(() {
      _busy = true;
      _error = null;
      _notice = null;
    });
    try {
      await action();
    } catch (error) {
      if (!mounted) return;
      final failure = toApiFailure(error);
      if (failure is ServerRejection && failure.code == 'ALREADY_VERIFIED') {
        ref.invalidate(profileProvider);
      } else {
        setState(
          () => _error = failureMessage(failure, AppStrings.of(context)),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _sendCode() {
    final s = AppStrings.of(context);
    return _run(() async {
      final challengeId = await ref
          .read(authRepositoryProvider)
          .sendPhoneCode();
      ref.read(pendingChallengeProvider.notifier).set(challengeId);
      if (mounted) setState(() => _notice = s.codeSent);
    });
  }

  Future<void> _confirm(String challengeId) async {
    if (!_form.currentState!.validate()) return;
    await _run(() async {
      await ref
          .read(authRepositoryProvider)
          .confirmPhone(challengeId: challengeId, code: _code.text);
      ref.read(pendingChallengeProvider.notifier).set(null);
      // The refreshed profile is verified; the router moves on.
      ref.invalidate(profileProvider);
    });
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final challengeId = ref.watch(pendingChallengeProvider);
    return FormPage(
      title: s.verifyTitle,
      actions: [
        TextButton(
          onPressed: _busy
              ? null
              : () => ref.read(authRepositoryProvider).signOut(),
          child: Text(s.signOut),
        ),
      ],
      children: [
        if (challengeId == null) ...[
          Text(s.verifyNoCodeYet),
          const SizedBox(height: 24),
          ErrorText(_error),
          BusyButton(label: s.sendCode, busy: _busy, onPressed: _sendCode),
        ] else ...[
          Text(_notice ?? s.verifyIntro),
          const SizedBox(height: 16),
          Form(
            key: _form,
            child: CodeField(controller: _code),
          ),
          const SizedBox(height: 24),
          ErrorText(_error),
          BusyButton(
            label: s.confirm,
            busy: _busy,
            onPressed: () => _confirm(challengeId),
          ),
          const SizedBox(height: 8),
          TextButton(
            onPressed: _busy ? null : _sendCode,
            child: Text(s.resendCode),
          ),
        ],
      ],
    );
  }
}
