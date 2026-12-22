import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/support.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/providers.dart';
import '../../core/routing/gate.dart';

/// The shared support screens (mobile-core) wired to this app's router and live connection.
final supportRepositoryProvider = Provider(
  (ref) => SupportRepository(ref.watch(mobileApiProvider)),
);

/// Gives [builder] a signal that fires when a ticket may have changed: a support notification
/// for this app, or the live connection returning (missed events are never replayed).
class _SupportRefresh extends ConsumerStatefulWidget {
  const _SupportRefresh({required this.builder});

  final Widget Function(Listenable refresh) builder;

  @override
  ConsumerState<_SupportRefresh> createState() => _SupportRefreshState();
}

class _SupportRefreshState extends ConsumerState<_SupportRefresh> {
  final _signal = ValueNotifier<int>(0);

  @override
  void dispose() {
    _signal.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(realtimeMessagesProvider, (_, next) {
      final m = next.value;
      if (m != null &&
          m.event == 'notification.created' &&
          m.payload['app'] == 'CUSTOMER_APP' &&
          '${m.payload['type']}'.startsWith('SUPPORT_')) {
        _signal.value++;
      }
    });
    ref.listen(realtimeStatusProvider, (previous, next) {
      if (next.value == RealtimeStatus.live &&
          previous?.value != RealtimeStatus.live) {
        _signal.value++;
      }
    });
    return widget.builder(_signal);
  }
}

class SupportListPage extends ConsumerWidget {
  const SupportListPage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) => _SupportRefresh(
    builder: (refresh) => SupportListScreen(
      repository: ref.watch(supportRepositoryProvider),
      refresh: refresh,
      onOpenTicket: (id) => context.push(Routes.ticket(id)),
      onNewTicket: () => context.push(Routes.newTicket()),
    ),
  );
}

class NewTicketPage extends ConsumerWidget {
  const NewTicketPage({super.key, this.orderId});

  final String? orderId;

  @override
  Widget build(BuildContext context, WidgetRef ref) => NewTicketScreen(
    repository: ref.watch(supportRepositoryProvider),
    orderId: orderId,
    onOpened: (id) => context.pushReplacement(Routes.ticket(id)),
  );
}

class TicketPage extends ConsumerWidget {
  const TicketPage({super.key, required this.ticketId});

  final String ticketId;

  @override
  Widget build(BuildContext context, WidgetRef ref) => _SupportRefresh(
    builder: (refresh) => TicketScreen(
      key: ValueKey(ticketId),
      repository: ref.watch(supportRepositoryProvider),
      ticketId: ticketId,
      refresh: refresh,
      onViewOrder: (orderId) => context.push(Routes.order(orderId)),
    ),
  );
}

/// "Get help with this order": a new ticket that already names it.
class OrderSupportButton extends StatelessWidget {
  const OrderSupportButton({super.key, required this.orderId});

  final String orderId;

  @override
  Widget build(BuildContext context) => TextButton.icon(
    key: const Key('order-support'),
    onPressed: () => context.push(Routes.newTicket(orderId: orderId)),
    icon: const Icon(Icons.support_agent),
    label: Text(SupportStrings.of(context).title),
  );
}
