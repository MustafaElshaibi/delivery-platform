import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';
import '../shop_providers.dart';

/// Texts of a store's reviews (T-MOBILE-014).
class ReviewListStrings {
  const ReviewListStrings._({
    required this.open,
    required this.title,
    required this.noComments,
    required this.failed,
  });

  final String open;
  final String title;
  final String noComments;
  final String failed;

  static ReviewListStrings of(BuildContext context) =>
      Localizations.localeOf(context).languageCode == 'en' ? en : ar;

  static const ar = ReviewListStrings._(
    open: 'اقرأ التقييمات',
    title: 'آراء الزبائن',
    noComments: 'لا تعليقات مكتوبة لعرضها.',
    failed: 'تعذّر تحميل التقييمات.',
  );

  static const en = ReviewListStrings._(
    open: 'Read the reviews',
    title: 'What customers say',
    noComments: 'There are no written comments to show.',
    failed: 'The reviews could not be loaded.',
  );
}

/// The rating of a store with its newest comments. The server decides whether comments are
/// shown at all, and never says who wrote them.
final storeReviewsProvider = FutureProvider.autoDispose
    .family<PublicReviewsDto, String>((ref, storeId) async {
      final api = ref.watch(mobileApiProvider).api;
      return (await callApi(
        () => api.stores.publicReviewsGet(storeId: storeId),
      )).data;
    }, retry: noRetry);

final _arabic = RegExp(r'[\u0600-\u06FF]');

Future<void> showStoreReviews(BuildContext context, String storeId) =>
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _ReviewsSheet(storeId: storeId),
    );

class _ReviewsSheet extends ConsumerWidget {
  const _ReviewsSheet({required this.storeId});

  final String storeId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final t = ReviewListStrings.of(context);
    final theme = Theme.of(context);
    final reviews = ref.watch(storeReviewsProvider(storeId));
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.8,
        ),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(24, 0, 24, 24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Semantics(
                header: true,
                child: Text(t.title, style: theme.textTheme.titleLarge),
              ),
              const SizedBox(height: WasselSpace.s4),
              ...switch (reviews) {
                AsyncData(:final value) => _content(context, value),
                AsyncError() => [
                  Text(t.failed),
                  const SizedBox(height: WasselSpace.s4),
                  FilledButton(
                    onPressed: () =>
                        ref.invalidate(storeReviewsProvider(storeId)),
                    child: Text(AppStrings.of(context).retry),
                  ),
                ],
                _ => const [
                  Skeleton(
                    child: Column(
                      children: [
                        SkeletonBox(height: 56),
                        SizedBox(height: 16),
                        SkeletonBox(height: 72),
                        SizedBox(height: 12),
                        SkeletonBox(height: 72),
                      ],
                    ),
                  ),
                ],
              },
            ],
          ),
        ),
      ),
    );
  }

  List<Widget> _content(BuildContext context, PublicReviewsDto reviews) {
    final theme = Theme.of(context);
    final rating = reviews.rating;
    return [
      if (rating != null) ...[
        _Average(average: rating.average, count: rating.count.toInt()),
        const SizedBox(height: WasselSpace.s4),
      ],
      if (reviews.comments.isEmpty)
        Text(ReviewListStrings.of(context).noComments),
      for (final (i, c) in reviews.comments.indexed)
        Appear(
          index: i,
          child: Padding(
            padding: const EdgeInsets.only(bottom: WasselSpace.s3),
            child: Panel(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    c.comment,
                    // A comment reads in its own direction, whatever the app's language.
                    textDirection: _arabic.hasMatch(c.comment)
                        ? TextDirection.rtl
                        : TextDirection.ltr,
                    style: theme.textTheme.bodyLarge,
                  ),
                  const SizedBox(height: WasselSpace.s1),
                  Text(
                    toAsciiDigits(
                      MaterialLocalizations.of(context)
                          .formatShortDate(DateTime.parse(c.date)),
                    ),
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
    ];
  }
}

/// The average as a number and as stars that fill up to it.
class _Average extends StatelessWidget {
  const _Average({required this.average, required this.count});

  final String average;
  final int count;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final value = double.tryParse(average) ?? 0;
    Widget stars(IconData icon, Color color) => Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        for (var i = 0; i < 5; i++) Icon(icon, size: 28, color: color),
      ],
    );
    return Semantics(
      label: AppStrings.of(context).ratingSummary(average, count),
      child: ExcludeSemantics(
        child: Wrap(
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: WasselSpace.s3,
          children: [
            Text(average, style: theme.textTheme.displaySmall),
            Stack(
              children: [
                stars(Icons.star_rounded, context.palette.sunken),
                TweenAnimationBuilder<double>(
                  tween: Tween(
                    begin: motionAllowed(context) ? 0 : value / 5,
                    end: value / 5,
                  ),
                  duration: motionAllowed(context)
                      ? const Duration(milliseconds: 700)
                      : Duration.zero,
                  curve: Curves.easeOutCubic,
                  builder: (context, filled, child) => ClipRect(
                    child: Align(
                      alignment: AlignmentDirectional.centerStart,
                      widthFactor: filled.clamp(0.0, 1.0),
                      child: child,
                    ),
                  ),
                  child: stars(Icons.star_rounded, theme.colorScheme.primary),
                ),
              ],
            ),
            Text('($count)', textDirection: TextDirection.ltr),
          ],
        ),
      ),
    );
  }
}
