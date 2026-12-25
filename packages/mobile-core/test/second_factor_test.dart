import 'package:dp_mobile_core/account.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

final _later = DateTime.utc(2100);

void main() {
  (MobileApi, FakeBackend) setup({TokenStore? store, FakeBackend? backend}) {
    final fake = backend ?? FakeBackend(refreshDelay: Duration.zero);
    final api = MobileApi.create(
      ApiConfig(baseUrl: Uri.parse('http://api.test'), app: ClientApp.customer),
      store: store ?? MemoryTokenStore(),
      adapter: fake,
    );
    return (api, fake);
  }

  Future<SignInResult> signIn(MobileApi api) =>
      api.session.signIn(identifier: '+967771234567', password: 'secret-pass');

  test('the typed text becomes a code or a recovery code, or nothing', () {
    expect(parseSecondFactor(' ١٢٣ ٤٥٦ ', recovery: false)!.code, '123456');
    expect(parseSecondFactor('12345', recovery: false), isNull);
    expect(
      parseSecondFactor('A1B2CD3E4F', recovery: true)!.recoveryCode,
      'a1b2c-d3e4f',
    );
    expect(parseSecondFactor('123456', recovery: true), isNull);
    const code = 'a1b2-c3d4-e5f6-a7b8-c9d0-e1f2-a3b4';
    for (final typed in [code, code.toUpperCase(), code.replaceAll('-', ' ')]) {
      expect(parseSecondFactor(typed, recovery: true)!.recoveryCode, code);
    }
    expect(parseSecondFactor('${code}0', recovery: true), isNull);
  });

  test('a pending sign-in keeps its tokens and survives a restart', () async {
    final store = MemoryTokenStore();
    final (api, backend) = setup(store: store);
    FakeSecondFactor(backend);

    expect(await signIn(api), isA<SignInNeedsSecondFactor>());
    expect(api.session.state, isA<SecondFactorRequired>());
    expect((await store.read())!.secondFactorPending, isTrue);
    expect(backend.requests.map((r) => r.path), ['/api/v1/auth/login']);

    final (restarted, _) = setup(store: store);
    await restarted.session.restore();
    expect(restarted.session.state, isA<SecondFactorRequired>());
  });

  test('a factor still to be enrolled keeps no session', () async {
    final store = MemoryTokenStore();
    final (api, backend) = setup(store: store);
    backend.overrides['/api/v1/auth/login'] = (_) =>
        reply(200, ok(tokens(1, mfa: 'ENROLLMENT_REQUIRED')));

    expect(await signIn(api), isA<SignInNeedsMfa>());
    expect(await store.read(), isNull);
    await eventually(
      () => backend.requests.any((r) => r.path == '/api/v1/auth/logout'),
    );
  });

  test('a wrong code is refused; a right one signs in', () async {
    final store = MemoryTokenStore();
    final (api, backend) = setup(store: store);
    FakeSecondFactor(backend);
    await signIn(api);

    await expectLater(
      verifySecondFactor(api, parseSecondFactor('000000', recovery: false)!),
      throwsA(
        isA<ServerRejection>().having(
          (e) => e.code,
          'code',
          'MFA_CODE_INVALID',
        ),
      ),
    );
    expect(api.session.state, isA<SecondFactorRequired>());

    await verifySecondFactor(
      api,
      parseSecondFactor(FakeSecondFactor.recoveryCode, recovery: true)!,
    );
    expect(api.session.state, isA<SignedIn>());
    expect((await store.read())!.secondFactorPending, isFalse);
  });

  test('too many wrong codes end the session', () async {
    final store = MemoryTokenStore();
    final (api, backend) = setup(store: store);
    FakeSecondFactor(backend, limit: 1);
    await signIn(api);
    final wrong = parseSecondFactor('000000', recovery: false)!;

    await expectLater(
      verifySecondFactor(api, wrong),
      throwsA(isA<ServerRejection>()),
    );
    await expectLater(
      verifySecondFactor(api, wrong),
      throwsA(predicate((e) => toApiFailure(e!) is SessionEnded)),
    );
    expect(api.session.state, const SignedOut(SignOutReason.sessionEnded));
    expect(await store.read(), isNull);
  });

  test('a session that needs no verification carries on', () async {
    final (api, backend) = setup(
      store: MemoryTokenStore(
        heldSession(1, expiresAt: _later, secondFactorPending: true),
      ),
    );
    backend.overrides['/api/v1/auth/mfa/verify'] = (_) =>
        reply(409, failure('MFA_NOT_PENDING'));
    await api.session.restore();

    await verifySecondFactor(
      api,
      parseSecondFactor('000000', recovery: false)!,
    );
    expect(api.session.state, isA<SignedIn>());
  });

  test(
    '403 MFA_REQUIRED on any call turns a running session pending',
    () async {
      final store = MemoryTokenStore(heldSession(1, expiresAt: _later));
      final (api, backend) = setup(store: store);
      backend.overrides['/api/v1/me/sessions'] = (_) =>
          reply(403, mfaRequired());
      await api.session.restore();

      await expectLater(
        callApi(() => api.api.me.meSessions()),
        throwsA(isA<ServerRejection>()),
      );
      expect(api.session.state, isA<SecondFactorRequired>());
      expect((await store.read())!.secondFactorPending, isTrue);
      expect((await store.read())!.refreshToken, 'refresh-1');
    },
  );

  test('a missing enrolment or another 403 changes nothing', () async {
    final (api, backend) = setup(
      store: MemoryTokenStore(heldSession(1, expiresAt: _later)),
    );
    await api.session.restore();
    for (final body in [
      mfaRequired(issue: 'ENROLLMENT_REQUIRED'),
      failure('FORBIDDEN'),
    ]) {
      backend.overrides['/api/v1/me/sessions'] = (_) => reply(403, body);
      await expectLater(
        callApi(() => api.api.me.meSessions()),
        throwsA(isA<ServerRejection>()),
      );
      expect(api.session.state, isA<SignedIn>());
    }
  });

  test('a refresh that answers pending turns the session pending', () async {
    final (api, backend) = setup(
      store: MemoryTokenStore(heldSession(1, expiresAt: DateTime.utc(2000))),
    );
    backend.overrides['/api/v1/auth/refresh'] = (_) =>
        reply(200, ok(tokens(2, mfa: 'PENDING_VERIFICATION')));
    await api.session.restore();

    await api.session.validAccessToken();
    expect(api.session.state, isA<SecondFactorRequired>());
  });

  testWidgets('the screen: a malformed code is not sent; wrong, then leave', (
    tester,
  ) async {
    final s = SecondFactorStrings.forLocale(const Locale('en'));
    final (api, backend) = setup();
    final factor = FakeSecondFactor(backend);
    await tester.runAsync(() => signIn(api));
    await tester.pumpWidget(MaterialApp(home: SecondFactorScreen(mobile: api)));

    await tester.tap(find.text(s.confirm));
    await tester.pumpAndSettle();
    expect(find.text(s.codeFormat), findsOneWidget);
    expect(factor.sent, isEmpty);

    await tester.enterText(find.byKey(const Key('second-factor')), '000000');
    await tester.tap(find.text(s.confirm));
    await tester.pumpAndSettle();
    expect(find.text(s.wrong), findsOneWidget);
    expect(find.text('000000'), findsNothing);

    await tester.tap(find.text(s.signOut));
    await tester.pumpAndSettle();
    expect(api.session.state, const SignedOut(SignOutReason.userSignedOut));
  });
}
