import 'package:material_ui/material_ui.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/formatting.dart';

import '../../core/l10n/app_strings.dart';
import 'brand_logo.dart';
import 'phone_country.dart';

/// Page frame for the account screens: scrolls with the keyboard open, readable width on tablets.
class FormPage extends StatelessWidget {
  const FormPage({
    super.key,
    required this.title,
    required this.children,
    this.actions,
    this.welcome = false,
  });

  final String title;
  final List<Widget> children;
  final List<Widget>? actions;

  /// Opens with the logo on the brand colour instead of an app bar (signing in and up).
  final bool welcome;

  @override
  Widget build(BuildContext context) {
    if (welcome) return _welcome(context);
    return Scaffold(
      appBar: AppBar(title: Text(title), actions: actions),
      body: SafeArea(
        child: Align(
          alignment: Alignment.topCenter,
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(24, 12, 24, 24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: children,
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _welcome(BuildContext context) => Scaffold(
    body: SingleChildScrollView(
      child: Column(
        children: [
          const HeaderBand(
            child: Padding(
              padding: EdgeInsets.symmetric(vertical: WasselSpace.s6),
              child: Center(child: BrandLogo(height: 56)),
            ),
          ),
          Padding(
            padding: const EdgeInsets.all(WasselSpace.s6),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Semantics(
                    header: true,
                    child: Text(
                      title,
                      style: Theme.of(context).textTheme.headlineSmall,
                    ),
                  ),
                  const SizedBox(height: WasselSpace.s5),
                  ...children,
                ],
              ),
            ),
          ),
        ],
      ),
    ),
  );
}

/// A refusal or offline message, announced to screen readers.
class ErrorText extends StatelessWidget {
  const ErrorText(this.message, {super.key});

  final String? message;

  @override
  Widget build(BuildContext context) {
    final text = message;
    if (text == null) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(bottom: 16),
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

/// Phone input. Digits read left to right even in the Arabic layout.
class PhoneField extends StatelessWidget {
  const PhoneField({super.key, required this.controller});

  final TextEditingController controller;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    return TextFormField(
      key: const Key('phone'),
      controller: controller,
      keyboardType: TextInputType.phone,
      textDirection: TextDirection.ltr,
      autofillHints: const [AutofillHints.telephoneNumber],
      decoration: InputDecoration(
        labelText: s.phone,
        hintText: s.phoneHint,
        suffixIcon: const PhoneCountryButton(),
      ),
      validator: (v) => (v == null || v.trim().isEmpty) ? s.required : null,
    );
  }
}

class PasswordField extends StatelessWidget {
  const PasswordField({
    super.key,
    required this.controller,
    this.label,
    this.isNew = false,
    this.fieldKey = const Key('password'),
  });

  final TextEditingController controller;
  final String? label;

  /// A new password: shows the length rule from the API contract (10 to 128 characters).
  final bool isNew;
  final Key fieldKey;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    return TextFormField(
      key: fieldKey,
      controller: controller,
      obscureText: true,
      autofillHints: [
        isNew ? AutofillHints.newPassword : AutofillHints.password,
      ],
      decoration: InputDecoration(
        labelText: label ?? s.password,
        helperText: isNew ? s.passwordRule : null,
      ),
      validator: (v) {
        if (v == null || v.isEmpty) return s.required;
        if (isNew && (v.length < 10 || v.length > 128)) return s.passwordRule;
        return null;
      },
    );
  }
}

/// The 6-digit SMS code; Arabic-Indic digits are accepted and sent as ASCII.
class CodeField extends StatelessWidget {
  const CodeField({super.key, required this.controller});

  final TextEditingController controller;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    return TextFormField(
      key: const Key('code'),
      controller: controller,
      keyboardType: TextInputType.number,
      textDirection: TextDirection.ltr,
      autofillHints: const [AutofillHints.oneTimeCode],
      decoration: InputDecoration(labelText: s.code),
      validator: (v) =>
          RegExp(r'^\d{6}$').hasMatch(toAsciiDigits(v ?? '').trim())
          ? null
          : s.codeFormat,
    );
  }
}

/// Primary action that shows progress and cannot be pressed twice.
class BusyButton extends StatelessWidget {
  const BusyButton({
    super.key,
    required this.label,
    required this.busy,
    required this.onPressed,
  });

  final String label;
  final bool busy;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    return FilledButton(
      onPressed: busy ? null : onPressed,
      child: busy
          ? const SizedBox.square(
              dimension: 20,
              child: CircularProgressIndicator(strokeWidth: 2),
            )
          : Text(label),
    );
  }
}
