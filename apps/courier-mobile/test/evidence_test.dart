import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dp_courier/core/l10n/app_strings.dart';
import 'package:dp_courier/features/evidence/evidence_controller.dart';
import 'package:dp_courier/features/evidence/photo_picker.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-DELIVERY-014 / D-066: photos of a failed delivery. The report never depends on a photo; the
/// photo follows it, is retried alone, and goes to the storage without the access token.
void main() {
  final s = ar.evidence;
  const courierId = '9a0e5f3c-1b2d-4c3e-8f40-000000000001';
  const other = 'de1de1de-0000-4000-8000-000000000999';

  Future<(CourierApi, List<String>)> enRoute(
    WidgetTester tester, {
    void Function(CourierApi api)? before,
    void Function(FakePicker picker, MemoryValueStore memo)? photos,
    Locale locale = const Locale('ar'),
  }) async {
    final (backend, api, _) = await launch(
      tester,
      locale: locale,
      photos: photos,
      before: (api) {
        api.availability = 'AVAILABLE';
        api.deliveryStatus = 'EN_ROUTE';
        before?.call(api);
      },
    );
    return (api, [for (final r in backend.requests) r.path]);
  }

  /// Already reported, with the card remembered from before.
  Future<CourierApi> reported(
    WidgetTester tester, {
    void Function(CourierApi api)? before,
    void Function(FakePicker picker)? camera,
    Map<String, String>? capture,
  }) async {
    final (_, api, _) = await launch(
      tester,
      photos: (picker, memo) {
        camera?.call(picker);
        memo.value = jsonEncode({
          'courier': courierId,
          'incident': {
            'id': CourierApi.deliveryId,
            'store': 'Aden Demo Kitchen',
          },
          'capture': capture,
        });
      },
      before: (api) {
        api.incidentOpen = true;
        before?.call(api);
      },
    );
    return api;
  }

  Future<void> openSheet(WidgetTester tester) =>
      tapKey(tester, 'delivery-secondary');

  Future<void> send(WidgetTester tester) async {
    await tapKey(tester, 'cause-CUSTOMER_REFUSED');
    await tapKey(tester, 'send-problem');
    await settle(tester);
  }

  testWidgets('a report without a photo uploads nothing', (tester) async {
    final (api, _) = await enRoute(tester);
    await openSheet(tester);

    await send(tester);

    expect(api.keys['failed'], hasLength(1));
    expect(find.text(ar.job.failureReported), findsOneWidget);
    expect(find.byKey(const Key('incident-card')), findsOneWidget);
    expect(api.uploads, isEmpty);
    expect(storage.requests, isEmpty);
  });

  testWidgets('signing out forgets the last incident report', (tester) async {
    late MemoryValueStore memo;
    await enRoute(tester, photos: (_, store) => memo = store);
    await openSheet(tester);
    await send(tester);
    expect(memo.value, contains(CourierApi.deliveryId));

    await signOut(tester);

    expect(memo.value, isNull);
  });

  testWidgets('the report goes first, then the photo, without the token', (
    tester,
  ) async {
    final (api, _) = await enRoute(tester);
    await openSheet(tester);
    await tapKey(tester, 'take-photo');
    expect(find.text(s.waitingForReport), findsOneWidget);
    expect(api.uploads, isEmpty);

    await send(tester);

    expect(picker.picked, [PhotoSource.camera]);
    expect(api.jobLog.where((e) => !e.startsWith('GET')), [
      'failed',
      'start f1',
      'complete f1',
      'attach f1',
    ]);
    expect(api.uploads['f1']!['purpose'], 'INCIDENT_EVIDENCE');
    expect(api.uploads['f1']!['contentType'], 'image/png');
    expect(api.uploads['f1']!['sizeBytes'], png.length);
    final put = storage.requests.single;
    expect(put.method, 'PUT');
    expect(put.uri.host, 'storage.test');
    expect(put.followRedirects, isFalse);
    expect(
      put.headers.keys.map((k) => k.toLowerCase()),
      unorderedEquals(['content-type', 'content-length']),
    );
    expect(put.headers['content-length'], png.length);
    expect(find.byKey(const Key('evidence-e1')), findsOneWidget);
    expect(find.byType(Image), findsOneWidget);
    expect(find.byKey(const Key('pending-1')), findsNothing);
  });

  testWidgets('a failed upload is retried without reporting again', (
    tester,
  ) async {
    final (api, _) = await enRoute(tester);
    storage.offline = true;
    await openSheet(tester);
    await tapKey(tester, 'choose-photo');
    await send(tester);
    expect(find.text(ar.errOffline), findsOneWidget);
    expect(api.evidence, isEmpty);

    storage.offline = false;
    await tapKey(tester, 'retry-1');

    expect(api.keys['failed'], hasLength(1));
    expect(api.evidence, hasLength(1));
    expect(find.byKey(const Key('evidence-e1')), findsOneWidget);
  });

  testWidgets('a redirect from the storage is not followed', (tester) async {
    final (api, _) = await enRoute(tester);
    storage.status = 302;
    await openSheet(tester);
    await tapKey(tester, 'take-photo');

    await send(tester);

    expect(storage.requests, hasLength(1));
    expect(api.jobLog, isNot(contains('complete f1')));
    expect(find.byKey(const Key('retry-1')), findsOneWidget);
    expect(find.textContaining('X-Amz'), findsNothing);
  });

  testWidgets('a lost answer to the report still sends the photo, once', (
    tester,
  ) async {
    final (api, _) = await enRoute(tester);
    await openSheet(tester);
    await tapKey(tester, 'take-photo');
    api.dropNextAnswer = true;
    await send(tester);
    expect(api.uploads, isEmpty);

    await pollJobs(tester);
    await settle(tester);

    expect(api.keys['failed'], hasLength(1));
    expect(api.evidence, hasLength(1));
    expect(find.byKey(const Key('incident-card')), findsOneWidget);
  });

  testWidgets('a report that never arrived keeps the photo for the retry', (
    tester,
  ) async {
    final (api, _) = await enRoute(tester);
    await openSheet(tester);
    await tapKey(tester, 'take-photo');
    api.offlineNext = true;
    await send(tester);

    expect(api.uploads, isEmpty);
    expect(find.text(s.waitingForReport), findsOneWidget);
    await tapKey(tester, 'send-problem');
    await settle(tester);
    expect(api.evidence, hasLength(1));
  });

  testWidgets('a refused permission is explained and the report still goes', (
    tester,
  ) async {
    final (api, _) = await enRoute(tester);
    await openSheet(tester);

    for (final problem in [
      PhotoProblem.cameraDenied,
      PhotoProblem.photosDenied,
      PhotoProblem.noCamera,
      PhotoProblem.failed,
    ]) {
      picker.problem = problem;
      await tapKey(tester, 'take-photo');
      expect(find.text(s.problem(problem)), findsOneWidget);
    }
    picker
      ..problem = null
      ..photo = null;
    await tapKey(tester, 'take-photo');
    expect(find.text(s.problem(PhotoProblem.cancelled)), findsOneWidget);

    await send(tester);
    expect(api.keys['failed'], hasLength(1));
    expect(api.uploads, isEmpty);
  });

  testWidgets('the wrong type and a too large photo are refused', (
    tester,
  ) async {
    final api = await reported(tester);

    picker.photo = Uint8List.fromList(utf8.encode('GIF89a'));
    await tapKey(tester, 'choose-photo');
    expect(find.text(s.problem(PhotoProblem.unsupportedType)), findsOneWidget);

    picker.photo = Uint8List(maxPhotoBytes + 1)..setRange(0, 3, jpeg);
    await tapKey(tester, 'choose-photo');
    expect(find.text(s.problem(PhotoProblem.tooLarge)), findsOneWidget);
    expect(api.uploads, isEmpty);

    picker.photo = jpeg;
    await tapKey(tester, 'choose-photo');
    expect(api.uploads['f1']!['contentType'], 'image/jpeg');
    expect(api.uploads['f1']!['fileName'], endsWith('.jpg'));
  });

  testWidgets('an incident closed meanwhile stops the photos', (tester) async {
    final api = await reported(tester);
    api.incidentResolved = true;

    await tapKey(tester, 'take-photo');

    expect(find.byKey(const Key('incident-closed')), findsOneWidget);
    expect(find.byKey(const Key('take-photo')), findsNothing);
    expect(find.byKey(const Key('retry-1')), findsNothing);
    expect(find.text(s.closed), findsNWidgets(2));
    await tapKey(tester, 'incident-dismiss');
    expect(find.byKey(const Key('incident-card')), findsNothing);
    expect(memo.value, isNull);
  });

  testWidgets('the limit is explained and the photo kept for a retry', (
    tester,
  ) async {
    final api = await reported(tester, before: (a) => a.evidenceFull = true);

    await tapKey(tester, 'take-photo');
    expect(find.text(s.forCode('EVIDENCE_LIMIT_REACHED')!), findsOneWidget);

    api.evidenceFull = false;
    await tapKey(tester, 'retry-1');
    expect(api.evidence, hasLength(1));
    // The stored file is attached again, not uploaded again.
    expect(api.uploads, hasLength(1));
  });

  testWidgets('a photo is marked as wrong with a reason', (tester) async {
    final api = await reported(
      tester,
      before: (a) => a.evidence.add(
        CourierApi.attached('e1', {
          'fileName': 'door.jpg',
          'contentType': 'image/jpeg',
          'sizeBytes': 10,
        }),
      ),
    );
    expect(find.text('door.jpg'), findsOneWidget);
    // Not taken in this session: no picture, and no link to fetch one.
    expect(find.byType(Image), findsNothing);

    await tapKey(tester, 'mark-wrong-e1');
    expect(
      tester
          .widget<FilledButton>(find.byKey(const Key('confirm-wrong')))
          .onPressed,
      isNull,
    );
    await tester.enterText(find.byKey(const Key('wrong-reason')), 'Blurred');
    await tester.pump();
    await tapKey(tester, 'confirm-wrong');

    expect(api.jobLog, contains('supersede e1'));
    expect(find.text(s.markedWrong('Blurred')), findsOneWidget);
    expect(find.byKey(const Key('mark-wrong-e1')), findsNothing);
  });

  testWidgets('double taps open the camera and upload once', (tester) async {
    final api = await reported(tester);
    picker.open = Completer<void>();

    await tester.ensureVisible(find.byKey(const Key('take-photo')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('take-photo')));
    await tester.tap(find.byKey(const Key('take-photo')));
    await settle(tester);
    expect(picker.picked, hasLength(1));

    storage.offline = true;
    picker.open!.complete();
    await settle(tester);
    storage.offline = false;
    final controller = ProviderScope.containerOf(
      tester.element(find.byKey(const Key('incident-card'))),
    ).read(evidenceProvider.notifier);
    await tester.runAsync(
      () => Future.wait([controller.upload('1'), controller.upload('1')]),
    );
    await settle(tester);

    expect(api.uploads, hasLength(2)); // the failed one, then one retry
    expect(api.evidence, hasLength(1));
  });

  group('the app was killed while the camera was open', () {
    const here = {'id': CourierApi.deliveryId, 'store': 'Aden Demo Kitchen'};

    testWidgets('a photo of the incident goes to that delivery', (
      tester,
    ) async {
      final api = await reported(
        tester,
        camera: (p) => p.lost = png,
        capture: here,
      );
      await settle(tester);

      expect(api.evidence, hasLength(1));
    });

    testWidgets('taken before the report: it waits in that sheet', (
      tester,
    ) async {
      final (api, _) = await enRoute(
        tester,
        photos: (picker, memo) {
          picker.lost = png;
          memo.value = jsonEncode({'courier': courierId, 'capture': here});
        },
      );
      expect(api.uploads, isEmpty);

      await openSheet(tester);
      expect(find.byKey(const Key('pending-1')), findsOneWidget);
    });

    testWidgets('never attached to another delivery or courier', (
      tester,
    ) async {
      for (final (courier, delivery) in [
        (courierId, other),
        ('another-courier', CourierApi.deliveryId),
      ]) {
        final (api, _) = await enRoute(
          tester,
          photos: (picker, memo) {
            picker.lost = png;
            memo.value = jsonEncode({
              'courier': courier,
              'capture': {'id': delivery, 'store': 'x'},
            });
          },
        );
        await openSheet(tester);
        expect(find.byKey(const Key('pending-1')), findsNothing);
        expect(api.uploads, isEmpty);
        await tester.pumpWidget(const SizedBox());
      }
    });
  });

  testWidgets('the sheet and the card read in English too', (tester) async {
    final (_, _) = await enRoute(tester, locale: const Locale('en'));
    await openSheet(tester);
    expect(find.text(en.evidence.takePhoto), findsOneWidget);
    expect(
      Directionality.of(tester.element(find.byKey(const Key('take-photo')))),
      TextDirection.ltr,
    );
    await send(tester);
    expect(
      find.text(en.evidence.incidentTitle('Aden Demo Kitchen')),
      findsOneWidget,
    );
  });

  test('every evidence code has a text in both languages', () {
    for (final code in [
      'INCIDENT_ALREADY_RESOLVED',
      'EVIDENCE_LIMIT_REACHED',
      'EVIDENCE_ALREADY_SUPERSEDED',
      'FILE_CONTENT_REJECTED',
      'UPLOAD_EXPIRED',
      'STORAGE_NOT_CONFIGURED',
    ]) {
      for (final strings in [
        AppStrings.forLocale(const Locale('ar')),
        AppStrings.forLocale(const Locale('en')),
      ]) {
        expect(strings.forCode(code), isNotNull, reason: code);
      }
    }
    for (final problem in PhotoProblem.values) {
      expect(ar.evidence.problem(problem), isNot(en.evidence.problem(problem)));
    }
  });
}
