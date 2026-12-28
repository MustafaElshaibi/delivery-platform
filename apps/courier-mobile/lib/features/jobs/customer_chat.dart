import 'dart:async';

import 'package:dp_mobile_core/chat.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart' show RealtimeStatus;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import 'external_apps.dart';
import 'job_controller.dart';

/// "Message" next to the call button, with how many messages wait (T-DELIVERY-015).
class MessageCustomerButton extends StatelessWidget {
  const MessageCustomerButton({
    super.key,
    required this.deliveryId,
    required this.unread,
  });

  final String deliveryId;
  final int unread;

  @override
  Widget build(BuildContext context) {
    final s = ChatStrings.of(context);
    return OutlinedButton.icon(
      onPressed: () => context.push(Routes.chat(deliveryId)),
      icon: Icon(
        unread > 0
            ? Icons.mark_chat_unread_rounded
            : Icons.chat_bubble_outline_rounded,
      ),
      label: Text(unread > 0 ? s.unread(unread) : s.message),
    );
  }
}

/// The messages with the customer of [deliveryId].
class CustomerChatPage extends ConsumerStatefulWidget {
  const CustomerChatPage({super.key, required this.deliveryId});

  final String deliveryId;

  @override
  ConsumerState<CustomerChatPage> createState() => _CustomerChatPageState();
}

class _CustomerChatPageState extends ConsumerState<CustomerChatPage> {
  final _changed = ValueNotifier<int>(0);

  /// Kept over rebuilds: the screen holds what is being typed.
  late final _repository = CourierChatRepository(
    ref.read(mobileApiProvider),
    widget.deliveryId,
  );

  @override
  void dispose() {
    _changed.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(realtimeMessagesProvider, (_, next) {
      final m = next.value;
      if (m != null &&
          (m.event == 'delivery.messages_changed' ||
              m.event == 'delivery.status_changed') &&
          m.payload['deliveryId'] == widget.deliveryId) {
        _changed.value++;
      }
    });
    ref.listen(realtimeStatusProvider, (previous, next) {
      if (next.value == RealtimeStatus.live &&
          previous?.value != RealtimeStatus.live) {
        _changed.value++;
      }
    });
    // Watched, not read: the job keeps being checked while this page is open.
    final delivery = ref.watch(jobProvider).value?.delivery;
    final customer = delivery?.deliveryId == widget.deliveryId
        ? delivery?.customer
        : null;
    return ChatScreen(
      repository: _repository,
      side: ChatSide.courier,
      title: customer?.name,
      refresh: _changed,
      onCall: customer == null
          ? null
          : () => unawaited(_call(context, customer.phone)),
    );
  }

  Future<void> _call(BuildContext context, String phone) async {
    final messenger = ScaffoldMessenger.of(context);
    final cannot = AppStrings.of(context).job.cannotOpen;
    final ok = await ref.read(externalLauncherProvider)(dialUri(phone));
    if (!ok) messenger.showSnackBar(SnackBar(content: Text(cannot)));
  }
}
