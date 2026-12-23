import 'package:dp_mobile_core/account.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';

/// T-AUTH-022: a customer whose account has a second factor (a store owner) still shops.
void main() {
  final codes = SecondFactorStrings.forLocale(const Locale('ar'));
  final field = find.byKey(const Key('second-factor'));

  testWidgets('sign-in asks for the code, right to left, then goes home', (
    tester,
  ) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    final factor = FakeSecondFactor(backend);
    await launch(tester, backend: backend);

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
    expect(find.text(codes.title), findsNothing);
    expect(find.text(ar.noAddressTitle), findsOneWidget); // home
    expect(factor.sent.last, {'code': FakeSecondFactor.code});
  });

  testWidgets('a pending session from an earlier run opens the code screen', (
    tester,
  ) async {
    final (backend, store) = (
      FakeBackend(refreshDelay: Duration.zero),
      MemoryTokenStore(
        heldSession(
          1,
          expiresAt: DateTime.utc(2100),
          secondFactorPending: true,
        ),
      ),
    );
    await launch(tester, backend: backend, store: store);

    expect(find.text(codes.title), findsOneWidget);
    expect(sent(backend, '/api/v1/me'), isEmpty);

    await tapText(tester, codes.signOut);
    expect(find.text(ar.signInTitle), findsOneWidget);
    expect(await store.read(), isNull);
  });

  testWidgets('a session the server refuses with MFA_REQUIRED asks for it', (
    tester,
  ) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    FakeSecondFactor(backend);
    backend.overrides['/api/v1/me'] = (_) => reply(403, mfaRequired());
    await launch(tester, backend: backend, store: signedInStore());

    expect(find.text(codes.title), findsOneWidget);

    backend.overrides.remove('/api/v1/me');
    await tapText(tester, codes.useRecovery);
    await tester.enterText(field, FakeSecondFactor.recoveryCode);
    await tapText(tester, codes.confirm);
    expect(find.text(ar.noAddressTitle), findsOneWidget); // home
  });

  testWidgets('after too many wrong codes, sign-in says the session ended', (
    tester,
  ) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    FakeSecondFactor(backend, limit: 1);
    await launch(tester, backend: backend);
    await tester.enterText(find.byKey(const Key('phone')), '771234567');
    await tester.enterText(find.byKey(const Key('password')), 'secret-pass-1');
    await tapText(tester, ar.signIn);

    for (var i = 0; i < 2; i++) {
      await tester.enterText(field, '000000');
      await tapText(tester, codes.confirm);
    }

    expect(find.byKey(const Key('session-ended')), findsOneWidget);
    expect(find.text(ar.errSessionEnded), findsOneWidget);
  });
}
