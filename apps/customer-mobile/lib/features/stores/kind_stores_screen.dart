import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../home/home_screen.dart' show CartButton;
import '../shop_providers.dart';
import 'store_feed_view.dart';
import 'store_repository.dart';

/// The stores of one kind at the delivery address. The kind's name comes from what the home
/// read; a code without one is titled plainly.
class KindStoresScreen extends ConsumerWidget {
  const KindStoresScreen({super.key, required this.kind});

  final String kind;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final found = switch (ref.watch(browseProvider).value) {
      KindsHere(:final kinds) => kinds.where((k) => k.code == kind).firstOrNull,
      _ => null,
    };
    return Scaffold(
      appBar: AppBar(
        title: Text(
          found == null
              ? s.storesTitle
              : localizedName(s, found.name, found.nameAr),
        ),
      ),
      floatingActionButton: const CartButton(),
      body: StoreFeedView(
        kind: kind,
        onRefresh: () async {
          ref.invalidate(browseProvider);
        },
      ),
    );
  }
}
