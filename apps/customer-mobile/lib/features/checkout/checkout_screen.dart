import 'dart:async';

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
import '../later/later_strings.dart';
import '../later/window_picker.dart';
import '../orders/arrival_time.dart';
import '../orders/order_tracking.dart';
import '../orders/seller_line.dart';
import '../payment/order_payment_card.dart';
import '../payment/payment_method_section.dart';
import '../payment/payment_strings.dart';
import '../shop_providers.dart';
import 'checkout_address.dart';
import 'delivery_instructions.dart';
import 'pays_with.dart';

/// Review the server's quote for the cart and place the order.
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
/// - **A later time** (T-ORDER-011) is offered only when the store says so. A chosen time that
///   stops working never turns into an order for now: the order button goes away and the
///   customer chooses again. The cart is not touched.
/// - **Card** (T-PAYMENT-010) is offered only when the quote says so, and for an order for now
///   (D-113). Another method is another quote. The order is placed first; its payment page opens
///   then, and the order screen can open it again.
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

  /// Whether the quotes are asked for paying by card.
  bool _online = false;

  /// Why the method is not the one asked for.
  String? _methodNotice;

  /// The code the shown quote was asked with.
  String? _code;
  String? _codeError;
  bool _applying = false;

  /// What the store offers for later; null while unknown.
  CheckoutWindowsDto? _offer;
  String? _storeId;

  /// The delivery time the quotes are asked for; null: now.
  DateTime? _windowStart;

  /// Set while there is no price to confirm until the customer chooses a time.
  _Choosing? _choosing;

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

  /// A quote with the kept code and method. A method the server refuses is changed to the other
  /// one when that is possible, and said.
  Future<QuoteDto> _quoteWithCode(String addressId, AppStrings s) async {
    try {
      return await _quoteForMethod(addressId, s);
    } on ServerRejection catch (e) {
      if (_online && e.code == 'PAYMENT_METHOD_UNAVAILABLE') {
        _online = false;
        _methodNotice = PaymentStrings.forLocale(s.locale).notNow;
      } else if (!_online &&
          _windowStart == null &&
          e.details.any(
            (d) => d.field == 'alternative' && d.issue == 'ONLINE',
          )) {
        _online = true;
        _methodNotice = failureMessage(e, s);
      } else {
        rethrow;
      }
      return _quoteForMethod(addressId, s);
    }
  }

  /// A refused code is dropped, said next to the field, and the quote is the one without it.
  Future<QuoteDto> _quoteForMethod(String addressId, AppStrings s) async {
    final orders = ref.read(orderRepositoryProvider);
    final start = _windowStart;
    try {
      return await orders.quote(
        addressId,
        online: _online,
        promoCode: _code,
        windowStartsAt: start,
      );
    } on ServerRejection catch (e) {
      if (_code == null || !e.code.startsWith('PROMO_CODE_')) rethrow;
      _code = null;
      _codeError = failureMessage(e, s);
      return orders.quote(addressId, online: _online, windowStartsAt: start);
    }
  }

  /// Null when it cannot be read; checkout then offers nothing for later.
  Future<CheckoutWindowsDto?> _readWindows(String? storeId) async {
    if (storeId == null) return null;
    try {
      return await ref.read(orderRepositoryProvider).windows(storeId);
    } catch (_) {
      return null;
    }
  }

  /// A refusal that is about the time asked for: the customer chooses again.
  bool _aboutTime(ServerRejection e) =>
      const {
        'LATER_ORDERS_UNAVAILABLE',
        'DELIVERY_WINDOW_UNAVAILABLE',
        'DELIVERY_WINDOW_FULL',
        'CASH_LATER_ORDER_NOT_ELIGIBLE',
        'LATER_ORDER_LIMIT',
      }.contains(e.code) ||
      (_windowStart != null && e.code == 'PAYMENT_METHOD_UNAVAILABLE');

  /// Takes the price away and asks for a time, with fresh windows. [picker] is false when no
  /// other time would help.
  Future<void> _chooseAgain(String message, {bool picker = true}) async {
    ref.read(laterChoiceProvider.notifier).clear();
    _windowStart = null;
    final offer = await _readWindows(_storeId);
    if (!mounted) return;
    setState(() {
      _offer = offer ?? _offer;
      _quote = null;
      _loadError = null;
      _error = null;
      _choosing = _Choosing(message, picker: picker);
    });
  }

  Future<void> _timeRefused(ServerRejection e, AppStrings s) {
    final t = LaterStrings.of(s.locale.languageCode);
    final payment = e.code == 'PAYMENT_METHOD_UNAVAILABLE';
    return _chooseAgain(
      payment ? t.cashOnly : failureMessage(e, s),
      picker:
          !payment &&
          (e.code == 'DELIVERY_WINDOW_UNAVAILABLE' ||
              e.code == 'DELIVERY_WINDOW_FULL'),
    );
  }

  /// Prices the cart for [start] (null: now). A refusal that is not about the time leaves what
  /// is shown, with the reason.
  Future<void> _useTime(DateTime? start) async {
    final addressId = _addressId;
    if (addressId == null || _applying || _busy) return;
    final s = AppStrings.of(context);
    final before = _windowStart;
    final wasOnline = _online;
    setState(() {
      _applying = true;
      _error = null;
      _methodNotice = null;
      _windowStart = start;
      // D-113: an order for a later time is paid in cash.
      if (start != null) _online = false;
    });
    try {
      final quote = await _quoteWithCode(addressId, s);
      if (!mounted) return;
      if (quote.deliveryWindow?.startsAt != start) {
        await _chooseAgain(LaterStrings.of(s.locale.languageCode).choiceGone);
        return;
      }
      final storeId = _storeId;
      final choice = ref.read(laterChoiceProvider.notifier);
      if (start == null || storeId == null) {
        choice.clear();
      } else {
        choice.choose(storeId, start);
      }
      setState(() {
        _choosing = null;
        _adopt(quote, changed: false);
      });
    } catch (error) {
      if (!mounted) return;
      if (error is ServerRejection && _aboutTime(error)) {
        await _timeRefused(error, s);
        return;
      }
      setState(() {
        _windowStart = before;
        _online = wasOnline;
        final message = failureMessage(error, s);
        if (_choosing case final choosing?) {
          _choosing = _Choosing(message, picker: choosing.picker);
        } else {
          _error = message;
        }
      });
    } finally {
      if (mounted) setState(() => _applying = false);
    }
  }

  /// The sheet with the times as they are now.
  Future<void> _pickTime() async {
    if (_applying || _busy) return;
    final s = AppStrings.of(context);
    final t = LaterStrings.of(s.locale.languageCode);
    setState(() {
      _applying = true;
      _error = null;
    });
    final offer = await _readWindows(_storeId);
    if (!mounted) return;
    setState(() {
      _applying = false;
      _offer = offer ?? _offer;
      if (offer == null) _error = s.loadFailed;
    });
    if (offer == null) return;
    if (!offer.offered) {
      setState(() => _error = t.laterUnavailable);
      // A chosen time cannot be kept: ask again.
      if (_windowStart != null) {
        await _chooseAgain(t.laterUnavailable, picker: false);
      }
      return;
    }
    if (offer.windows.isEmpty) return;
    final picked = await showWindowSheet(
      context,
      windows: offer.windows,
      strings: t,
      selected: _windowStart,
    );
    if (picked != null && mounted) await _useTime(picked.startsAt);
  }

  /// Prices the cart for the other way of paying. A failure leaves what is shown.
  Future<void> _useMethod(bool online) async {
    final addressId = _addressId;
    if (addressId == null || _applying || _busy) return;
    final s = AppStrings.of(context);
    final before = _online;
    setState(() {
      _applying = true;
      _error = null;
      _methodNotice = null;
      _online = online;
    });
    try {
      final quote = await _quoteWithCode(addressId, s);
      if (mounted) setState(() => _adopt(quote, changed: false));
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _online = before;
        _error = failureMessage(error, s);
      });
    } finally {
      if (mounted) setState(() => _applying = false);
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
          .quote(
            addressId,
            online: _online,
            promoCode: code,
            windowStartsAt: _windowStart,
          );
      if (!mounted) return;
      setState(() {
        _code = code;
        if (code == null) _codeField.clear();
        _adopt(quote, changed: false);
      });
    } catch (error) {
      if (!mounted) return;
      if (error is ServerRejection && _aboutTime(error)) {
        await _timeRefused(error, s);
        return;
      }
      setState(() => _codeError = failureMessage(error, s));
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
      _choosing = null;
      _windowStart = null;
      _methodNotice = null;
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
      // The cart is read only to know the store; checkout goes on without it.
      try {
        _storeId = (await ref.read(cartProvider.future)).storeId;
      } catch (_) {
        _storeId = null;
      }
      if (!mounted) return;
      _addressId = address.id;
      final s = AppStrings.of(context);
      final t = LaterStrings.of(s.locale.languageCode);
      // Asked beside the price: an order for now never waits for it.
      final offered = _readWindows(_storeId);
      final saved = ref.read(laterChoiceProvider);
      if (saved != null && saved.storeId == _storeId) {
        final offer = await offered;
        if (!mounted) return;
        // Unknown: the quote itself decides whether the time is still good.
        if (offer != null &&
            !(offer.offered &&
                offer.windows.any((w) => w.startsAt == saved.startsAt))) {
          await _chooseAgain(
            offer.offered ? t.choiceGone : t.laterUnavailable,
            picker: offer.offered,
          );
          return;
        }
        _offer = offer;
        _windowStart = saved.startsAt;
      }
      final QuoteDto quote;
      try {
        quote = await _quoteWithCode(address.id, s);
      } on ServerRejection catch (e) {
        if (!mounted) return;
        if (_aboutTime(e)) return await _timeRefused(e, s);
        // Not open for now: still open for later, when the store offers that.
        if (_windowStart == null &&
            (e.code == 'STORE_CLOSED' || e.code == 'STORE_BUSY')) {
          final offer = await offered;
          if (!mounted) return;
          if (offer != null && offer.offered) {
            return setState(() {
              _offer = offer;
              _choosing = _Choosing(t.closedChoose);
            });
          }
        }
        rethrow;
      }
      if (!mounted) return;
      setState(() => _adopt(quote, changed: false));
      final offer = await offered;
      if (mounted && offer != null) setState(() => _offer = offer);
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

    final online = _online;
    final paysWith = online
        ? (minor: null, valid: true)
        : paysWithMinor(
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
            online: online,
            missingItemsPolicy: store.type.asksMissingItems
                ? _missingItems
                : null,
            customerPaysWithMinor: paysWith.minor,
            deliveryInstructions: instructions,
          );
      providers.invalidate(cartProvider);
      providers.read(laterChoiceProvider.notifier).clear();
      final push = ref.read(pushProvider);
      if (push != null) unawaited(push.requestPermissionOnce());
      if (mounted) context.go(Routes.order(order.id));
      if (online) {
        // The order exists whatever happens here: its screen offers to pay again.
        unawaited(
          openPaymentPage(providers, order.id).catchError((_) => false),
        );
      }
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
    if (_aboutTime(e)) return _timeRefused(e, s);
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
          if (mounted) await _adoptChanged(fresh, s);
        } catch (error) {
          await _requoteFailed(error, s);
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
          if (mounted) await _adoptChanged(fresh, s);
        } catch (error) {
          await _requoteFailed(error, s);
        }
      default:
        if (!mounted) return;
        _reloadCartIfRefused(e);
        setState(() => _error = failureMessage(e, s));
    }
  }

  /// The new price to confirm, only when it is for the time the customer chose.
  Future<void> _adoptChanged(QuoteDto fresh, AppStrings s) async {
    if (fresh.deliveryWindow?.startsAt != _windowStart) {
      return _chooseAgain(LaterStrings.of(s.locale.languageCode).choiceGone);
    }
    setState(() => _adopt(fresh, changed: true));
  }

  Future<void> _requoteFailed(Object error, AppStrings s) async {
    if (!mounted) return;
    if (error is ServerRejection && _aboutTime(error)) {
      return _timeRefused(error, s);
    }
    setState(() => _error = failureMessage(error, s));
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
        (null, _) when _choosing != null => _choose(context, s, _choosing!),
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
    final t = LaterStrings.of(s.locale.languageCode);
    final window = q.deliveryWindow;
    final windowText = window == null
        ? null
        : storeWindow(
            localDate: window.localDate,
            localStart: window.localStart,
            localEnd: window.localEnd,
            languageCode: t.languageCode,
          );
    final pay = PaymentStrings.of(context);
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
              ],
              if ((_offer?.offered ?? false) || _windowStart != null) ...[
                _whenPanel(t, store, windowText),
                gap,
              ],
              if (q.arrival case final arrival?) ...[
                ArrivalPanel(
                  fromMinutes: arrival.fromMinutes,
                  toMinutes: arrival.toMinutes,
                ),
                gap,
              ],
              if (address != null) ...[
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
                          _online
                              ? Icons.credit_card_rounded
                              : Icons.payments_outlined,
                          color: context.palette.success,
                        ),
                        const SizedBox(width: WasselSpace.s3),
                        Expanded(
                          child: Text(_online ? pay.paidOnline : s.payCash),
                        ),
                      ],
                    ),
                    if (window != null) _laterSummary(t, q, window, windowText),
                  ],
                ),
              ),
              if (q.onlineAvailable || _online) ...[
                gap,
                PaymentMethodSection(
                  online: _online,
                  enabled: !_busy && !_applying,
                  onChanged: _useMethod,
                ),
              ],
              if (!_online) ...[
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
            if (_methodNotice case final notice?) ...[
              Notice(key: const Key('method-notice'), message: notice),
              gap,
            ],
            ErrorText(_error),
            if (windowText != null) ...[
              Text(
                t.forTime(windowText),
                key: const Key('checkout-when'),
                style: theme.textTheme.titleSmall,
              ),
              const SizedBox(height: WasselSpace.s1),
            ],
            _Spread(
              start: Text(s.total, style: theme.textTheme.titleMedium),
              end: RollingText(
                money(q.payableMinor),
                style: theme.textTheme.titleLarge,
              ),
            ),
            const SizedBox(height: WasselSpace.s2),
            BusyButton(
              label: _online ? pay.orderAndPay : s.placeOrder,
              busy: _busy || _applying,
              onPressed: () => _place(store),
            ),
          ],
        ),
      ],
    );
  }

  /// Now or later. Shown only where the store offers later times.
  Widget _whenPanel(LaterStrings t, PublicStoreDto store, String? window) {
    final open = store.openNow.open;
    final none = _offer?.windows.isEmpty ?? false;
    final chosen = _windowStart != null;
    final free = !_applying && !_busy;
    return Panel(
      key: const Key('when-panel'),
      title: t.whenTitle,
      child: RadioGroup<bool>(
        groupValue: chosen,
        onChanged: (later) {
          if (later == null || !free) return;
          if (later) {
            _pickTime();
          } else {
            _useTime(null);
          }
        },
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            RadioListTile<bool>(
              key: const Key('when-now'),
              contentPadding: EdgeInsets.zero,
              value: false,
              enabled: open || !chosen,
              title: Text(t.now),
              subtitle: Text(open ? t.asSoonAsPossible : t.closedNow),
            ),
            RadioListTile<bool>(
              key: const Key('when-later'),
              contentPadding: EdgeInsets.zero,
              value: true,
              enabled: chosen || !none,
              title: Text(t.later),
              subtitle: Text(window ?? (none ? t.noTimes : t.chooseDayTime)),
            ),
            if (chosen)
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: TextButton(
                  key: const Key('change-time'),
                  onPressed: free ? _pickTime : null,
                  child: Text(t.changeTime),
                ),
              ),
          ],
        ),
      ),
    );
  }

  /// In the summary of a later order: when it comes and until when cancelling is free.
  Widget _laterSummary(
    LaterStrings t,
    QuoteDto q,
    QuoteDtoDeliveryWindow window,
    String? windowText,
  ) {
    final theme = Theme.of(context);
    final deadline = q.cancellationDeadline;
    // A window at the shortest notice leaves no time to cancel after acceptance.
    final until =
        deadline != null && deadline.isAfter(ref.read(trackingClockProvider)())
        ? storeMoment(
            deadline,
            startsAt: window.startsAt,
            localDate: window.localDate,
            localStart: window.localStart,
            languageCode: t.languageCode,
          )
        : null;
    return Column(
      key: const Key('later-summary'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Divider(height: 24),
        if (windowText != null) ...[
          Text(t.deliveryTime, style: theme.textTheme.bodySmall),
          Text(windowText, style: theme.textTheme.titleMedium),
          const SizedBox(height: WasselSpace.s2),
        ],
        Text(
          '${until == null ? t.freeUntilAccepted : t.freeUntil(until)} '
          '${t.afterThat}',
        ),
      ],
    );
  }

  /// No price yet: why, and what can be done about it. The cart stays as it is.
  Widget _choose(BuildContext context, AppStrings s, _Choosing choosing) {
    final t = LaterStrings.of(s.locale.languageCode);
    final storeId = _storeId;
    final store = storeId == null
        ? null
        : ref.watch(storeProvider(storeId)).value;
    final open = store?.openNow.open ?? false;
    final offer = _offer;
    const gap = SizedBox(height: WasselSpace.s3);
    return ListView(
      key: const Key('choose-time'),
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
      children: [
        Semantics(
          liveRegion: true,
          child: Notice(
            icon: Icons.schedule_rounded,
            message: choosing.message,
          ),
        ),
        gap,
        if (choosing.picker && offer != null && offer.offered) ...[
          Panel(
            title: t.chooseTitle,
            child: WindowPicker(
              windows: offer.windows,
              strings: t,
              onPick: _applying ? null : (w) => _useTime(w.startsAt),
            ),
          ),
          gap,
        ],
        if (open)
          OutlinedButton(
            key: const Key('order-now-instead'),
            onPressed: _applying ? null : () => _useTime(null),
            child: Text(t.orderNow),
          )
        else if (store != null)
          Text(t.closedOrderWhenOpen),
        gap,
        TextButton(
          key: const Key('choose-my-orders'),
          onPressed: () => context.go(Routes.orders),
          child: Text(s.myOrders),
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

/// Why checkout asks for a time, and whether another time would help.
class _Choosing {
  const _Choosing(this.message, {this.picker = true});

  final String message;
  final bool picker;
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
