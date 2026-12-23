import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:dp_mobile_core/formatting.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
import '../../shared/widgets/form_parts.dart';
import '../shop_providers.dart';

/// Review the server's quote for the cart and place a cash order.
///
/// - **One Idempotency-Key per quote.** A retry after a lost response sends the same key and
///   body, so the server replays the first result instead of creating a second order. A new
///   quote gets a new key (the same key with another quote is refused as a mismatch).
/// - **`QUOTE_CHANGED`:** the refusal names a fresh quote; the customer sees it and confirms
///   again. An expired quote is re-priced by the server, so the app needs no clock of its own.
/// - **`QUOTE_ALREADY_USED`:** the order already exists (an earlier attempt succeeded), so the
///   customer goes to the order list instead of seeing an error.
/// - **A verified phone** is required to place an order (D-021): unverified customers confirm
///   first and come back here.
class CheckoutScreen extends ConsumerStatefulWidget {
  const CheckoutScreen({super.key});

  @override
  ConsumerState<CheckoutScreen> createState() => _CheckoutScreenState();
}

class _CheckoutScreenState extends ConsumerState<CheckoutScreen> {
  QuoteDto? _quote;
  String? _addressId;
  String? _idempotencyKey;
  Object? _loadError;
  bool _changed = false;
  bool _busy = false;
  String? _error;
  PlaceOrderDtoMissingItemsPolicy? _missingItems;

  @override
  void initState() {
    super.initState();
    _requote();
  }

  void _adopt(QuoteDto quote, {required bool changed}) {
    _quote = quote;
    _idempotencyKey = newRequestId();
    _changed = changed;
  }

  Future<void> _requote() async {
    setState(() {
      _loadError = null;
      _quote = null;
    });
    try {
      final address = await ref.read(deliveryAddressProvider.future);
      if (!mounted) return;
      if (address == null) {
        throw const ServerRejection(
          statusCode: 404,
          code: 'ADDRESS_NOT_FOUND',
          message: '',
        );
      }
      final quote = await ref.read(orderRepositoryProvider).quote(address.id);
      if (!mounted) return;
      setState(() {
        _addressId = address.id;
        _adopt(quote, changed: false);
      });
    } catch (error) {
      if (!mounted) return;
      _reloadCartIfRefused(error);
      setState(() => _loadError = error);
    }
  }

  /// A line can be marked after it was put in the cart: the cart then shows which one.
  void _reloadCartIfRefused(Object error) {
    if (error is ServerRejection && error.code == 'PRESCRIPTION_REQUIRED') {
      ref.invalidate(cartProvider);
    }
  }

  Future<void> _place(PublicStoreDto store) async {
    final s = AppStrings.of(context);
    final quote = _quote;
    final addressId = _addressId;
    final key = _idempotencyKey;
    if (quote == null || addressId == null || key == null) return;

    final me = ref.read(profileProvider).value;
    if (me != null && !me.phoneVerified) {
      context.go(Routes.verifyThen(Routes.checkout));
      return;
    }
    if (store.type.asksMissingItems && _missingItems == null) {
      setState(() => _error = s.forCode('MISSING_ITEMS_POLICY_REQUIRED'));
      return;
    }

    setState(() {
      _busy = true;
      _error = null;
    });
    // The order may be placed after the customer leaves: the cart must still be read again.
    final providers = ProviderScope.containerOf(context, listen: false);
    try {
      final order = await ref
          .read(orderRepositoryProvider)
          .place(
            quoteId: quote.quoteId,
            addressId: addressId,
            idempotencyKey: key,
            missingItemsPolicy: store.type.asksMissingItems
                ? _missingItems
                : null,
          );
      providers.invalidate(cartProvider);
      if (mounted) context.go(Routes.order(order.id));
    } on ServerRejection catch (e) {
      if (e.code == 'QUOTE_ALREADY_USED') providers.invalidate(cartProvider);
      await _refused(e, s);
    } catch (error) {
      // Offline or a lost response: keep the key, so trying again cannot order twice.
      if (mounted) setState(() => _error = failureMessage(error, s));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _refused(ServerRejection e, AppStrings s) async {
    // Nobody is on checkout to read the message.
    if (!mounted) return;
    switch (e.code) {
      case 'QUOTE_CHANGED':
        final freshId = e.details
            .where((d) => d.field == 'quoteId')
            .firstOrNull
            ?.issue;
        try {
          final fresh = freshId == null
              ? await ref.read(orderRepositoryProvider).quote(_addressId!)
              : await ref.read(orderRepositoryProvider).storedQuote(freshId);
          if (mounted) setState(() => _adopt(fresh, changed: true));
        } catch (error) {
          if (mounted) setState(() => _error = failureMessage(error, s));
        }
      case 'PHONE_NOT_VERIFIED':
        // The phone changed or was unverified since the profile loaded: reload it first, so the
        // router keeps the customer on verification instead of bouncing back here.
        try {
          final me = await ref.refresh(profileProvider.future);
          if (!mounted) return;
          if (me != null && !me.phoneVerified) {
            context.go(Routes.verifyThen(Routes.checkout));
            return;
          }
        } catch (_) {
          // Fall through to the message.
        }
        if (mounted) setState(() => _error = failureMessage(e, s));
      case 'QUOTE_ALREADY_USED':
        context.go(Routes.orders);
      default:
        if (!mounted) return;
        _reloadCartIfRefused(e);
        setState(() => _error = failureMessage(e, s));
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final quote = _quote;
    final loadError = _loadError;
    return Scaffold(
      appBar: AppBar(title: Text(s.checkoutTitle)),
      body: switch ((quote, loadError)) {
        (_, final Object error) => ErrorPanel(error: error, onRetry: _requote),
        (null, _) => const Center(child: CircularProgressIndicator()),
        (final QuoteDto q, _) => AsyncView(
          value: ref.watch(storeProvider(q.storeId)),
          onRetry: () => ref.invalidate(storeProvider(q.storeId)),
          data: (store) => _review(context, s, q, store),
        ),
      },
    );
  }

  Widget _review(
    BuildContext context,
    AppStrings s,
    QuoteDto q,
    PublicStoreDto store,
  ) {
    final theme = Theme.of(context);
    String money(String minor) => formatMoney(
      minor,
      exponent: store.currency.exponent.toInt(),
      currency: q.currency,
    );
    Widget row(
      String label,
      String minor, {
      bool always = false,
      bool strong = false,
    }) {
      if (!always && isZeroMinor(minor)) return const SizedBox.shrink();
      final style = strong ? theme.textTheme.titleMedium : null;
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 2),
        child: Row(
          children: [
            Expanded(child: Text(label, style: style)),
            Text(money(minor), style: style),
          ],
        ),
      );
    }

    final address = ref.watch(deliveryAddressProvider).value;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        if (_changed)
          Card(
            color: theme.colorScheme.tertiaryContainer,
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Text(s.quoteChanged),
            ),
          ),
        Text(
          localizedName(s, store.name, store.nameAr),
          style: theme.textTheme.titleLarge,
        ),
        if (address != null) Text('${s.deliverTo}: ${address.label}'),
        const Divider(height: 24),
        for (final line in q.lines)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 4),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('${line.quantity.toInt()} × '),
                Expanded(
                  child: Text(
                    [
                      localizedName(s, line.productName, line.productNameAr),
                      if (line.variantName != null) line.variantName!,
                      ...line.options.map((o) => o.name),
                    ].join(' · '),
                  ),
                ),
                Text(money(line.lineTotalMinor)),
              ],
            ),
          ),
        const Divider(height: 24),
        row(s.subtotal, q.itemsSubtotalMinor, always: true),
        row(s.discount, q.discountMinor),
        row(s.deliveryFee, q.deliveryFeeMinor, always: true),
        row(s.serviceFee, q.serviceFeeMinor),
        row(s.tax, q.taxMinor),
        row(s.cashRounding, q.cashRoundingMinor),
        const Divider(height: 24),
        row(s.total, q.payableMinor, always: true, strong: true),
        const SizedBox(height: 8),
        ListTile(
          contentPadding: EdgeInsets.zero,
          leading: const Icon(Icons.payments_outlined),
          title: Text(s.payCash),
        ),
        if (store.type.asksMissingItems) ...[
          Text(s.missingItemsTitle, style: theme.textTheme.titleSmall),
          RadioGroup<PlaceOrderDtoMissingItemsPolicy>(
            groupValue: _missingItems,
            onChanged: (v) => setState(() => _missingItems = v),
            child: Column(
              children: [
                RadioListTile(
                  value: PlaceOrderDtoMissingItemsPolicy.removeAndContinue,
                  title: Text(s.missingRemove),
                ),
                RadioListTile(
                  value: PlaceOrderDtoMissingItemsPolicy.askMe,
                  title: Text(s.missingAsk),
                ),
                RadioListTile(
                  value: PlaceOrderDtoMissingItemsPolicy.cancelOrder,
                  title: Text(s.missingCancel),
                ),
              ],
            ),
          ),
        ],
        const SizedBox(height: 16),
        ErrorText(_error),
        BusyButton(
          label: s.placeOrder,
          busy: _busy,
          onPressed: () => _place(store),
        ),
      ],
    );
  }
}
