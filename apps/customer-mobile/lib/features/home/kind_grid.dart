import 'dart:math' as math;

import 'package:dp_api_client/dp_api_client.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/routing/gate.dart';
import '../stores/store_type_icon.dart';

/// The picture grid of store kinds: as many columns as fit with the user's text size.
class KindGrid extends StatelessWidget {
  const KindGrid({super.key, required this.kinds});

  final List<PublicStoreTypeDto> kinds;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final scaled = MediaQuery.textScalerOf(context).scale(14);
    final width = MediaQuery.sizeOf(context).width;
    return SliverPadding(
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
      sliver: SliverGrid.builder(
        gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
          crossAxisCount: math.max(2, math.min(6, width ~/ (scaled * 8))),
          // Room for the tile and a name on two lines.
          mainAxisExtent: 88 + scaled * 3.2,
          crossAxisSpacing: 4,
          mainAxisSpacing: 4,
        ),
        itemCount: kinds.length,
        itemBuilder: (context, i) {
          final kind = kinds[i];
          return Card(
            key: Key('kind-${kind.code}'),
            margin: EdgeInsets.zero,
            clipBehavior: Clip.antiAlias,
            child: Semantics(
              button: true,
              child: InkWell(
                onTap: () => context.push(Routes.kind(kind.code)),
                child: Padding(
                  padding: const EdgeInsets.all(8),
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      StoreTypeTile(iconKey: kind.icon.toJson(), size: 56),
                      const SizedBox(height: 6),
                      Text(
                        localizedName(s, kind.name, kind.nameAr),
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        textAlign: TextAlign.center,
                      ),
                    ],
                  ),
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}
