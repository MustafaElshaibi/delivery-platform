import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../shop_providers.dart';
import 'favourite_strings.dart';

/// The heart that marks a store. It shows nothing until the server has said what is marked, so
/// it never claims the wrong state.
class FavouriteButton extends ConsumerStatefulWidget {
  const FavouriteButton({super.key, required this.storeId});

  final String storeId;

  @override
  ConsumerState<FavouriteButton> createState() => _FavouriteButtonState();
}

class _FavouriteButtonState extends ConsumerState<FavouriteButton> {
  bool _busy = false;

  Future<void> _set(bool marked) async {
    final s = AppStrings.of(context);
    final f = FavouriteStrings.of(context);
    final messenger = ScaffoldMessenger.of(context);
    setState(() => _busy = true);
    try {
      await ref
          .read(favouriteIdsProvider.notifier)
          .mark(widget.storeId, marked);
    } catch (error) {
      messenger.showSnackBar(
        SnackBar(
          content: Text(
            error is ServerRejection && error.code == 'FAVOURITES_FULL'
                ? f.full
                : failureMessage(error, s),
          ),
        ),
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ids = ref.watch(favouriteIdsProvider).value;
    if (ids == null) return const SizedBox.shrink();
    final f = FavouriteStrings.of(context);
    final marked = ids.contains(widget.storeId);
    return IconButton(
      key: const Key('favourite-toggle'),
      tooltip: marked ? f.remove : f.add,
      isSelected: marked,
      onPressed: _busy ? null : () => _set(!marked),
      icon: Burst(
        on: marked,
        child: PopOn(
          value: marked,
          child: Icon(
            marked ? Icons.favorite_rounded : Icons.favorite_border_rounded,
          ),
        ),
      ),
    );
  }
}
