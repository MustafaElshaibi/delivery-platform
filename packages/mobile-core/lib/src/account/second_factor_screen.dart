import 'package:material_ui/material_ui.dart';

import '../networking/api_failure.dart';
import '../networking/mobile_api.dart';
import 'second_factor.dart';

/// Text of the second sign-in step, Arabic first.
class SecondFactorStrings {
  const SecondFactorStrings._(this._en);

  factory SecondFactorStrings.forLocale(Locale locale) =>
      SecondFactorStrings._(locale.languageCode == 'en');

  static SecondFactorStrings of(BuildContext context) =>
      SecondFactorStrings.forLocale(Localizations.localeOf(context));

  final bool _en;
  String _t(String ar, String en) => _en ? en : ar;

  String get title => _t('خطوة التحقق الثانية', 'Second sign-in step');
  String get codeIntro => _t(
    'أدخل الرمز المكوّن من 6 أرقام من تطبيق المصادقة.',
    'Enter the 6-digit code from your authenticator app.',
  );
  String get recoveryIntro => _t(
    'أدخل أحد رموز الاسترداد. يُستخدم كل رمز مرة واحدة.',
    'Enter one of your recovery codes. Each works once.',
  );
  String get code => _t('رمز التحقق', 'Authentication code');
  String get recoveryCode => _t('رمز الاسترداد', 'Recovery code');
  String get useRecovery => _t('استخدم رمز استرداد', 'Use a recovery code');
  String get useCode =>
      _t('استخدم تطبيق المصادقة', 'Use the authenticator app');
  String get confirm => _t('تأكيد', 'Confirm');
  String get signOut =>
      _t('تسجيل الخروج أو استخدام حساب آخر', 'Sign out or use another account');
  String get codeFormat => _t('أدخل 6 أرقام.', 'Enter 6 digits.');
  String get recoveryFormat => _t(
    'رمز الاسترداد 10 خانات، مثل a1b2c-d3e4f.',
    'A recovery code has 10 characters, like a1b2c-d3e4f.',
  );
  String get wrong => _t(
    'الرمز غير صحيح. بعد عدة محاولات خاطئة يُسجَّل خروجك وقد يُقفل الحساب مؤقتًا.',
    'That code was not accepted. After several wrong codes you are signed out and the account may be locked for a while.',
  );

  String failure(Object error) => switch (toApiFailure(error)) {
    ServerRejection(code: 'MFA_CODE_INVALID') => wrong,
    ServerRejection(code: 'RATE_LIMITED') => _t(
      'محاولات كثيرة. انتظر بضع دقائق.',
      'Too many attempts. Wait a few minutes.',
    ),
    NetworkUnavailable() => _t(
      'لا يوجد اتصال بالإنترنت.',
      'No internet connection.',
    ),
    SessionEnded() => _t(
      'انتهت الجلسة. سجّل الدخول من جديد.',
      'Your session ended. Sign in again.',
    ),
    _ => _t(
      'تعذّر تنفيذ ذلك. حاول مرة أخرى.',
      'This could not be done. Try again.',
    ),
  };
}

/// The second sign-in step: an authenticator code or a recovery code, or leave. There is no
/// enrolment here. Routing leaves this screen when the session changes.
class SecondFactorScreen extends StatefulWidget {
  const SecondFactorScreen({super.key, required this.mobile});

  final MobileApi mobile;

  @override
  State<SecondFactorScreen> createState() => _SecondFactorScreenState();
}

class _SecondFactorScreenState extends State<SecondFactorScreen> {
  final _input = TextEditingController();
  bool _recovery = false;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _input.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_busy) return;
    final s = SecondFactorStrings.of(context);
    final factor = parseSecondFactor(_input.text, recovery: _recovery);
    if (factor == null) {
      setState(() => _error = _recovery ? s.recoveryFormat : s.codeFormat);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await verifySecondFactor(widget.mobile, factor);
    } catch (error) {
      if (mounted) {
        _input.clear();
        setState(() => _error = s.failure(error));
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _switchKind() {
    _input.clear();
    setState(() {
      _recovery = !_recovery;
      _error = null;
    });
  }

  @override
  Widget build(BuildContext context) {
    final s = SecondFactorStrings.of(context);
    final error = _error;
    return Scaffold(
      appBar: AppBar(title: Text(s.title)),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(_recovery ? s.recoveryIntro : s.codeIntro),
                  const SizedBox(height: 16),
                  TextField(
                    key: const Key('second-factor'),
                    controller: _input,
                    autofocus: true,
                    autocorrect: false,
                    enableSuggestions: false,
                    keyboardType: _recovery
                        ? TextInputType.visiblePassword
                        : TextInputType.number,
                    // Codes read left to right in the Arabic layout too.
                    textDirection: TextDirection.ltr,
                    autofillHints: _recovery
                        ? null
                        : const [AutofillHints.oneTimeCode],
                    decoration: InputDecoration(
                      labelText: _recovery ? s.recoveryCode : s.code,
                    ),
                    onSubmitted: (_) => _submit(),
                  ),
                  const SizedBox(height: 16),
                  if (error != null)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 16),
                      child: Semantics(
                        liveRegion: true,
                        child: Text(
                          error,
                          style: TextStyle(
                            color: Theme.of(context).colorScheme.error,
                          ),
                        ),
                      ),
                    ),
                  FilledButton(
                    onPressed: _busy ? null : _submit,
                    child: _busy
                        ? const SizedBox.square(
                            dimension: 20,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : Text(s.confirm),
                  ),
                  const SizedBox(height: 8),
                  TextButton(
                    onPressed: _busy ? null : _switchKind,
                    child: Text(_recovery ? s.useCode : s.useRecovery),
                  ),
                  TextButton(
                    onPressed: _busy
                        ? null
                        : () => widget.mobile.session.signOut(),
                    child: Text(s.signOut),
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
