import 'dart:convert';

import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';

/// T-GEO-009: the selected country travels with the number, which is sent as typed.
void main() {
  testWidgets('sign-in sends the chosen country and the national number', (
    tester,
  ) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    Object? sentBody;
    backend.overrides['/api/v1/phone-countries'] = (_) => reply(
      200,
      ok([
        {
          'code': 'SA',
          'dialCode': '966',
          'nameEn': 'Saudi Arabia',
          'nameAr': 'السعودية',
        },
        {'code': 'YE', 'dialCode': '967', 'nameEn': 'Yemen', 'nameAr': 'اليمن'},
      ]),
    );
    backend.overrides['/api/v1/auth/login'] = (r) {
      sentBody = jsonDecode(r.data as String);
      return reply(401, failure('INVALID_CREDENTIALS'));
    };
    await launch(tester, backend: backend);

    await tapKey(tester, 'phone-country');
    await tester.enterText(find.byKey(const Key('country-search')), '966');
    await tester.pumpAndSettle();
    expect(find.text('اليمن'), findsNothing);
    await tapText(tester, 'السعودية');
    expect(find.text('SA +966'), findsOneWidget);

    await tester.enterText(find.byKey(const Key('phone')), '050 123 4567');
    await tester.enterText(find.byKey(const Key('password')), 'a passphrase!');
    await tapText(tester, ar.signIn);

    expect(sentBody, containsPair('identifier', '0501234567'));
    expect(sentBody, containsPair('phoneCountry', 'SA'));
  });
}
