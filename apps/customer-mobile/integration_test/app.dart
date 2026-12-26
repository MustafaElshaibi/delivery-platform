// The customer app as `main` builds it, with only the device plugins replaced (Linux has no GPS
// and no keystore here), and the steps its journeys share.
import 'dart:async';

import 'package:dp_customer/app.dart';
import 'package:dp_customer/core/l10n/app_strings.dart';
import 'package:dp_customer/core/location/location_source.dart';
import 'package:dp_customer/core/providers.dart';
import 'package:dp_customer/features/shop_providers.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import '../../../packages/mobile-core/integration_support/harness.dart';

/// About 300 m from the seeded store.
class _FixedLocation implements LocationSource {
  @override
  Future<GeoPoint> current() async => const GeoPoint(12.7824, 45.0367);

  @override
  Future<GeoPoint?> currentIfAllowed() => current();
}

class _MemoryBrandingStore implements BrandingStore {
  String? _json;

  @override
  Future<String?> read() async => _json;

  @override
  Future<void> write(String json) async => _json = json;
}

/// What the runner seeded.
class Shop {
  Shop._(this.storeName, this.productName, this.optionName);

  /// A store another journey seeded, whose product has no options.
  Shop.plain(this.storeName, this.productName) : optionName = null;

  static Future<Shop> load(Control control) async {
    final seed = await control.call('seed');
    return Shop._(
      seed['storeName']! as String,
      seed['productName']! as String,
      seed['optionName']! as String,
    );
  }

  final String storeName;
  final String productName;
  final String? optionName;
}

class Customer {
  Customer(this.tester, {String language = 'en'})
    : locale = Locale(language),
      s = AppStrings.forLocale(Locale(language));

  final WidgetTester tester;
  final Locale locale;
  final AppStrings s;

  /// Starts the app. A [store] kept from an earlier start is a device that stayed signed in.
  Future<void> launch({TokenStore? store, DateTime Function()? now}) async {
    final api = MobileApi.create(
      ApiConfig.fromEnvironment(ClientApp.customer),
      store: store ?? MemoryTokenStore(),
      now: now,
    );
    unawaited(api.session.restore());
    await tester.pumpWidget(
      underTest(
        ProviderScope(
          key: UniqueKey(),
          overrides: [
            mobileApiProvider.overrideWithValue(api),
            brandingRepositoryProvider.overrideWithValue(
              BrandingRepository(http: api.http, store: _MemoryBrandingStore()),
            ),
            locationSourceProvider.overrideWithValue(_FixedLocation()),
          ],
          child: CustomerApp(locale: locale),
        ),
      ),
    );
  }

  Finder get phoneField => find.byKey(const Key('phone'));

  Future<void> signIn(String phone, String password) async {
    await type(tester, 'phone', phone);
    await type(tester, 'password', password);
    await tap(tester, find.widgetWithText(FilledButton, s.signIn));
    await waitFor(tester, find.byKey(const Key('open-account')));
  }

  /// A new account: register, then confirm the phone with the code from the "SMS".
  Future<void> register(Control control, String phone) async {
    await tap(tester, find.text(s.noAccount));
    await type(tester, 'name', 'Journey Customer');
    await type(tester, 'phone', phone);
    await type(tester, 'password', 'lantern mobile passphrase');
    await tap(tester, find.widgetWithText(FilledButton, s.register));
    await waitFor(tester, find.byKey(const Key('code')));
    final sent = await control.call('otp', {'phone': phone});
    await type(tester, 'code', sent['code']! as String);
    await tap(tester, find.widgetWithText(FilledButton, s.confirm));
    await waitFor(tester, find.byKey(const Key('open-account')));
  }

  Future<void> addAddress() async {
    await tap(tester, find.widgetWithText(FilledButton, s.addAddress));
    await tapKey(tester, 'locate');
    await waitFor(tester, find.text(s.locationCaptured));
    await type(tester, 'label', 'Home');
    // The fields the country asks for, when it asks.
    for (final name in ['region', 'city', 'district']) {
      if (find.byKey(Key(name)).evaluate().isNotEmpty) {
        await type(tester, name, 'Aden');
      }
    }
    await type(tester, 'details', 'Near the old market, blue door');
    await tap(tester, find.widgetWithText(FilledButton, s.saveAddress));
    // A reused test database has other markets over the same point: the app asks which.
    final home = find.text('${s.deliverTo}: Home');
    final choice = find.text('Aden (delivery e2e)');
    await waitFor(
      tester,
      find.byWidgetPredicate(
        (w) =>
            w is SimpleDialog ||
            (w is Text && w.data == '${s.deliverTo}: Home'),
      ),
    );
    if (home.evaluate().isEmpty) await tap(tester, choice);
    await waitFor(tester, find.text('${s.deliverTo}: Home'));
  }

  /// Browse, open the store, choose the option and put one in the cart.
  Future<void> fillCart(Shop shop) async {
    final store = find.text(shop.storeName);
    await waitFor(tester, find.byType(Card));
    await tester.scrollUntilVisible(
      store,
      200,
      scrollable: find.byType(Scrollable).first,
    );
    await tap(tester, store);
    await tap(tester, find.text(shop.productName));
    final option = shop.optionName;
    if (option != null) await tap(tester, find.text(option));
    await tapKey(tester, 'add-to-cart');
    await waitFor(tester, find.text(s.viewCart(1)));
  }

  /// From the store to the checkout review.
  Future<void> openCheckout() async {
    await tap(tester, find.text(s.viewCart(1)));
    await tapKey(tester, 'checkout');
    await waitFor(tester, find.widgetWithText(FilledButton, s.placeOrder));
    expect(find.text(s.payCash), findsOneWidget);
  }

  Future<void> placeOrder() =>
      tap(tester, find.widgetWithText(FilledButton, s.placeOrder));
}
