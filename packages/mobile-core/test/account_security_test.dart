import 'package:dp_mobile_core/account.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

Map<String, Object?> _session(String id, {bool current = false}) => {
  'id': id,
  'clientType': 'CUSTOMER_APP',
  'createdAt': '2026-12-01T08:00:00.000Z',
  'lastRefreshedAt': '2026-12-20T09:00:00.000Z',
  'userAgent': 'dp-app (Android)',
  'current': current,
};

const _present = '0b7c8a52-4d5e-4f60-8a71-000000000001';
const _other = '0b7c8a52-4d5e-4f60-8a71-000000000002';

void main() {
  late FakeBackend backend;
  late MobileApi mobile;

  setUp(() async {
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
    backend.overrides['/api/v1/me/sessions'] = (_) =>
        reply(200, ok([_session(_present, current: true), _session(_other)]));
  });

  Future<void> open(WidgetTester tester) async {
    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('en'),
        home: SecurityScreen(repository: SecurityRepository(mobile)),
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> change(WidgetTester tester, String repeat) async {
    await tester.enterText(
      find.byKey(const Key('current-password')),
      'the current passphrase',
    );
    await tester.enterText(
      find.byKey(const Key('new-password')),
      'a new long passphrase',
    );
    await tester.enterText(find.byKey(const Key('repeat-password')), repeat);
    await tester.tap(find.byKey(const Key('change-password')));
    await tester.pumpAndSettle();
  }

  int posts() =>
      backend.requests.where((r) => r.path == '/api/v1/me/password').length;

  test('names a platform, never a device', () {
    expect(platformOf('dp-app (iOS)'), 'iOS');
    expect(platformOf('Mozilla/5.0 (Linux; Android 15; Pixel 9)'), 'Android');
    expect(platformOf('node'), isNull);
    expect(platformOf(null), isNull);
  });

  testWidgets('a wrong current password is sent once and keeps the session', (
    tester,
  ) async {
    backend.overrides['/api/v1/me/password'] = (_) =>
        reply(401, failure('INVALID_CREDENTIALS'));
    await open(tester);
    await change(tester, 'a new long passphrase');

    expect(find.textContaining('not accepted'), findsOneWidget);
    expect(posts(), 1);
    expect(backend.refreshCalls, 0);
    expect(mobile.session.state, isA<SignedIn>());
  });

  testWidgets('a repeat that differs is not sent', (tester) async {
    await open(tester);
    await change(tester, 'something else entirely');

    expect(find.text('The two passwords do not match.'), findsOneWidget);
    expect(posts(), 0);
  });

  testWidgets('a change clears the fields and says others were signed out', (
    tester,
  ) async {
    backend.overrides['/api/v1/me/password'] = (_) =>
        reply(200, ok({'status': 'ok'}));
    await open(tester);
    await change(tester, 'a new long passphrase');

    expect(find.textContaining('Password changed.'), findsOneWidget);
    expect(find.text('a new long passphrase'), findsNothing);
  });

  testWidgets('lists the devices and ends the others only', (tester) async {
    backend.overrides['/api/v1/me/sessions/$_other'] = (_) =>
        reply(200, ok({'status': 'ok'}));
    await open(tester);

    expect(find.text('Customer app · Android'), findsNWidgets(2));
    expect(find.text('This device'), findsOneWidget);
    await tester.ensureVisible(find.byKey(const Key('end-other-sessions')));
    await tester.tap(find.byKey(const Key('end-other-sessions')));
    await tester.pumpAndSettle();

    final ended = backend.requests.where((r) => r.method == 'DELETE');
    expect(ended.map((r) => r.path), ['/api/v1/me/sessions/$_other']);
  });

  testWidgets(
    'ending a session asks for the password again when the proof is old',
    (tester) async {
      var proved = false;
      backend.overrides['/api/v1/me/sessions/$_other'] = (_) => proved
          ? reply(200, ok({'status': 'ok'}))
          : reply(
              403,
              failure(
                'RECENT_AUTH_REQUIRED',
                details: [
                  {'field': 'stepUp', 'issue': 'password'},
                ],
              ),
            );
      var attempts = 0;
      backend.overrides['/api/v1/auth/step-up'] = (_) {
        if (attempts++ == 0) return reply(422, failure('STEP_UP_FAILED'));
        proved = true;
        return reply(200, ok({'status': 'ok'}));
      };
      await open(tester);
      await tester.ensureVisible(find.byKey(const Key('end-other-sessions')));
      await tester.tap(find.byKey(const Key('end-other-sessions')));
      await tester.pumpAndSettle();

      await tester.enterText(find.byKey(const Key('proof')), 'a wrong one');
      await tester.tap(find.byKey(const Key('confirm-proof')));
      await tester.pumpAndSettle();
      expect(find.text('That did not match.'), findsOneWidget);

      await tester.enterText(
        find.byKey(const Key('proof')),
        'the current passphrase',
      );
      await tester.tap(find.byKey(const Key('confirm-proof')));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('proof')), findsNothing);
      final ended = backend.requests.where((r) => r.method == 'DELETE');
      expect(ended, hasLength(2));
    },
  );
}
