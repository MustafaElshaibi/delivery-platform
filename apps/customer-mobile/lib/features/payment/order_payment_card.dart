import 'dart:async';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/external_apps.dart';
import '../../core/l10n/app_strings.dart';
import '../../shared/widgets/form_parts.dart';
import '../orders/order_screens.dart';
import '../orders/order_tracking.dart' show trackingClockProvider;
import '../shop_providers.dart';
import 'payment_strings.dart';

/// The online payment of an order, as the server knows it. Reading it also makes the server ask
/// the provider when an answer is due.
final orderPaymentProvider = FutureProvider.family<OnlinePaymentDto, String>(
  (ref, orderId) => ref.watch(orderRepositoryProvider).payment(orderId),
  retry: noRetry,
);

/// Asks the server for the payment page of [orderId] and opens it. False when the phone could
/// not open it. The server gives the same page again while it is open, so asking twice never
/// makes a second payment.
Future<bool> openPaymentPage(
  ProviderContainer providers,
  String orderId,
) async {
  final session = await providers
      .read(orderRepositoryProvider)
      .startPayment(orderId, idempotencyKey: newRequestId());
  final page = Uri.tryParse(session.redirectUrl);
  if (page == null || !page.isScheme('https')) return false;
  try {
    return await providers.read(paymentPageProvider)(page);
  } catch (_) {
    return false;
  }
}

/// "Pay now" on an order that waits for its payment (T-PAYMENT-010). Coming back from the page
/// proves nothing: the card asks the server again, for a short while, until the order moves on.
class OrderPaymentCard extends ConsumerStatefulWidget {
  const OrderPaymentCard({super.key, required this.orderId});

  final String orderId;

  @override
  ConsumerState<OrderPaymentCard> createState() => _OrderPaymentCardState();
}

class _OrderPaymentCardState extends ConsumerState<OrderPaymentCard> {
  static const _interval = Duration(seconds: 3);
  static const _checks = 10;

  late final AppLifecycleListener _lifecycle;
  Timer? _timer;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(onResume: _watch);
  }

  @override
  void dispose() {
    _timer?.cancel();
    _lifecycle.dispose();
    super.dispose();
  }

  void _refresh() {
    ref.invalidate(orderPaymentProvider(widget.orderId));
    ref.invalidate(orderProvider(widget.orderId));
  }

  void _watch() {
    _timer?.cancel();
    var left = _checks;
    _refresh();
    _timer = Timer.periodic(_interval, (timer) {
      if (--left <= 0) timer.cancel();
      _refresh();
    });
  }

  Future<void> _pay() async {
    if (_busy) return;
    final s = AppStrings.of(context);
    final t = PaymentStrings.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    String? error;
    try {
      final opened = await openPaymentPage(
        ProviderScope.containerOf(context, listen: false),
        widget.orderId,
      );
      if (!opened) error = t.cannotOpen;
    } on ServerRejection catch (e) {
      error = t.forCode(e.code) ?? failureMessage(e, s);
      // The payment or the order is not what the card shows.
      if (mounted) _refresh();
    } catch (e) {
      error = failureMessage(e, s);
    }
    if (!mounted) return;
    setState(() {
      _busy = false;
      _error = error;
    });
  }

  @override
  Widget build(BuildContext context) {
    final t = PaymentStrings.of(context);
    final payment = ref.watch(orderPaymentProvider(widget.orderId));
    final p = payment.value;
    if (p == null && !payment.hasError) return const SizedBox.shrink();
    final attempt = p?.attempt?.status;
    final deadline = p?.paymentDeadline;
    final now = ref.watch(trackingClockProvider)();
    final late = deadline != null && !now.isBefore(deadline);
    // The provider has it: a second payment must not be offered.
    final held =
        p != null &&
        (p.status == OnlinePaymentDtoStatus.authorized ||
            p.status == OnlinePaymentDtoStatus.captured ||
            attempt == PaymentAttemptDtoStatus.pending);
    final ended = const {
      'FAILED',
      'EXPIRED',
      'VOIDED',
    }.contains(attempt?.toJson());
    final exhausted = p != null && p.attemptsRemaining <= 0 && ended;
    final String? notice = held
        ? t.confirming
        : late
        ? t.windowClosed
        : exhausted
        ? t.exhausted
        : attempt == PaymentAttemptDtoStatus.unknown
        ? t.confirming
        : attempt == PaymentAttemptDtoStatus.failed
        ? t.failed
        : null;
    const gap = SizedBox(height: WasselSpace.s3);
    return Padding(
      padding: const EdgeInsets.only(top: WasselSpace.s3),
      child: Panel(
        key: const Key('order-payment'),
        title: t.title,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(t.explain),
            if (deadline != null && !late && !held) ...[
              const SizedBox(height: WasselSpace.s1),
              Text(
                t.payBefore(
                  MaterialLocalizations.of(
                    context,
                  ).formatTimeOfDay(TimeOfDay.fromDateTime(deadline.toLocal())),
                ),
                key: const Key('pay-before'),
              ),
            ],
            if (notice != null) ...[
              gap,
              Semantics(
                liveRegion: true,
                child: Notice(
                  key: const Key('payment-notice'),
                  message: notice,
                ),
              ),
            ],
            ErrorText(_error),
            if (!held && !late && !exhausted) ...[
              gap,
              BusyButton(
                key: const Key('pay-now'),
                label: t.payNow,
                busy: _busy,
                onPressed: _pay,
              ),
            ],
          ],
        ),
      ),
    );
  }
}
