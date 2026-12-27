import 'dart:convert';

import 'package:dp_mobile_core/account.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

/// T-MOBILE-014: name, phone and email on one page, for both apps.
void main() {
  const challenge = '0b7c8a52-4d5e-4f60-8a71-0000000000c1';
  late FakeBackend backend;
  late MobileApi mobile;
  late Map<String, Object?> me;
  late int changed;

  setUp(() async {
    changed = 0;
    backend = FakeBackend();
    mobile = MobileApi.create(
      ApiConfig(
        app: ClientApp.customer,
        baseUrl: Uri.parse('https://api.example.test'),
      ),
      store: MemoryTokenStore(
        heldSession(1, expiresAt: DateTime.now().add(const Duration(hours: 1))),
      ),
      adapter: backend,
    );
    await mobile.session.restore();
    me = {
      'id': '0b7c8a52-4d5e-4f60-8a71-0000000000a1',
      'displayName': 'Ahmed',
      'phone': '+967771234567',
      'phoneVerified': true,
      'email': 'a@example.test',
      'emailVerified': false,
      'roles': ['CUSTOMER'],
      'mfaEnabled': false,
      'permissions': <Object?>[],
      'mfaState': 'NOT_ENROLLED',
      'mfaRequired': false,
    };
    backend.overrides['/api/v1/me'] = (r) {
      if (r.method == 'PATCH') {
        me['displayName'] =
            (jsonDecode(r.data as String) as Map)['displayName'];
      }
      return reply(200, ok(me));
    };
    backend.overrides['/api/v1/me/verifications/$challenge/confirm'] = (r) =>
        (jsonDecode(r.data as String) as Map)['code'] == '123456'
        ? reply(200, ok({'status': 'ok'}))
        : reply(422, failure('VERIFICATION_FAILED'));
  });

  Future<void> open(WidgetTester tester, {bool canRename = true}) async {
    tester.view.physicalSize = const Size(1200, 2700);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('en'),
        theme: WasselTheme.light(),
        home: ProfileScreen(
          repository: SecurityRepository(mobile),
          phoneCountryButton: const Text('+967'),
          phoneCountry: () => 'YE',
          canRename: canRename,
          onChanged: () => changed++,
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  Finder inside(String key, Object what) => find.descendant(
    of: find.byKey(Key(key)),
    matching: what is String ? find.text(what) : what as Finder,
  );
  Future<void> tap(WidgetTester tester, Finder finder) async {
    await tester.tap(finder);
    await tester.pumpAndSettle();
  }

  final submit = find.byKey(const Key('profile-submit'));
  List<Object?> bodies(String path) => [
    for (final r in backend.requests)
      if (r.path == path) jsonDecode(r.data as String),
  ];

  testWidgets('shows what the account has and what was confirmed', (
    tester,
  ) async {
    await open(tester);
    expect(find.text('Ahmed'), findsOneWidget);
    expect(inside('profile-phone', 'Confirmed'), findsOneWidget);
    expect(inside('profile-email', 'Not confirmed'), findsOneWidget);
  });

  testWidgets('a new name is saved and shown', (tester) async {
    await open(tester);
    await tap(tester, inside('profile-name', 'Change'));
    await tester.enterText(find.byKey(const Key('new-name')), '  ');
    await tap(tester, submit);
    expect(find.text('Required'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('new-name')), ' Ahmed Ali ');
    await tap(tester, submit);
    expect(find.text('Ahmed Ali'), findsOneWidget);
    expect(changed, 1);
  });

  testWidgets('where the name is approved, it cannot be changed', (
    tester,
  ) async {
    await open(tester, canRename: false);
    expect(inside('profile-name', 'Change'), findsNothing);
    expect(inside('profile-phone', 'Change'), findsOneWidget);
  });

  testWidgets('a new phone: password, code, and only then the change', (
    tester,
  ) async {
    backend.overrides['/api/v1/me/phone/change'] = (_) =>
        reply(202, ok({'challengeId': challenge}));
    await open(tester);
    await tap(tester, inside('profile-phone', 'Change'));
    await tap(tester, submit);
    expect(bodies('/api/v1/me/phone/change'), isEmpty);

    await tester.enterText(find.byKey(const Key('new-contact')), '٧٧٠ ٠٠٠ ٠٠١');
    await tester.enterText(find.byKey(const Key('contact-password')), 'secret');
    await tap(tester, submit);
    expect(bodies('/api/v1/me/phone/change').single, {
      'value': '770000001',
      'phoneCountry': 'YE',
      'currentPassword': 'secret',
    });
    expect(changed, 0);

    await tester.enterText(find.byKey(const Key('contact-code')), '000000');
    await tap(tester, submit);
    expect(find.textContaining('wrong or has expired'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('contact-code')), '١٢٣٤٥٦');
    await tap(tester, submit);
    expect(find.text('Saved.'), findsOneWidget);
    expect(changed, 1);
  });

  testWidgets('a wrong password and a taken address are said in words', (
    tester,
  ) async {
    var code = 'INVALID_CREDENTIALS';
    backend.overrides['/api/v1/me/email/change'] = (_) =>
        reply(code == 'INVALID_CREDENTIALS' ? 401 : 409, failure(code));
    await open(tester);
    await tap(tester, inside('profile-email', 'Change'));
    await tester.enterText(find.byKey(const Key('new-contact')), 'b@x.test');
    await tester.enterText(find.byKey(const Key('contact-password')), 'nope');
    await tap(tester, submit);
    expect(find.textContaining('was not accepted'), findsOneWidget);
    code = 'IDENTIFIER_UNAVAILABLE';
    await tap(tester, submit);
    expect(find.textContaining('used by another account'), findsOneWidget);
    expect(mobile.session.state, isA<SignedIn>());
  });

  testWidgets('an old sign-in is refreshed with the password just typed', (
    tester,
  ) async {
    var proved = false;
    backend.overrides['/api/v1/me/email/change'] = (_) => proved
        ? reply(202, ok({'challengeId': challenge}))
        : reply(403, {
            'success': false,
            'error': {
              'code': 'RECENT_AUTH_REQUIRED',
              'message': 'x',
              'details': [
                {'field': 'proof', 'issue': 'password'},
              ],
            },
            'meta': {'requestId': 'r'},
          });
    backend.overrides['/api/v1/auth/step-up'] = (r) {
      proved = (jsonDecode(r.data as String) as Map)['password'] == 'secret';
      return reply(200, ok({'status': 'ok'}));
    };
    await open(tester);
    await tap(tester, inside('profile-email', 'Change'));
    await tester.enterText(find.byKey(const Key('new-contact')), 'b@x.test');
    await tester.enterText(find.byKey(const Key('contact-password')), 'secret');
    await tap(tester, submit);
    expect(proved, isTrue);
    expect(find.byKey(const Key('contact-code')), findsOneWidget);
  });

  testWidgets('the present email is confirmed with a code alone', (
    tester,
  ) async {
    backend.overrides['/api/v1/me/email/verification'] = (_) =>
        reply(202, ok({'challengeId': challenge}));
    await open(tester);
    await tap(tester, find.byKey(const Key('confirm-contact')));
    expect(find.byKey(const Key('contact-password')), findsNothing);
    await tap(tester, submit);
    await tester.enterText(find.byKey(const Key('contact-code')), '123456');
    await tap(tester, submit);
    expect(changed, 1);
  });
}
