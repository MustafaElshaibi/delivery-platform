import 'package:dp_customer/features/home/home_screen.dart';
import 'package:dp_customer/features/stores/store_pictures.dart';
import 'package:dp_customer/features/stores/store_type_icon.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-MERCHANT-008: a store's logo and cover. In widget tests every network picture fails, as it
/// does without a connection.
void main() {
  const logo = 'http://files.test/public/store-logos/a.png';
  const cover = 'http://files.test/public/store-covers/b.png';

  Future<void> open(
    WidgetTester tester,
    Locale locale, {
    String? logoUrl,
    String? coverUrl,
  }) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    final store = {
      ...ShopApi.store(ShopApi.storeId),
      'logoUrl': logoUrl,
      'coverUrl': coverUrl,
    };
    backend.overrides['/api/v1/stores'] = (_) => reply(200, ok([store]));
    backend.overrides['/api/v1/stores/${ShopApi.storeId}'] = (_) =>
        reply(200, ok(store));
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: locale,
    );
    await tester.pumpAndSettle();
  }

  /// The decoded width of the picture inside [of], or null when there is none.
  int? decodedWidth(WidgetTester tester, Type of) {
    final image = tester.widget<Image>(
      find.descendant(of: find.byType(of), matching: find.byType(Image)).first,
    );
    return (image.image as ResizeImage).width;
  }

  for (final locale in const [Locale('ar'), Locale('en')]) {
    final code = locale.languageCode;

    testWidgets('$code: a card with a logo that fails keeps the icon and its '
        'height', (tester) async {
      await open(tester, locale);
      final plain = tester.getSize(find.byType(StoreCard));

      await tester.pumpWidget(const SizedBox());
      await open(tester, locale, logoUrl: logo);

      expect(find.byType(StoreTypeTile), findsOneWidget);
      expect(find.byIcon(Icons.restaurant_rounded), findsOneWidget);
      expect(tester.getSize(find.byType(StoreCard)), plain);
      expect(
        decodedWidth(tester, StoreLogo),
        (84 * tester.view.devicePixelRatio).round(),
      );
      expect(tester.takeException(), isNull);
    });

    testWidgets('$code: the store page has the cover with the logo, also when '
        'neither loads', (tester) async {
      await open(tester, locale, logoUrl: logo, coverUrl: cover);
      await tester.ensureVisible(find.byType(StoreCard));
      await tester.pump();
      await tester.tap(find.byType(StoreCard));
      await tester.pumpAndSettle();

      expect(find.byType(StoreCover), findsOneWidget);
      // Twice as wide as high, so nothing moves when it arrives.
      expect(
        tester.getSize(find.byType(StoreCover)).aspectRatio,
        closeTo(2, 0.01),
      );
      expect(find.byType(StoreLogo), findsOneWidget);
      expect(decodedWidth(tester, StoreCover), isPositive);
      // Decoration: nothing is announced for the pictures.
      for (final image in tester.widgetList<Image>(find.byType(Image))) {
        expect(image.excludeFromSemantics, isTrue);
      }
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('a logo without a cover sits on the store page', (tester) async {
    await open(tester, const Locale('en'), logoUrl: logo);
    await tester.ensureVisible(find.byType(StoreCard));
    await tester.pump();
    await tester.tap(find.byType(StoreCard));
    await tester.pumpAndSettle();

    expect(find.byType(StoreCover), findsNothing);
    expect(find.byType(StoreLogo), findsOneWidget);
  });

  testWidgets('without pictures the store page shows the kind', (tester) async {
    await open(tester, const Locale('en'));
    await tester.ensureVisible(find.byType(StoreCard));
    await tester.pump();
    await tester.tap(find.byType(StoreCard));
    await tester.pumpAndSettle();

    expect(find.byType(StoreCover), findsNothing);
    expect(find.byType(StoreTypeTile), findsOneWidget);
  });

  testWidgets('the picture replaces the icon once it has loaded', (
    tester,
  ) async {
    await open(tester, const Locale('en'), logoUrl: logo);
    final image = tester.widget<Image>(find.byType(Image));
    final context = tester.element(find.byType(Image));
    const picture = Placeholder();

    // On white, so a transparent logo reads in the dark theme.
    final shown = image.frameBuilder!(context, picture, 0, false);
    expect((shown as ColoredBox).child, same(picture));
    expect(
      image.frameBuilder!(context, picture, null, false),
      isA<StoreTypeTile>(),
    );
  });
}
