import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/providers.dart';

/// The account's notifications in the courier app (T-NOTIFY-001). The server keeps them per
/// application, so the customer app of the same account never shows these, nor this app theirs.
class NotificationRepository {
  NotificationRepository(this._mobile);

  final MobileApi _mobile;

  /// The newest [limit] notifications, with the unread count.
  Future<NotificationPageDto> latest({int limit = 50}) async => (await callApi(
    () => _mobile.api.notifications.notificationsList(limit: limit),
  )).data;

  Future<int> unreadCount() async => (await callApi(
    () => _mobile.api.notifications.notificationsUnreadCount(),
  )).data.count.toInt();

  /// Marks one read; marking it again is harmless.
  Future<void> markRead(String id) => callApi(
    () => _mobile.api.notifications.notificationsRead(notificationId: id),
  );

  Future<void> markAllRead() =>
      callApi(() => _mobile.api.notifications.notificationsReadAll());
}

final notificationRepositoryProvider = Provider<NotificationRepository>(
  (ref) => NotificationRepository(ref.watch(mobileApiProvider)),
);

/// Whether a live message is a new notification for this app.
bool isOwnNotification(RealtimeMessage m) =>
    m.event == 'notification.created' && m.payload['app'] == 'COURIER_APP';

/// The notification list, refetched when a new one arrives live or the connection returns.
final notificationsProvider = FutureProvider.autoDispose<NotificationPageDto>((
  ref,
) {
  _refreshOnLive(ref);
  return ref.watch(notificationRepositoryProvider).latest();
}, retry: (_, _) => null);

/// The unread badge. Null while unknown or after a failure: the badge then stays hidden rather
/// than showing an error in the app bar.
final unreadCountProvider = FutureProvider.autoDispose<int?>((ref) async {
  _refreshOnLive(ref);
  final session = ref.watch(sessionStateProvider).value;
  if (session is! SignedIn) return null;
  try {
    return await ref.watch(notificationRepositoryProvider).unreadCount();
  } on ApiFailure {
    return null;
  }
}, retry: (_, _) => null);

void _refreshOnLive(Ref ref) {
  ref.listen(realtimeMessagesProvider, (_, next) {
    if (next.value case final RealtimeMessage m when isOwnNotification(m)) {
      ref.invalidateSelf();
    }
  });
  ref.listen(realtimeStatusProvider, (previous, next) {
    if (next.value == RealtimeStatus.live &&
        previous?.value != RealtimeStatus.live) {
      ref.invalidateSelf();
    }
  });
}
