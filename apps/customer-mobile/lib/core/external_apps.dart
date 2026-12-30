import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

/// Opens the dialler with a number filled in; the customer presses call (the app places none).
/// Replaced in tests.
typedef Dialler = Future<bool> Function(String phone);

final diallerProvider = Provider<Dialler>(
  (ref) =>
      (phone) => launchUrl(
        Uri(scheme: 'tel', path: phone),
        mode: LaunchMode.externalApplication,
      ),
);

/// Opens the provider's payment page over the app, where closing it leads back to the order.
/// Replaced in tests.
typedef PaymentPageOpener = Future<bool> Function(Uri page);

final paymentPageProvider = Provider<PaymentPageOpener>(
  (ref) =>
      (page) => launchUrl(page, mode: LaunchMode.inAppBrowserView),
);
