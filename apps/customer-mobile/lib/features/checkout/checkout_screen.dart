import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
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
import '../../shared/widgets/ui.dart';
import '../orders/seller_line.dart';
import '../shop_providers.dart';
import 'checkout_address.dart';
import 'delivery_instructions.dart';
import 'pays_with.dart';

/// Review the server's quote for the cart and place a cash order.
///
/// - **One Idempotency-Key per quote.** A retry after a lost response sends the same key and
///   body, so the server replays the first result instead of creating a second order. A new
///   quote gets a new key (the same key with another quote is refused as a mismatch).
/// - **`QUOTE_CHANGED`:** the refusal names a fresh quote; the customer sees it and confirms
///   again. An expired quote is re-priced by the server, so the app needs no clock of its own.
/// - **`QUOTE_ALREADY_USED`:** the order already exists (an earlier attempt succeeded), so the
///   customer goes to the order list instead of seeing an error.
/// - **A promo code** is kept for this checkout only. Every price with it is the server's; a code
///   that stopped working is said so next to the field, and the customer confirms the new total.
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
  final _codeField = TextEditingController();
  PaysWith _paysWith = PaysWith.unknown;
  final _paysWithField = TextEditingController();
  final _scroll = ScrollController();
  bool _paysWithError = false;

  /// What was last sent with the current key.
  ({String? paysWith, String instructions})? _sent;

  Set<PlaceOrderDtoDeliveryInstructionsItemValue> _instructions = const {};

  /// The code the shown quote was asked with.
  String? _code;
  String? _codeError;
  bool _applying = false;

  @override
  void initState() {
    super.initState();
    _requote();
  }

  @override
  void dispose() {
    _codeField.dispose();
    _paysWithField.dispose();
    _scroll.dispose();
    super.dispose();
  }

  /// A quote with the kept code. A refused code is dropped, said next to the field, and the
  /// quote is the one without it.
  Future<QuoteDto> _quoteWithCode(String addressId, AppStrings s) async {
    final orders = ref.read(orderRepositoryProvider);
    try {
      return await orders.quote(addressId, promoCode: _code);
    } on ServerRejection catch (e) {
      if (_code == null || !e.code.startsWith('PROMO_CODE_')) rethrow;
      _code = null;
      _codeError = failureMessage(e, s);
      return orders.quote(addressId);
    }
  }

  /// Applies [code], or removes the kept one when null. A refusal leaves the shown quote as it is.
  Future<void> _useCode(String? code) async {
    final addressId = _addressId;
    if (addressId == null || _applying || _busy) return;
    final s = AppStrings.of(context);
    setState(() {
      _applying = true;
      _codeError = null;
      _error = null;
    });
    try {
      final quote = await ref
          .read(orderRepositoryProvider)
          .quote(addressId, promoCode: code);
      if (!mounted) return;
      setState(() {
        _code = code;
        if (code == null) _codeField.clear();
        _adopt(quote, changed: false);
      });
    } catch (error) {
      if (mounted) setState(() => _codeError = failureMessage(error, s));
    } finally {
      if (mounted) setState(() => _applying = false);
    }
  }

  void _applyTyped() {
    final typed = _codeField.text.trim().toUpperCase();
    if (typed.isEmpty) return;
    _codeField.text = typed;
    _useCode(typed);
  }

  void _adopt(QuoteDto quote, {required bool changed}) {
    _quote = quote;
    _idempotencyKey = newRequestId();
    _sent = null;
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
      if (!mounted) return;
      final quote = await _quoteWithCode(address.id, AppStrings.of(context));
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

  /// Another address is another price, and maybe a store that does not deliver there: the quote
  /// is asked for again. The address list has already dealt with a cart that does not fit.
  Future<void> _changeAddress() async {
    await context.push(Routes.addresses);
    if (!mounted) return;
    final chosen = ref.read(deliveryAddressProvider).value?.id;
    if (chosen != _addressId) await _requote();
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
    var key = _idempotencyKey;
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

    final paysWith = paysWithMinor(
      _paysWith,
      _paysWithField.text,
      payableMinor: quote.payableMinor,
      exponent: store.currency.exponent.toInt(),
    );
    if (!paysWith.valid) {
      // Said on the field, which is the last thing in the list: a line in the bottom bar would
      // not fit a small phone, and a snack bar would cover the button.
      setState(() => _paysWithError = true);
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_scroll.hasClients) {
          _scroll.jumpTo(_scroll.position.maxScrollExtent);
        }
      });
      return;
    }
    // In a fixed order, so that the same choice is the same request.
    final instructions = [
      for (final v in PlaceOrderDtoDeliveryInstructionsItemValue.values)
        if (_instructions.contains(v)) v,
    ];
    // Another amount or instruction is another request. The quote can still only be used once.
    final sending = (
      paysWith: paysWith.minor,
      instructions: instructions.map((v) => v.value).join(','),
    );
    if (_sent != null && _sent != sending) {
      key = _idempotencyKey = newRequestId();
    }
    _sent = sending;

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
            customerPaysWithMinor: paysWith.minor,
            deliveryInstructions: instructions,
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
          // With a code, ask again with it: a code that stopped working then says why.
          final fresh = freshId == null || _code != null
              ? await _quoteWithCode(_addressId!, s)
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
      // The store took its own couriers after the quote: drop the code and show the new total.
      case 'PROMO_CODE_STORE_COURIER':
        try {
          final fresh = await _quoteWithCode(_addressId!, s);
          if (mounted) setState(() => _adopt(fresh, changed: true));
        } catch (error) {
          if (mounted) setState(() => _error = failureMessage(error, s));
        }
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
    Widget row(String label, String minor, {bool always = false}) {
      if (!always && isZeroMinor(minor)) return const SizedBox.shrink();
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 2),
        // With large text the amount moves under its label instead of overflowing.
        child: _Spread(
          start: Text(
            label,
            style: TextStyle(color: theme.colorScheme.onSurfaceVariant),
          ),
          end: Text(money(minor)),
        ),
      );
    }

    final address = ref.watch(deliveryAddressProvider).value;
    const gap = SizedBox(height: WasselSpace.s3);
    return Column(
      children: [
        Expanded(
          child: ListView(
            controller: _scroll,
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
            children: [
              if (address != null) ...[
                CheckoutAddress(
                  address: address,
                  onChange: _busy || _applying ? null : _changeAddress,
                ),
                gap,
                DeliveryInstructionsSection(
                  chosen: _instructions,
                  enabled: !_busy,
                  onChanged: (v) => setState(() => _instructions = v),
                ),
                gap,
              ],
              Panel(
                title: localizedName(s, store.name, store.nameAr),
                child: Column(
                  children: [
                    for (final line in q.lines)
                      OrderLine(
                        quantity: line.quantity.toInt(),
                        name: localizedName(
                          s,
                          line.productName,
                          line.productNameAr,
                        ),
                        choices: [
                          if (line.variantName != null) line.variantName!,
                          ...line.options.map((o) => o.name),
                        ],
                        amount: money(line.lineTotalMinor),
                      ),
                  ],
                ),
              ),
              SellerLine(
                storeName: q.storeName,
                storeNameAr: q.storeNameAr,
                provider: q.deliveryProvider.toJson(),
              ),
              gap,
              if (store.type.asksMissingItems) ...[
                Panel(
                  title: s.missingItemsTitle,
                  child: RadioGroup<PlaceOrderDtoMissingItemsPolicy>(
                    groupValue: _missingItems,
                    onChanged: (v) => setState(() => _missingItems = v),
                    child: Column(
                      children: [
                        RadioListTile(
                          contentPadding: EdgeInsets.zero,
                          value:
                              PlaceOrderDtoMissingItemsPolicy.removeAndContinue,
                          title: Text(s.missingRemove),
                        ),
                        RadioListTile(
                          contentPadding: EdgeInsets.zero,
                          value: PlaceOrderDtoMissingItemsPolicy.askMe,
                          title: Text(s.missingAsk),
                        ),
                        RadioListTile(
                          contentPadding: EdgeInsets.zero,
                          value: PlaceOrderDtoMissingItemsPolicy.cancelOrder,
                          title: Text(s.missingCancel),
                        ),
                      ],
                    ),
                  ),
                ),
                gap,
              ],
              Panel(child: _codeSection(s, q)),
              gap,
              Panel(
                title: s.orderSummary,
                child: Column(
                  children: [
                    row(s.subtotal, q.itemsSubtotalMinor, always: true),
                    if (q.discount case final discount?)
                      row(
                        s.discountNamed(
                          localizedName(s, discount.label, discount.labelAr),
                        ),
                        '-${discount.amountMinor}',
                      )
                    else
                      row(s.discount, q.discountMinor),
                    row(s.deliveryFee, q.deliveryFeeMinor, always: true),
                    row(s.serviceFee, q.serviceFeeMinor),
                    row(s.tax, q.taxMinor),
                    row(s.cashRounding, q.cashRoundingMinor),
                    const Divider(height: 24),
                    Row(
                      children: [
                        Icon(
                          Icons.payments_outlined,
                          color: context.palette.success,
                        ),
                        const SizedBox(width: WasselSpace.s3),
                        Expanded(child: Text(s.payCash)),
                      ],
                    ),
                  ],
                ),
              ),
              gap,
              PaysWithSection(
                choice: _paysWith,
                amount: _paysWithField,
                showError: _paysWithError,
                enabled: !_busy,
                onChanged: (v) => setState(() {
                  _paysWith = v;
                  _paysWithError = false;
                  _error = null;
                }),
              ),
            ],
          ),
        ),
        // The amount to pay, and that it changed, stand beside the button that agrees to it.
        ActionBar(
          children: [
            if (_changed) ...[
              Notice(
                icon: Icons.price_change_outlined,
                message: s.quoteChanged,
              ),
              gap,
            ],
            ErrorText(_error),
            _Spread(
              start: Text(s.total, style: theme.textTheme.titleMedium),
              end: Text(
                money(q.payableMinor),
                style: theme.textTheme.titleLarge,
              ),
            ),
            const SizedBox(height: WasselSpace.s2),
            BusyButton(
              label: s.placeOrder,
              busy: _busy || _applying,
              onPressed: () => _place(store),
            ),
          ],
        ),
      ],
    );
  }

  Widget _codeSection(AppStrings s, QuoteDto q) {
    final theme = Theme.of(context);
    final applied = _code;
    final notice = s.promoNotice(q.promoNotice?.toJson());
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (applied == null)
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: TextField(
                  key: const Key('promo-code'),
                  controller: _codeField,
                  // A code is Latin letters and digits, also in the Arabic layout.
                  textDirection: TextDirection.ltr,
                  textCapitalization: TextCapitalization.characters,
                  autocorrect: false,
                  enabled: !_busy,
                  maxLength: 20,
                  decoration: InputDecoration(
                    labelText: s.promoCode,
                    counterText: '',
                  ),
                  onSubmitted: (_) => _applyTyped(),
                ),
              ),
              const SizedBox(width: 8),
              OutlinedButton(
                key: const Key('apply-code'),
                onPressed: _applying || _busy ? null : _applyTyped,
                child: _applying
                    ? const SizedBox.square(
                        dimension: 20,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : Text(s.applyCode),
              ),
            ],
          )
        else
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: 8,
            children: [
              Text(
                applied,
                textDirection: TextDirection.ltr,
                style: theme.textTheme.titleSmall,
              ),
              TextButton(
                key: const Key('remove-code'),
                onPressed: _applying || _busy ? null : () => _useCode(null),
                child: Text(s.removeCode),
              ),
            ],
          ),
        if (notice != null) Text(notice, style: theme.textTheme.bodySmall),
        ErrorText(_codeError),
      ],
    );
  }
}

/// [start] and [end] at the two sides, on two lines when one is too narrow.
class _Spread extends StatelessWidget {
  const _Spread({required this.start, required this.end});

  final Widget start;
  final Widget end;

  @override
  Widget build(BuildContext context) => SizedBox(
    width: double.infinity,
    child: Wrap(
      alignment: WrapAlignment.spaceBetween,
      spacing: 8,
      children: [start, end],
    ),
  );
}
