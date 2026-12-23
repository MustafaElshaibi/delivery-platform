import 'dart:math' as math;

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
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
    final style = Theme.of(context).textTheme.titleSmall;
    final scaled = MediaQuery.textScalerOf(context).scale(14);
    final width = MediaQuery.sizeOf(context).width;
    final fit = math.max(2, math.min(6, width ~/ (scaled * 8)));
    return SliverPadding(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
      sliver: SliverGrid.builder(
        gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
          // A few kinds share the whole width.
          crossAxisCount: math.min(fit, math.max(2, kinds.length)),
          // Room for the icon and a name on two lines.
          mainAxisExtent: 68 + scaled * 3.2,
          crossAxisSpacing: WasselSpace.s3,
          mainAxisSpacing: WasselSpace.s3,
        ),
        itemCount: kinds.length,
        itemBuilder: (context, i) {
          final kind = kinds[i];
          final iconKey = kind.icon.toJson();
          final palette = context.palette;
          return Semantics(
            button: true,
            child: Material(
              key: Key('kind-${kind.code}'),
              color: storeTypeColor(context, iconKey),
              borderRadius: BorderRadius.circular(WasselRadius.card),
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                onTap: () => context.push(Routes.kind(kind.code)),
                child: Padding(
                  padding: const EdgeInsets.all(WasselSpace.s3),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Icon(
                        storeTypeIcon(iconKey),
                        size: 32,
                        color: palette.onTile,
                      ),
                      Text(
                        localizedName(s, kind.name, kind.nameAr),
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: style?.copyWith(color: palette.onTile),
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
