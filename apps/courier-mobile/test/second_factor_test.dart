import 'package:dp_mobile_core/account.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-AUTH-022: a courier whose account has a second factor (a store owner) still delivers.
void main() {
  final codes = SecondFactorStrings.forLocale(const Locale('ar'));
  final field = find.byKey(const Key('second-factor'));

  testWidgets('sign-in asks for the code, then opens the work screen', (
    tester,
  ) async {
    final (backend, _, _) = await launch(tester, signedIn: false);
    FakeSecondFactor(backend);

    await tester.enterText(find.byKey(const Key('phone')), '771234567');
    await tester.enterText(find.byKey(const Key('password')), 'secret-pass-1');
    await tapText(tester, ar.signIn);

    expect(find.text(codes.title), findsOneWidget);
    expect(Directionality.of(tester.element(field)), TextDirection.rtl);

    await tester.enterText(field, '000000');
    await tapText(tester, codes.confirm);
    expect(find.text(codes.wrong), findsOneWidget);

    await tester.enterText(field, FakeSecondFactor.code);
    await tapText(tester, codes.confirm);
    expect(find.text(ar.welcome('Saleh')), findsOneWidget);
  });

  testWidgets('a session refused with MFA_REQUIRED asks; sign out leaves', (
    tester,
  ) async {
    await launch(
      tester,
      before: (api) =>
          api.backend.overrides['/api/v1/courier/me'] = (_) =>
              reply(403, mfaRequired()),
    );

    expect(find.text(codes.title), findsOneWidget);
    await tapText(tester, codes.signOut);
    expect(find.text(ar.signInTitle), findsOneWidget);
  });
}
