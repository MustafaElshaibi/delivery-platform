import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:dp_customer/app.dart';
import 'package:dp_customer/core/l10n/app_strings.dart';
import 'package:dp_customer/core/providers.dart';
import 'package:dp_customer/features/authentication/presentation/sign_in_screen.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

final ar = AppStrings.forLocale(const Locale('ar'));
final en = AppStrings.forLocale(const Locale('en'));

const challengeId = '3c1f0d6e-7a2b-4c5d-8e9f-000000000001';
const resetRequestId = '3c1f0d6e-7a2b-4c5d-8e9f-000000000002';

/// Builds the app on a fake API; real Dio, codecs, session layer, router and screens.
Future<FakeBackend> launch(
  WidgetTester tester, {
  FakeBackend? backend,
  TokenStore? store,
  Locale? locale = const Locale('ar'),
}) async {
  final fake = backend ?? FakeBackend(refreshDelay: Duration.zero);
  final api = MobileApi.create(
    ApiConfig(baseUrl: Uri.parse('http://api.test'), app: ClientApp.customer),
    store: store ?? MemoryTokenStore(),
    adapter: fake,
  );
  await tester.pumpWidget(
    ProviderScope(
      overrides: [mobileApiProvider.overrideWithValue(api)],
      child: CustomerApp(locale: locale),
    ),
  );
  await tester.runAsync(api.session.restore);
  await settle(tester);
  return fake;
}

/// Lets real asynchronous work (Dio, streams) finish, then draws the frames it caused.
/// pumpAndSettle cannot be used: progress indicators animate forever.
Future<void> settle(WidgetTester tester) async {
  for (var i = 0; i < 8; i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 5)),
    );
    await tester.pump(const Duration(milliseconds: 150));
  }
}

Future<void> tapText(WidgetTester tester, String text) async {
  await tester.tap(find.text(text));
  await settle(tester);
}

Map<String, Object?> body(RequestOptions r) =>
    jsonDecode(r.data as String) as Map<String, Object?>;

Map<String, Object?> profile({required bool verified}) => {
  ...me,
  'phoneVerified': verified,
};

void main() {
  testWidgets('starts signed out on the Arabic, right-to-left sign-in screen', (
    tester,
  ) async {
    await launch(tester);

    expect(find.text(ar.signInTitle), findsOneWidget);
    expect(
      Directionality.of(tester.element(find.byType(SignInScreen))),
      TextDirection.rtl,
    );
  });

  testWidgets('follows an English device in English, left to right', (
    tester,
  ) async {
    await launch(tester, locale: null);

    expect(find.text(en.signInTitle), findsOneWidget);
    expect(
      Directionality.of(tester.element(find.byType(SignInScreen))),
      TextDirection.ltr,
    );
  });

  testWidgets('falls back to Arabic for any other device language', (
    tester,
  ) async {
    tester.platformDispatcher.localesTestValue = const [Locale('fr')];
    addTearDown(tester.platformDispatcher.clearLocalesTestValue);
    await launch(tester, locale: null);

    expect(find.text(ar.signInTitle), findsOneWidget);
  });

  testWidgets('signs in with Arabic digits and lands on home', (tester) async {
    final backend = FakeBackend(refreshDelay: Duration.zero)
      ..overrides['/api/v1/auth/login'] = ((_) => reply(200, ok(tokens(1))));
    await launch(tester, backend: backend);

    await tester.enterText(find.byKey(const Key('phone')), '٧٧١ ٢٣٤ ٥٦٧');
    await tester.enterText(find.byKey(const Key('password')), 'secret-pass-1');
    await tapText(tester, ar.signIn);

    final login = backend.requests.firstWhere(
      (r) => r.path == '/api/v1/auth/login',
    );
    expect(body(login), containsPair('identifier', '771234567'));
    expect(body(login), containsPair('clientType', 'CUSTOMER_APP'));
    expect(find.text(ar.welcome('Ahmed')), findsOneWidget);

    await tapText(tester, ar.signOut);
    expect(find.text(ar.signInTitle), findsOneWidget);
  });

  testWidgets('a wrong password shows the Arabic message and stays', (
    tester,
  ) async {
    final backend = FakeBackend(refreshDelay: Duration.zero)
      ..overrides['/api/v1/auth/login'] = ((_) =>
          reply(401, failure('INVALID_CREDENTIALS')));
    await launch(tester, backend: backend);

    await tester.enterText(find.byKey(const Key('phone')), '771234567');
    await tester.enterText(find.byKey(const Key('password')), 'wrong-pass-1');
    await tapText(tester, ar.signIn);

    expect(find.text(ar.forCode('INVALID_CREDENTIALS')!), findsOneWidget);
    expect(find.text(ar.signInTitle), findsOneWidget);
    expect(backend.refreshCalls, 0);
  });

  testWidgets(
    'registers, confirms the phone with the code already sent, then home',
    (tester) async {
      var verified = false;
      final backend = FakeBackend(refreshDelay: Duration.zero);
      backend.overrides
        ..['/api/v1/auth/register'] = ((_) => reply(
          201,
          ok({
            ...tokens(1),
            'userId': me['id'],
            'phoneVerificationId': challengeId,
          }),
        ))
        ..['/api/v1/me'] = ((_) => reply(200, ok(profile(verified: verified))))
        ..['/api/v1/me/verifications/$challengeId/confirm'] = ((r) {
          verified = body(r)['code'] == '123456';
          return verified
              ? reply(200, ok({'status': 'ok'}))
              : reply(422, failure('VERIFICATION_FAILED'));
        });
      await launch(tester, backend: backend);

      await tapText(tester, ar.noAccount);
      await tester.enterText(find.byKey(const Key('name')), 'Ahmed');
      await tester.enterText(find.byKey(const Key('phone')), '771234567');
      await tester.enterText(
        find.byKey(const Key('password')),
        'secret-pass-1',
      );
      await tapText(tester, ar.register);

      expect(find.text(ar.verifyTitle), findsOneWidget);
      expect(
        backend.requests.where(
          (r) => r.path == '/api/v1/me/phone/verification',
        ),
        isEmpty,
        reason: 'the code from registration is on its way; asking again would be refused',
      );

      await tester.enterText(find.byKey(const Key('code')), '١٢٣٤٥٦');
      await tapText(tester, ar.confirm);

      expect(find.text(ar.welcome('Ahmed')), findsOneWidget);
      final register = backend.requests.firstWhere(
        (r) => r.path == '/api/v1/auth/register',
      );
      expect(register.headers.containsKey('Authorization'), isFalse);
    },
  );

  testWidgets('an unverified customer browses, then a wrong code says so', (
    tester,
  ) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    backend.overrides
      ..['/api/v1/me'] = ((_) => reply(200, ok(profile(verified: false))))
      ..['/api/v1/me/phone/verification'] = ((_) =>
          reply(202, ok({'challengeId': challengeId})))
      ..['/api/v1/me/verifications/$challengeId/confirm'] = ((_) =>
          reply(422, failure('VERIFICATION_FAILED')));
    // Signed in from an earlier run, before the phone was confirmed: no code is pending.
    await launch(
      tester,
      backend: backend,
      store: MemoryTokenStore(heldSession(1, expiresAt: DateTime.utc(2100))),
    );

    // Verification is optional until checkout: home, with a reminder.
    expect(find.text(ar.verifyBanner), findsOneWidget);
    await tapText(tester, ar.verifyNow);
    expect(find.text(ar.verifyNoCodeYet), findsOneWidget);
    await tapText(tester, ar.sendCode);
    expect(find.text(ar.codeSent), findsOneWidget);

    await tester.enterText(find.byKey(const Key('code')), '000000');
    await tapText(tester, ar.confirm);

    expect(find.text(ar.forCode('VERIFICATION_FAILED')!), findsOneWidget);
    expect(find.text(ar.verifyTitle), findsOneWidget);
  });

  testWidgets('a code sent to one account is never offered to the next', (
    tester,
  ) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    backend.overrides
      ..['/api/v1/auth/register'] = ((_) => reply(
        201,
        ok({
          ...tokens(1),
          'userId': me['id'],
          'phoneVerificationId': challengeId,
        }),
      ))
      // Account B: an existing account, also unverified, in another session.
      ..['/api/v1/auth/login'] = ((_) => reply(
        200,
        ok({...tokens(1), 'sessionId': '0b7c8a52-4d5e-4f60-8a71-0000000000b2'}),
      ))
      ..['/api/v1/me'] = ((_) => reply(200, ok(profile(verified: false))));
    await launch(tester, backend: backend);

    await tapText(tester, ar.noAccount);
    await tester.enterText(find.byKey(const Key('name')), 'Ahmed');
    await tester.enterText(find.byKey(const Key('phone')), '771234567');
    await tester.enterText(find.byKey(const Key('password')), 'secret-pass-1');
    await tapText(tester, ar.register);
    expect(find.byKey(const Key('code')), findsOneWidget);

    // Wrong number: later, sign out from home, then sign in to account B.
    await tapText(tester, ar.later);
    expect(find.text(ar.verifyBanner), findsOneWidget);
    await tapText(tester, ar.signOut);
    await tester.enterText(find.byKey(const Key('phone')), '772222222');
    await tester.enterText(find.byKey(const Key('password')), 'secret-pass-2');
    await tapText(tester, ar.signIn);

    // Account B lands on home (no code pending for its session) and opens verification itself.
    expect(find.text(ar.verifyBanner), findsOneWidget);
    await tapText(tester, ar.verifyNow);
    expect(find.text(ar.verifyTitle), findsOneWidget);
    expect(find.text(ar.verifyNoCodeYet), findsOneWidget);
    expect(find.byKey(const Key('code')), findsNothing);
    expect(
      backend.requests.where((r) => r.path.contains(challengeId)),
      isEmpty,
    );
  });

  testWidgets('an offline start offers a retry instead of looping', (
    tester,
  ) async {
    var online = false;
    final backend = FakeBackend(refreshDelay: Duration.zero);
    backend.overrides['/api/v1/me'] = (o) => online
        ? reply(200, ok(profile(verified: true)))
        : throw DioException(
            requestOptions: o,
            type: DioExceptionType.connectionError,
          );
    await launch(
      tester,
      backend: backend,
      store: MemoryTokenStore(heldSession(1, expiresAt: DateTime.utc(2100))),
    );

    expect(find.text(ar.loadFailed), findsOneWidget);
    expect(find.text(ar.errOffline), findsOneWidget);
    final attempts = backend.requests
        .where((r) => r.path == '/api/v1/me')
        .length;
    await settle(tester);
    expect(
      backend.requests.where((r) => r.path == '/api/v1/me').length,
      attempts,
      reason: 'no automatic retries',
    );

    online = true;
    await tapText(tester, ar.retry);
    expect(find.text(ar.welcome('Ahmed')), findsOneWidget);
  });

  testWidgets('resets the password by SMS code, then back to sign-in', (
    tester,
  ) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    backend.overrides
      ..['/api/v1/auth/password-reset/request'] = ((_) =>
          reply(202, ok({'requestId': resetRequestId})))
      ..['/api/v1/auth/password-reset/confirm'] = ((_) =>
          reply(200, ok({'status': 'ok'})));
    await launch(tester, backend: backend);

    await tester.tap(find.text(ar.forgotPassword));
    await settle(tester);
    await tester.enterText(find.byKey(const Key('phone')), '771234567');
    await tapText(tester, ar.sendCode);
    await tester.enterText(find.byKey(const Key('code')), '654321');
    await tester.enterText(
      find.byKey(const Key('newPassword')),
      'another-pass-1',
    );
    await tapText(tester, ar.savePassword);

    final confirm = backend.requests.firstWhere(
      (r) => r.path == '/api/v1/auth/password-reset/confirm',
    );
    expect(body(confirm), {
      'requestId': resetRequestId,
      'code': '654321',
      'newPassword': 'another-pass-1',
    });
    expect(find.text(ar.passwordChanged), findsOneWidget);
    expect(find.text(ar.signInTitle), findsOneWidget);
  });

  testWidgets('a short new password is refused before any request', (
    tester,
  ) async {
    final backend = await launch(tester);

    await tapText(tester, ar.noAccount);
    await tester.enterText(find.byKey(const Key('name')), 'Ahmed');
    await tester.enterText(find.byKey(const Key('phone')), '771234567');
    await tester.enterText(find.byKey(const Key('password')), 'short');
    await tapText(tester, ar.register);

    expect(find.text(ar.passwordRule), findsWidgets);
    expect(backend.requests, isEmpty);
  });
}
