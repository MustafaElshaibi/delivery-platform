import 'dart:async';

import 'package:dp_mobile_core/chat.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart' show RealtimeStatus;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/external_apps.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import '../checkout/order_repository.dart';
import '../nominations/nomination_strings.dart';
import '../shop_providers.dart';

/// The courier who has the order now, or null (T-DELIVERY-015, D-172). The server decides what
/// the customer may see and when it ends.
final orderCourierProvider = FutureProvider.family<CourierContact?, String>(
  (ref, orderId) => ref.watch(orderRepositoryProvider).courier(orderId),
  retry: noRetry,
);

const _chatEvent = 'delivery.messages_changed';

/// Who brings the order, with a call and messages. Nothing while no courier has it, and nothing
/// when it could not be loaded: the order itself matters more than this card.
class OrderCourierCard extends ConsumerWidget {
  const OrderCourierCard({super.key, required this.orderId});

  final String orderId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref.listen(realtimeMessagesProvider, (_, next) {
      final m = next.value;
      if (m != null &&
          m.event == _chatEvent &&
          m.payload['orderId'] == orderId) {
        ref.invalidate(orderCourierProvider(orderId));
      }
    });
    final courier = ref.watch(orderCourierProvider(orderId)).value;
    if (courier == null) return const SizedBox.shrink();
    final s = AppStrings.of(context);
    final chat = ChatStrings.of(context);
    final theme = Theme.of(context);
    final palette = context.palette;
    final phone = courier.phone;
    final vehicle = NominationStrings.of(context)
        .vehicleName(courier.vehicleType.toJson());
    final buttons = [
      if (phone != null)
        OutlinedButton.icon(
          key: const Key('call-courier'),
          onPressed: () => unawaited(callCourier(context, ref, phone)),
          icon: const Icon(Icons.call_outlined),
          label: Text(chat.call),
        ),
      if (courier.chat)
        FilledButton.icon(
          key: const Key('message-courier'),
          onPressed: () => context.push(Routes.orderChat(orderId)),
          icon: Icon(
            courier.unread > 0
                ? Icons.mark_chat_unread_rounded
                : Icons.chat_bubble_outline_rounded,
          ),
          label: Text(chat.message),
        ),
    ];
    final stacked = MediaQuery.textScalerOf(context).scale(1) > 1.3;
    return Padding(
      padding: const EdgeInsets.only(top: WasselSpace.s3),
      child: Panel(
        key: const Key('order-courier'),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                IconTile(
                  icon: vehicleIcon(courier.vehicleType.toJson()),
                  color: palette.tileButter,
                ),
                const SizedBox(width: WasselSpace.s3),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        s.yourCourier,
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: theme.colorScheme.onSurfaceVariant,
                        ),
                      ),
                      Text(
                        courier.name ?? vehicle,
                        key: const Key('courier-name'),
                        style: theme.textTheme.titleLarge,
                      ),
                      if (courier.name != null)
                        Text(vehicle, key: const Key('courier-vehicle')),
                    ],
                  ),
                ),
              ],
            ),
            if (courier.unread > 0) ...[
              const SizedBox(height: WasselSpace.s2),
              Text(
                chat.unread(courier.unread),
                key: const Key('courier-unread'),
                style: theme.textTheme.titleSmall,
              ),
            ],
            if (buttons.isNotEmpty) ...[
              const SizedBox(height: WasselSpace.s3),
              if (stacked)
                for (final (i, b) in buttons.indexed) ...[
                  if (i > 0) const SizedBox(height: WasselSpace.s2),
                  b,
                ]
              else
                Row(
                  children: [
                    for (final (i, b) in buttons.indexed) ...[
                      if (i > 0) const SizedBox(width: WasselSpace.s3),
                      Expanded(child: b),
                    ],
                  ],
                ),
            ],
          ],
        ),
      ),
    );
  }
}

/// Opens the dialler; when the phone cannot, the number itself is shown.
Future<void> callCourier(
  BuildContext context,
  WidgetRef ref,
  String phone,
) async {
  final messenger = ScaffoldMessenger.of(context);
  final opened = await ref
      .read(diallerProvider)(phone)
      .catchError((Object _) => false);
  if (opened) return;
  messenger.showSnackBar(
    // Isolated, so the plus sign stays in front in Arabic.
    SnackBar(content: SelectableText('\u2066$phone\u2069')),
  );
}

IconData vehicleIcon(String vehicle) => switch (vehicle) {
  'BICYCLE' => Icons.pedal_bike_rounded,
  'CAR' => Icons.directions_car_rounded,
  'ON_FOOT' => Icons.directions_walk_rounded,
  _ => Icons.delivery_dining_rounded,
};

/// The messages with the courier of [orderId].
class OrderChatPage extends ConsumerStatefulWidget {
  const OrderChatPage({super.key, required this.orderId});

  final String orderId;

  @override
  ConsumerState<OrderChatPage> createState() => _OrderChatPageState();
}

class _OrderChatPageState extends ConsumerState<OrderChatPage> {
  final _changed = ValueNotifier<int>(0);
  late final _container = ProviderScope.containerOf(context, listen: false);

  /// Kept over rebuilds: the screen holds what is being typed.
  late final _repository = CustomerChatRepository(
    ref.read(mobileApiProvider),
    widget.orderId,
  );

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _container;
  }

  @override
  void dispose() {
    // What was read here no longer counts as unread on the order.
    final container = _container;
    final orderId = widget.orderId;
    scheduleMicrotask(() {
      try {
        container.invalidate(orderCourierProvider(orderId));
      } on StateError {
        // The app itself is closing.
      }
    });
    _changed.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(realtimeMessagesProvider, (_, next) {
      final m = next.value;
      if (m != null &&
          (m.event == _chatEvent || m.event == 'delivery.status_changed') &&
          m.payload['orderId'] == widget.orderId) {
        _changed.value++;
        if (m.event != _chatEvent) {
          ref.invalidate(orderCourierProvider(widget.orderId));
        }
      }
    });
    ref.listen(realtimeStatusProvider, (previous, next) {
      if (next.value == RealtimeStatus.live &&
          previous?.value != RealtimeStatus.live) {
        _changed.value++;
      }
    });
    final courier = ref.watch(orderCourierProvider(widget.orderId)).value;
    final phone = courier?.phone;
    return ChatScreen(
      repository: _repository,
      side: ChatSide.customer,
      title: courier?.name,
      refresh: _changed,
      onCall: phone == null
          ? null
          : () => unawaited(callCourier(context, ref, phone)),
    );
  }
}
