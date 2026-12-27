import 'package:dio/dio.dart';
import 'package:dp_customer/features/home/home_banners.dart';
import 'package:dp_customer/features/home/home_screen.dart';
import 'package:dp_customer/features/stores/kind_stores_screen.dart';
import 'package:dp_customer/features/stores/store_screen.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-CONTENT-001: the market's banners on the home. In widget tests every network picture
/// fails, as it does without a connection, so each banner shows its words.
void main() {
  Map<String, Object?> banner(String id, {String? storeId, String? kind}) => {
    'id': id,
    'imageUrl': 'http://files.test/public/banners/$id.png',
    'altAr': 'عرض $id',
    'altEn': 'Offer $id',
    'link': storeId == null && kind == null
        ? null
        : {
            'type': storeId != null ? 'STORE' : 'STORE_TYPE',
            'storeId': storeId,
            'storeTypeCode': kind,
          },
  };

  Future<FakeBackend> open(
    WidgetTester tester, {
    List<Object?>? banners,
    ResponseBody Function()? answer,
    List<Object?>? kinds,
    Locale locale = const Locale('en'),
  }) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    backend.overrides['/api/v1/banners'] = (_) =>
        answer?.call() ?? reply(200, ok(banners ?? <Object?>[]));
    if (kinds != null) {
      backend.overrides['/api/v1/store-types'] = (_) => reply(200, ok(kinds));
    }
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: locale,
    );
    return backend;
  }

  final row = find.byKey(const Key('home-banners'));
  Finder item(String id) => find.byKey(Key('banner-$id'));

  testWidgets('asks for the banners at the delivery address', (tester) async {
    final backend = await open(tester, banners: [banner('a')]);

    final query = sent(backend, '/api/v1/banners').single.queryParameters;
    expect(query['lat'], 12.7797);
    expect(query['lng'], 45.0367);
    expect(row, findsOneWidget);
    expect(tester.getSize(item('a')).aspectRatio, closeTo(2, 0.01));
  });

  for (final (name, answer) in <(String, ResponseBody Function())>[
    ('there is none', () => reply(200, ok(<Object?>[]))),
    ('they cannot be read', () => reply(500, failure('INTERNAL_ERROR'))),
  ]) {
    testWidgets('takes no room when $name', (tester) async {
      await open(tester, answer: answer);

      expect(row, findsNothing);
      expect(find.byType(HomeScreen), findsOneWidget);
      expect(
        tester.getSize(find.byType(HomeBanners, skipOffstage: false)).height,
        0,
      );
      expect(tester.takeException(), isNull);
    });
  }

  for (final locale in const [Locale('ar'), Locale('en')]) {
    final code = locale.languageCode;

    testWidgets('$code: in the server order, read in the app language', (
      tester,
    ) async {
      final handle = tester.ensureSemantics();
      await open(
        tester,
        banners: [
          banner('a'),
          banner('b', kind: 'RESTAURANT'),
        ],
        locale: locale,
      );
      final words = code == 'ar' ? 'عرض' : 'Offer';

      final first = tester.getCenter(item('a')).dx;
      final second = tester.getCenter(item('b')).dx;
      // The first one is at the reading start.
      expect(first < second, code == 'en');
      expect(
        tester.getSemantics(item('a')),
        matchesSemantics(label: '$words a', isImage: true),
      );
      expect(
        tester.getSemantics(item('b')),
        matchesSemantics(
          label: '$words b',
          isImage: true,
          isButton: true,
          isFocusable: true,
          hasTapAction: true,
          hasFocusAction: true,
        ),
      );
      handle.dispose();
    });
  }

  for (final dark in [false, true]) {
    testWidgets('large text on a small phone, ${dark ? 'dark' : 'light'}', (
      tester,
    ) async {
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      tester.platformDispatcher.platformBrightnessTestValue = dark
          ? Brightness.dark
          : Brightness.light;
      tester.view.physicalSize = const Size(320, 568);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.platformDispatcher.clearAllTestValues);
      addTearDown(tester.view.reset);
      await open(
        tester,
        banners: [
          banner('a', storeId: ShopApi.storeId),
          banner('b'),
        ],
        locale: const Locale('ar'),
      );
      await tester.scrollUntilVisible(
        item('a'),
        100,
        scrollable: find.byType(Scrollable).first,
      );

      // Narrower than the screen, so the next one is seen at the edge.
      expect(tester.getSize(item('a')).width, closeTo((320 - 32) * 0.9, 0.1));
      expect(
        Theme.of(tester.element(item('a'))).brightness,
        dark ? Brightness.dark : Brightness.light,
      );
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('a banner that links nowhere does nothing when tapped', (
    tester,
  ) async {
    await open(tester, banners: [banner('a')]);
    await tester.tap(item('a'), warnIfMissed: false);
    await settle(tester);

    expect(find.byType(HomeScreen), findsOneWidget);
    expect(find.byType(StoreScreen), findsNothing);
  });

  testWidgets('opens its store', (tester) async {
    await open(tester, banners: [banner('a', storeId: ShopApi.storeId)]);
    await tester.tap(item('a'));
    await settle(tester);

    expect(
      tester.widget<StoreScreen>(find.byType(StoreScreen)).storeId,
      ShopApi.storeId,
    );
  });

  testWidgets('opens its kind of store', (tester) async {
    await open(tester, banners: [banner('a', kind: 'RESTAURANT')]);
    await tester.tap(item('a'));
    await settle(tester);

    expect(
      tester.widget<KindStoresScreen>(find.byType(KindStoresScreen)).kind,
      'RESTAURANT',
    );
  });

  testWidgets('move on by themselves until they are touched', (tester) async {
    await open(tester, banners: [banner('a'), banner('b')]);
    Finder on(int i) => find.byKey(Key('banner-dot-$i-on'));
    expect(on(0), findsOneWidget);

    await tester.pump(HomeBanners.stay);
    await tester.pump(const Duration(milliseconds: 10));
    await tester.pump(const Duration(seconds: 1));
    await tester.pump();
    expect(on(1), findsOneWidget);

    // A touch, even without a swipe: from now on the customer sets the pace.
    final finger = await tester.startGesture(tester.getCenter(item('b')));
    await finger.cancel();
    await tester.pump(const Duration(minutes: 1));
    await tester.pump(const Duration(seconds: 1));
    expect(on(1), findsOneWidget);
  });

  testWidgets('stay where they are when the phone asks for less motion', (
    tester,
  ) async {
    tester.platformDispatcher.accessibilityFeaturesTestValue =
        const FakeAccessibilityFeatures(disableAnimations: true);
    addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
    await open(tester, banners: [banner('a'), banner('b')]);
    final before = tester.getTopLeft(item('a'));
    await tester.pump(const Duration(minutes: 1));
    await tester.pump(const Duration(seconds: 1));

    expect(tester.getTopLeft(item('a')), before);
  });

  testWidgets('shows also where no store is listed yet', (tester) async {
    await open(tester, banners: [banner('a')], kinds: <Object?>[]);

    expect(item('a'), findsOneWidget);
    expect(find.text(en.noStores), findsOneWidget);
  });

  testWidgets('is asked again when the home is pulled to refresh', (
    tester,
  ) async {
    var banners = [banner('a')];
    final backend = await open(tester, answer: () => reply(200, ok(banners)));
    banners = [];
    await tester.fling(
      find.byKey(const Key('home-search')),
      const Offset(0, 500),
      1000,
    );
    await settle(tester);

    expect(sent(backend, '/api/v1/banners').length, 2);
    expect(row, findsNothing);
  });
}
