import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';

/// Picks 1 to 5 stars. Each star is its own button, so it is reached with Tab or the arrow keys,
/// pressed with Enter or Space, and read out as "n of 5 stars" with the chosen one selected.
/// The row follows the reading direction: the first star is on the right in Arabic.
class StarRatingInput extends StatelessWidget {
  const StarRatingInput({
    super.key,
    required this.label,
    required this.value,
    required this.onChanged,
    required this.keyPrefix,
  });

  final String label;

  /// 0 while nothing is chosen.
  final int value;
  final ValueChanged<int>? onChanged;
  final String keyPrefix;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final scheme = Theme.of(context).colorScheme;
    return Semantics(
      container: true,
      explicitChildNodes: true,
      label: label,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          ExcludeSemantics(child: Text(label)),
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              for (var n = 1; n <= 5; n++)
                Semantics(
                  selected: value == n,
                  inMutuallyExclusiveGroup: true,
                  child: IconButton(
                    key: Key('$keyPrefix-$n'),
                    // The tooltip is also the button's name for screen readers.
                    tooltip: s.starsOf(n),
                    onPressed: onChanged == null ? null : () => onChanged!(n),
                    icon: Icon(
                      n <= value ? Icons.star : Icons.star_border,
                      color: n <= value ? scheme.primary : scheme.outline,
                    ),
                  ),
                ),
            ],
          ),
        ],
      ),
    );
  }
}
