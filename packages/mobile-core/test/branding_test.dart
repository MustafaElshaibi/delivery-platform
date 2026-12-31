import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';

/// The API's `GET /branding` answer for a customised platform.
Map<String, Object?> customJson({String version = 'v2'}) => {
  'version': version,
  'name': {'ar': 'سهل', 'en': 'Sahl'},
  'apps': {
    'customer': {'ar': 'سهل', 'en': 'Sahl'},
    'courier': {'ar': 'مندوب سهل', 'en': 'Sahl Courier'},
    'merchant': {'ar': 'سهل للتجار', 'en': 'Sahl Merchant'},
    'admin': {'ar': 'إدارة سهل', 'en': 'Sahl Admin'},
  },
  'description': {'ar': null, 'en': null},
  'colors': {'primary': '#112233', 'secondary': '#445566', 'accent': '#778899'},
  'defaultTheme': 'light',
  'assets': {
    'logoLight': 'https://cdn.example/l.png',
    'logoDark': null,
    'favicon': null,
  },
  'support': {'phone': '+967700000000', 'email': null},
  'links': {},
  'companyLegalName': null,
};

void main() {
  test('colours nobody chose count as Wassel\'s own, the first ones too', () {
    Branding of(String primary, String accent) => Branding.fromJson(
      customJson()
        ..['colors'] = {
          'primary': primary,
          'secondary': '#000000',
          'accent': accent,
        },
    )!;
    for (final b in [Branding.wassel, of('#0F766E', '#F59E0B')]) {
      expect((b.primaryIsWassel, b.accentIsWassel), (true, true));
    }
    final chosen = of('#112233', '#778899');
    expect((chosen.primaryIsWassel, chosen.accentIsWassel), (false, false));
  });

  group('Branding.fromJson', () {
    test('reads names, colours and logos', () {
      final b = Branding.fromJson(customJson())!;
      expect(b.appName(ClientApp.customer).of('en'), 'Sahl');
      expect(b.appName(ClientApp.courier).of('ar'), 'مندوب سهل');
      expect(b.primary, 0xFF112233);
      expect(b.logoLight, Uri.parse('https://cdn.example/l.png'));
      expect(b.supportPhone, '+967700000000');
    });

    test('refuses answers without names or with malformed colours', () {
      final noName = customJson()..['name'] = {'ar': '', 'en': 'x'};
      final badColor = customJson()
        ..['colors'] = {
          'primary': 'teal',
          'secondary': '#000000',
          'accent': '#000000',
        };
      final noCourier = customJson()
        ..['apps'] = {
          'customer': {'ar': 'a', 'en': 'b'},
        };
      expect(Branding.fromJson(noName), isNull);
      expect(Branding.fromJson(badColor), isNull);
      expect(Branding.fromJson(noCourier), isNull);
      expect(Branding.fromJson('nope'), isNull);
    });

    test('drops logos that are not http(s)', () {
      final json = customJson()
        ..['assets'] = {
          'logoLight': 'file:///etc/passwd',
          'logoDark': 'javascript:x',
        };
      final b = Branding.fromJson(json)!;
      expect(b.logoLight, isNull);
      expect(b.logoDark, isNull);
    });

    test('a cached copy reads back equal', () {
      final b = Branding.fromJson(customJson())!;
      expect(Branding.fromJson(jsonDecode(jsonEncode(b.toJson()))), b);
      expect(
        Branding.fromJson(jsonDecode(jsonEncode(Branding.wassel.toJson()))),
        Branding.wassel,
      );
    });
  });

  group('BrandingRepository', () {
    late FakeBackend backend;
    late Dio http;
    setUp(() {
      backend = FakeBackend();
      http = Dio(BaseOptions(baseUrl: 'https://api.example'))
        ..httpClientAdapter = backend;
    });

    test(
      'starts from the bundled Wassel identity with nothing cached',
      () async {
        final repo = BrandingRepository(
          http: http,
          store: MemoryBrandingStore(),
        );
        expect(await repo.cached(), Branding.wassel);
      },
    );

    test('an unreadable cache falls back to Wassel', () async {
      final repo = BrandingRepository(
        http: http,
        store: MemoryBrandingStore('{not json'),
      );
      expect(await repo.cached(), Branding.wassel);
    });

    test(
      'refresh stores the new branding; the next launch starts from it',
      () async {
        backend.overrides['/api/v1/branding'] = (_) => reply(
          200,
          ok(customJson()),
          headers: {
            'etag': ['"v2"'],
          },
        );
        final store = MemoryBrandingStore();
        final fresh = await BrandingRepository(
          http: http,
          store: store,
        ).refresh();
        expect(fresh?.name.en, 'Sahl');
        final nextLaunch = BrandingRepository(http: http, store: store);
        expect((await nextLaunch.cached()).name.en, 'Sahl');
      },
    );

    test('revalidates with the ETag; 304 means unchanged', () async {
      var calls = 0;
      backend.overrides['/api/v1/branding'] = (options) {
        calls++;
        if (options.headers['If-None-Match'] == '"v2"') {
          return ResponseBody.fromString('', 304);
        }
        return reply(
          200,
          ok(customJson()),
          headers: {
            'etag': ['"v2"'],
          },
        );
      };
      final repo = BrandingRepository(http: http, store: MemoryBrandingStore());
      expect(await repo.refresh(), isNotNull);
      expect(await repo.refresh(), isNull);
      expect(calls, 2);
    });

    test(
      'offline, a server error or a bad answer keep what the app shows',
      () async {
        final store = MemoryBrandingStore(jsonEncode(customJson()));
        final repo = BrandingRepository(http: http, store: store);
        backend.overrides['/api/v1/branding'] = (_) =>
            reply(500, failure('INTERNAL'));
        expect(await repo.refresh(), isNull);
        backend.overrides['/api/v1/branding'] = (_) =>
            reply(200, ok({'version': 'x'}));
        expect(await repo.refresh(), isNull);
        backend.overrides['/api/v1/branding'] = (options) =>
            throw DioException.connectionError(
              requestOptions: options,
              reason: 'offline',
            );
        expect(await repo.refresh(), isNull);
        expect(
          (await repo.cached()).name.en,
          'Sahl',
        ); // the cache was not overwritten
      },
    );
  });
}
