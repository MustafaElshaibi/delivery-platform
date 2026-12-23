import 'package:dp_api_client/dp_api_client.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';

/// A branch's public average and review count, as the server computed them. Nothing below the
/// server's minimum number of reviews (the rating is then null).
class RatingLabel extends StatelessWidget {
  const RatingLabel({super.key, required this.rating});

  final PublicStoreDtoRating rating;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final count = rating.count.toInt();
    return Semantics(
      label: s.ratingSummary(rating.average, count),
      child: ExcludeSemantics(
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              Icons.star_rounded,
              size: 18,
              color: Theme.of(context).colorScheme.primary,
            ),
            const SizedBox(width: 4),
            Flexible(
              child: Text(
                '${rating.average} ($count)',
                textDirection: TextDirection.ltr,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
