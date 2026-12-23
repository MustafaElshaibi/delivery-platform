import 'dart:async';

import 'package:dio/dio.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/features/home/home_screen.dart';
import 'package:dp_customer/features/reviews/rating_label.dart';
import 'package:dp_customer/features/reviews/review_section.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-REVIEW-001: rating a delivered order and the stars of a branch, on the real Dio, session,
/// router and screens against a scripted API.
void main() {
  const orderPath = '/api/v1/orders/order-1';
  const reviewPath = '$orderPath/review';

  Map<String, Object?> saved({
    int store = 4,
    int? courier,
    String? comment,
    bool hidden = false,
  }) => {
    'storeRating': store,
    'courierRating': courier,
    'comment': comment,
    'createdAt': '2026-11-27T11:00:00.000Z',
    'updatedAt': '2026-11-27T11:00:00.000Z',
    'editableUntil': '2026-11-28T11:00:00.000Z',
    'hidden': hidden,
  };

  Map<String, Object?> state({
    Map<String, Object?>? review,
    bool canReview = true,
    bool canEdit = false,
    bool canRateCourier = true,
    String? reason,
  }) => {
    'orderId': 'order-1',
    'canReview': canReview,
    'canEdit': canEdit,
    'canRateCourier': canRateCourier,
    'reason': reason,
    'reviewUntil': '2026-12-11T10:00:00.000Z',
    'review': review,
  };

  /// A completed order whose review endpoint answers [current]; a PUT saves and returns it.
  Future<(FakeBackend, Map<String, Object?> Function())> openOrder(
    WidgetTester tester, {
    Map<String, Object?>? initial,
    Map<String, Object?>? summary = const {
      'canReview': true,
      'reviewed': false,
    },
    Locale locale = const Locale('ar'),
  }) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    var current = initial ?? state();
    backend.overrides[orderPath] = (_) => reply(
      200,
      ok({
        ...ShopApi.order('order-1'),
        'status': 'COMPLETED',
        'customerStatus': 'DELIVERED',
        'review': ?summary,
      }),
    );
    backend.overrides[reviewPath] = (r) {
      if (r.method == 'PUT') {
        final b = body(r);
        current = state(
          canReview: false,
          canEdit: true,
          review: saved(
            store: b['storeRating']! as int,
            courier: b['courierRating'] as int?,
            comment: b['comment'] as String?,
          ),
        );
      }
      return reply(200, ok(current));
    };
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: locale,
    );
    final router = GoRouter.of(tester.element(find.byType(HomeScreen)));
    unawaited(router.push(Routes.order('order-1')));
    await settle(tester);
    return (backend, () => current);
  }

  testWidgets(
    'a delivered order is rated once, with store and courier stars and a comment',
    (tester) async {
      final (backend, _) = await openOrder(tester);
      await tapKey(tester, 'rate-order');

      // Nothing is sent without a store rating.
      await tapKey(tester, 'send-review');
      expect(find.text(ar.pickStoreRating), findsOneWidget);
      expect(sent(backend, reviewPath, method: 'PUT'), isEmpty);

      await tapKey(tester, 'store-star-4');
      await tapKey(tester, 'courier-star-5');
      await tester.enterText(
        find.byKey(const Key('review-comment')),
        '  لذيذ وساخن  ',
      );
      await tapKey(tester, 'send-review');

      final puts = sent(backend, reviewPath, method: 'PUT').toList();
      expect(puts, hasLength(1));
      expect(body(puts.single), {
        'storeRating': 4,
        'courierRating': 5,
        'comment': 'لذيذ وساخن',
      });
      expect(puts.single.headers['Idempotency-Key'], isNotEmpty);
      expect(find.text(ar.reviewThanks), findsOneWidget);
      expect(find.text(ar.yourReview), findsOneWidget);
      expect(find.text('لذيذ وساخن'), findsOneWidget);
      expect(find.byKey(const Key('edit-review')), findsOneWidget);
      expect(find.byKey(const Key('rate-order')), findsNothing);
    },
  );

  testWidgets(
    'a retry after a lost response sends the same key; a changed review a new one',
    (tester) async {
      final (backend, _) = await openOrder(tester);
      final answer = backend.overrides[reviewPath]!;
      var online = false;
      backend.overrides[reviewPath] = (r) => r.method == 'PUT' && !online
          ? throw DioException(
              requestOptions: r,
              type: DioExceptionType.connectionError,
            )
          : answer(r);

      await tapKey(tester, 'rate-order');
      await tapKey(tester, 'store-star-3');
      await tapKey(tester, 'send-review');
      expect(find.text(ar.errOffline), findsOneWidget);
      await tapKey(tester, 'send-review');
      await tapKey(tester, 'store-star-2');
      online = true;
      await tapKey(tester, 'send-review');

      final keys = [
        for (final r in sent(backend, reviewPath, method: 'PUT'))
          r.headers['Idempotency-Key'],
      ];
      expect(keys, hasLength(3));
      expect(keys[1], keys[0]);
      expect(keys[2], isNot(keys[0]));
    },
  );

  testWidgets('editing starts from the saved review and can drop the courier', (
    tester,
  ) async {
    final (backend, _) = await openOrder(
      tester,
      initial: state(
        canReview: false,
        canEdit: true,
        review: saved(store: 2, courier: 1, comment: 'بارد'),
      ),
      summary: const {'canReview': false, 'reviewed': true},
    );
    // Below the order's lines and amounts: scroll to it, as the customer does.
    await tester.ensureVisible(find.byKey(const Key('edit-review')));
    await settle(tester);
    await tapKey(tester, 'edit-review');
    expect(find.widgetWithText(TextField, 'بارد'), findsOneWidget);
    await tapKey(tester, 'clear-courier-rating');
    await tapKey(tester, 'send-review');
    expect(body(sent(backend, reviewPath, method: 'PUT').single), {
      'storeRating': 2,
      'comment': 'بارد',
    });
  });

  testWidgets('a closed edit window and a hidden review offer no edit', (
    tester,
  ) async {
    await openOrder(
      tester,
      initial: state(
        canReview: false,
        reason: 'REVIEW_HIDDEN',
        review: saved(hidden: true),
      ),
      summary: const {'canReview': false, 'reviewed': true},
    );
    expect(find.text(ar.reviewHidden), findsOneWidget);
    expect(find.byKey(const Key('edit-review')), findsNothing);
  });

  testWidgets('no courier stars when no courier delivered the order', (
    tester,
  ) async {
    await openOrder(tester, initial: state(canRateCourier: false));
    await tapKey(tester, 'rate-order');
    expect(find.byKey(const Key('store-star-1')), findsOneWidget);
    expect(find.byKey(const Key('courier-star-1')), findsNothing);
  });

  testWidgets('a refused review says why', (tester) async {
    final (backend, _) = await openOrder(tester);
    final answer = backend.overrides[reviewPath]!;
    backend.overrides[reviewPath] = (r) => r.method == 'PUT'
        ? reply(422, failure('REVIEW_WINDOW_CLOSED'))
        : answer(r);
    await tapKey(tester, 'rate-order');
    await tapKey(tester, 'store-star-5');
    await tapKey(tester, 'send-review');
    expect(find.text(ar.errReviewWindow), findsOneWidget);
  });

  testWidgets('an order that cannot be reviewed asks nothing about reviews', (
    tester,
  ) async {
    final (backend, _) = await openOrder(
      tester,
      summary: const {'canReview': false, 'reviewed': false},
    );
    expect(find.byType(OrderReviewSection), findsNothing);
    expect(sent(backend, reviewPath), isEmpty);
  });

  testWidgets(
    'the stars have names for screen readers, work from the keyboard and read right to left',
    (tester) async {
      final handle = tester.ensureSemantics();
      await openOrder(tester);
      await tapKey(tester, 'rate-order');

      for (var n = 1; n <= 5; n++) {
        // Store and courier rows.
        expect(find.byTooltip(ar.starsOf(n)), findsNWidgets(2));
      }
      expect(find.bySemanticsLabel(ar.storeRatingLabel), findsOneWidget);
      // Arabic: the first star is the rightmost.
      expect(
        tester.getCenter(find.byKey(const Key('store-star-1'))).dx,
        greaterThan(tester.getCenter(find.byKey(const Key('store-star-5'))).dx),
      );

      // Focus the third star and press it without touching the screen.
      final icon = find.descendant(
        of: find.byKey(const Key('store-star-3')),
        matching: find.byType(Icon),
      );
      Focus.of(tester.element(icon)).requestFocus();
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await settle(tester);
      expect(
        find.descendant(
          of: find.byKey(const Key('store-star-3')),
          matching: find.byIcon(Icons.star),
        ),
        findsOneWidget,
      );
      expect(
        find.descendant(
          of: find.byKey(const Key('store-star-4')),
          matching: find.byIcon(Icons.star_border),
        ),
        findsOneWidget,
      );
      handle.dispose();
    },
  );

  testWidgets(
    'a branch with enough reviews shows its average on the card and the page',
    (tester) async {
      final backend = FakeBackend(refreshDelay: Duration.zero);
      ShopApi(backend);
      final rated = {
        ...ShopApi.store(ShopApi.storeId),
        'rating': {'average': '4.3', 'count': 12},
      };
      backend.overrides['/api/v1/stores'] = (_) => reply(200, ok([rated]));
      backend.overrides['/api/v1/stores/${ShopApi.storeId}'] = (_) =>
          reply(200, ok(rated));
      await launch(tester, backend: backend, store: signedInStore());

      expect(find.byType(RatingLabel), findsOneWidget);
      expect(find.text('4.3 (12)'), findsOneWidget);
      await tapText(tester, 'بيت الزربيان');
      expect(find.text('4.3 (12)'), findsOneWidget);
      // Everything came with the store lists: no request per branch for ratings.
      expect(backend.requests.where((r) => r.path.contains('review')), isEmpty);
    },
  );

  testWidgets('below the minimum a branch shows no stars', (tester) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    await launch(tester, backend: backend, store: signedInStore());
    expect(find.byType(RatingLabel), findsNothing);
  });

  test('the comment keeps only what the server accepts', () {
    TextEditingValue type(String old, String next) =>
        CommentFormatter().formatEditUpdate(
          TextEditingValue(text: old),
          TextEditingValue(text: next),
        );
    expect(type('', 'a\tb\u202Ec\r\nd').text, 'a bc\nd');
    // Counted in code points, as the server does.
    final full = '😀' * 1000;
    expect(type('', full).text, full);
    expect(type(full, '$full!').text, full);
  });
}
