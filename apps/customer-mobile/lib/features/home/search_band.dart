import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/routing/gate.dart';
import '../search/search_screen.dart' show searchFocusProvider;
import 'home_strings.dart';

/// The lower part of the home's header, which scrolls away: what looks like the search box and
/// opens the search tab, over the road of the logo. The hint takes turns between what can be
/// searched here.
class SearchBand extends ConsumerWidget {
  const SearchBand({super.key, required this.kinds});

  final List<PublicStoreTypeDto> kinds;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final h = HomeStrings.of(context);
    final theme = Theme.of(context);
    final palette = context.palette;
    final muted = theme.colorScheme.onSurfaceVariant;
    Widget hint(String text) => Text(
      text,
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: theme.textTheme.bodyLarge?.copyWith(color: muted),
    );
    return Material(
      color: palette.header,
      borderRadius: const BorderRadius.vertical(
        bottom: Radius.circular(WasselRadius.sheet),
      ),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
        child: Column(
          children: [
            Semantics(
              button: true,
              child: Material(
                color: theme.colorScheme.surface,
                shape: const StadiumBorder(),
                clipBehavior: Clip.antiAlias,
                child: InkWell(
                  key: const Key('home-search'),
                  onTap: () {
                    ref.read(searchFocusProvider).requestFocus();
                    context.go(Routes.search);
                  },
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: WasselSpace.s4,
                      vertical: WasselSpace.s3,
                    ),
                    child: Row(
                      children: [
                        Icon(
                          Icons.search_rounded,
                          color: theme.colorScheme.primary,
                        ),
                        const SizedBox(width: WasselSpace.s3),
                        Expanded(
                          child: Rotating(
                            semanticLabel: s.searchHint,
                            children: [
                              hint(s.searchHint),
                              for (final k in kinds.take(5))
                                hint(
                                  h.searchFor(
                                    localizedName(s, k.name, k.nameAr),
                                  ),
                                ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
            const SizedBox(height: WasselSpace.s2),
            RoadRide(color: palette.onHeader),
          ],
        ),
      ),
    );
  }
}
