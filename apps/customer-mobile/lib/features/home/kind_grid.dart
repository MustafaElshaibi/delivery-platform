import 'dart:math' as math;

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/routing/gate.dart';
import '../shop_providers.dart';
import '../stores/kind_art.dart';
import '../stores/store_type_icon.dart';
import 'home_strings.dart';

/// The picture grid of store kinds: as many columns as fit with the user's text size.
class KindGrid extends ConsumerWidget {
  const KindGrid({super.key, required this.kinds});

  final List<PublicStoreTypeDto> kinds;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // Kinds of the open stores that have an offer now.
    final withOffer = {
      for (final o
          in ref.watch(offersProvider).value ?? const <StoreWithOfferDto>[])
        if (o.store.openNow.open) o.store.type.code,
    };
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
          mainAxisExtent: 92 + scaled * 3.2,
          crossAxisSpacing: WasselSpace.s3,
          mainAxisSpacing: WasselSpace.s3,
        ),
        itemCount: kinds.length,
        itemBuilder: (context, i) {
          final kind = kinds[i];
          final iconKey = kind.icon.toJson();
          final palette = context.palette;
          return Appear(
            index: i,
            child: Semantics(
              button: true,
              child: Material(
                key: Key('kind-${kind.code}'),
                color: storeTypeColor(context, iconKey),
                borderRadius: BorderRadius.circular(WasselRadius.card),
                clipBehavior: Clip.antiAlias,
                child: InkWell(
                  onTap: () => context.push(Routes.kind(kind.code)),
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      Padding(
                        padding: const EdgeInsets.all(WasselSpace.s3),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            KindArt(iconKey: iconKey, size: 56),
                            _WholeWords(
                              localizedName(s, kind.name, kind.nameAr),
                              style: style!.copyWith(color: palette.onTile),
                            ),
                          ],
                        ),
                      ),
                      if (withOffer.contains(kind.code))
                        const PositionedDirectional(
                          top: 0,
                          end: 0,
                          child: _OffersBadge(),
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

/// A name on up to two lines, a little smaller where a long word would break in the middle.
class _WholeWords extends StatelessWidget {
  const _WholeWords(this.text, {required this.style});

  final String text;
  final TextStyle style;

  /// It never gets smaller than this part of its size.
  static const _least = 0.8;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, box) {
      final painter = TextPainter(
        textDirection: Directionality.of(context),
        textScaler: MediaQuery.textScalerOf(context),
      );
      var widest = 0.0;
      for (final word in text.split(' ')) {
        painter
          ..text = TextSpan(text: word, style: style)
          ..layout();
        widest = math.max(widest, painter.width);
      }
      painter.dispose();
      // A hair of room, so that rounding does not break it after all.
      final fit = widest == 0 ? 1.0 : (box.maxWidth - 0.5) / widest;
      return Text(
        text,
        maxLines: 2,
        overflow: TextOverflow.ellipsis,
        style: fit >= 1
            ? style
            : style.copyWith(fontSize: style.fontSize! * math.max(_least, fit)),
      );
    },
  );
}

class _OffersBadge extends StatelessWidget {
  const _OffersBadge();

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return DecoratedBox(
      decoration: BoxDecoration(
        color: palette.accent,
        // In the corner of the tile.
        borderRadius: const BorderRadiusDirectional.only(
          bottomStart: Radius.circular(WasselRadius.sm),
        ),
      ),
      child: Padding(
        padding: const EdgeInsetsDirectional.fromSTEB(8, 3, 10, 3),
        child: Text(
          HomeStrings.of(context).offers,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: Theme.of(context).textTheme.labelSmall
              ?.copyWith(color: palette.onAccent, fontWeight: FontWeight.w600),
        ),
      ),
    );
  }
}
