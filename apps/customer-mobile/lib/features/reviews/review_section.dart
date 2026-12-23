import 'package:dp_api_client/dp_api_client.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../shared/widgets/async_view.dart';
import '../../shared/widgets/form_parts.dart';
import '../shop_providers.dart';
import 'star_input.dart';

final reviewStateProvider = FutureProvider.autoDispose
    .family<OwnReviewStateDto, String>(
      (ref, orderId) => ref.watch(reviewRepositoryProvider).state(orderId),
      retry: noRetry,
    );

/// The server counts a comment in code points.
const _commentMax = 1000;

/// Characters the server refuses: controls other than the line feed, and direction overrides.
final _forbidden = RegExp(
  r'[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]',
);

/// Keeps a comment within what the server accepts while it is typed or pasted.
class CommentFormatter extends TextInputFormatter {
  @override
  TextEditingValue formatEditUpdate(
    TextEditingValue oldValue,
    TextEditingValue newValue,
  ) {
    final cleaned = newValue.text
        .replaceAll('\r\n', '\n')
        .replaceAll('\t', ' ')
        .replaceAll(_forbidden, '');
    if (cleaned.runes.length > _commentMax) return oldValue;
    if (cleaned == newValue.text) return newValue;
    return TextEditingValue(
      text: cleaned,
      selection: TextSelection.collapsed(offset: cleaned.length),
    );
  }
}

/// On a delivered order: the customer's review, or the way to write one. Shown only when the
/// order says there is one or one may be written.
class OrderReviewSection extends ConsumerWidget {
  const OrderReviewSection({
    super.key,
    required this.orderId,
    required this.storeId,
  });

  final String orderId;
  final String storeId;

  Future<void> _write(
    BuildContext context,
    WidgetRef ref,
    OwnReviewStateDto state,
  ) async {
    final s = AppStrings.of(context);
    final messenger = ScaffoldMessenger.of(context);
    // The container outlives this widget, should the order screen rebuild meanwhile.
    final providers = ProviderScope.containerOf(context, listen: false);
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => ReviewSheet(state: state),
    );
    if (saved != true) return;
    // The branch's average may have changed.
    providers
      ..invalidate(storeProvider(storeId))
      ..invalidate(browseProvider)
      ..invalidate(storeFeedProvider);
    messenger.showSnackBar(SnackBar(content: Text(s.reviewThanks)));
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final value = ref.watch(reviewStateProvider(orderId));
    final state = value.value;
    if (state == null) {
      final error = value.error;
      if (error == null) return const SizedBox.shrink();
      return ErrorPanel(
        error: error,
        onRetry: () => ref.invalidate(reviewStateProvider(orderId)),
      );
    }
    final review = state.review;
    if (review == null && !state.canReview) return const SizedBox.shrink();
    final loc = MaterialLocalizations.of(context);
    String when(DateTime at) {
      final local = at.toLocal();
      return '${loc.formatShortMonthDay(local)} ${loc.formatTimeOfDay(TimeOfDay.fromDateTime(local))}';
    }

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              review == null ? s.reviewTitle : s.yourReview,
              style: Theme.of(context).textTheme.titleMedium,
            ),
            const SizedBox(height: 8),
            if (review != null) ...[
              Text('${s.storeRatingLabel}: ${s.starsOf(review.storeRating)}'),
              if (review.courierRating != null)
                Text(
                  '${s.courierRatingLabel}: ${s.starsOf(review.courierRating!)}',
                ),
              if (review.comment != null) Text(review.comment!),
              const SizedBox(height: 8),
              if (review.hidden)
                Text(s.reviewHidden)
              else if (state.canEdit) ...[
                Text(s.reviewEditUntil(when(review.editableUntil))),
                OutlinedButton(
                  key: const Key('edit-review'),
                  onPressed: () => _write(context, ref, state),
                  child: Text(s.editReview),
                ),
              ],
            ] else
              FilledButton(
                key: const Key('rate-order'),
                onPressed: () => _write(context, ref, state),
                child: Text(s.rateOrder),
              ),
          ],
        ),
      ),
    );
  }
}

/// The review form: store stars (required), courier stars when a courier delivered the order,
/// and an optional comment. Pops with true once the server has the review.
class ReviewSheet extends ConsumerStatefulWidget {
  const ReviewSheet({super.key, required this.state});

  final OwnReviewStateDto state;

  @override
  ConsumerState<ReviewSheet> createState() => _ReviewSheetState();
}

class _ReviewSheetState extends ConsumerState<ReviewSheet> {
  late int _store = widget.state.review?.storeRating ?? 0;
  late int _courier = widget.state.review?.courierRating ?? 0;
  late final _comment = TextEditingController(
    text: widget.state.review?.comment ?? '',
  );
  bool _busy = false;
  String? _error;

  // One Idempotency-Key per content: a retry after a lost response sends the same pair.
  String? _key;
  (int, int, String)? _keyContent;

  @override
  void dispose() {
    _comment.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final s = AppStrings.of(context);
    if (_store == 0) {
      setState(() => _error = s.pickStoreRating);
      return;
    }
    final comment = _comment.text.trim();
    final content = (_store, _courier, comment);
    if (content != _keyContent) {
      _keyContent = content;
      _key = newRequestId();
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    final orderId = widget.state.orderId;
    // The review is saved, or refused, even if the sheet is gone: the order must show it.
    final providers = ProviderScope.containerOf(context, listen: false);
    try {
      await ref
          .read(reviewRepositoryProvider)
          .save(
            orderId: orderId,
            idempotencyKey: _key!,
            storeRating: _store,
            courierRating: _courier == 0 ? null : _courier,
            comment: comment.isEmpty ? null : comment,
          );
      providers.invalidate(reviewStateProvider(orderId));
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } catch (error) {
      // A refusal can mean the window closed meanwhile: the order screen reads the state again.
      if (toApiFailure(error) is ServerRejection) {
        providers.invalidate(reviewStateProvider(orderId));
      }
      if (!mounted) return;
      setState(() => _error = failureMessage(error, s));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    return SafeArea(
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(
          16,
          0,
          16,
          16 + MediaQuery.viewInsetsOf(context).bottom,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(s.reviewTitle, style: Theme.of(context).textTheme.titleLarge),
            const SizedBox(height: 12),
            StarRatingInput(
              label: s.storeRatingLabel,
              keyPrefix: 'store-star',
              value: _store,
              onChanged: _busy ? null : (n) => setState(() => _store = n),
            ),
            if (widget.state.canRateCourier) ...[
              const SizedBox(height: 8),
              StarRatingInput(
                label: s.courierRatingLabel,
                keyPrefix: 'courier-star',
                value: _courier,
                onChanged: _busy ? null : (n) => setState(() => _courier = n),
              ),
              if (_courier != 0)
                Align(
                  alignment: AlignmentDirectional.centerStart,
                  child: TextButton(
                    key: const Key('clear-courier-rating'),
                    onPressed: _busy
                        ? null
                        : () => setState(() => _courier = 0),
                    child: Text(s.clearCourierRating),
                  ),
                ),
            ],
            const SizedBox(height: 8),
            TextField(
              key: const Key('review-comment'),
              controller: _comment,
              minLines: 2,
              maxLines: 5,
              inputFormatters: [CommentFormatter()],
              decoration: InputDecoration(labelText: s.commentLabel),
            ),
            const SizedBox(height: 8),
            Text(s.reviewPrivacy, style: Theme.of(context).textTheme.bodySmall),
            const SizedBox(height: 12),
            ErrorText(_error),
            FilledButton(
              key: const Key('send-review'),
              onPressed: _busy ? null : _send,
              child: Text(
                widget.state.review == null ? s.sendReview : s.saveReview,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
