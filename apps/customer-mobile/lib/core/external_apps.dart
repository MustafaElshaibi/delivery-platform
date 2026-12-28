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
