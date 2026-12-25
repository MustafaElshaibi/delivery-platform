import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../shop_providers.dart';
import 'order_screens.dart';

/// One Idempotency-Key per order and answer as shown (the whole request), kept while the app
/// runs: sending again after a lost response replays the first result.
final _answerKeysProvider =
    Provider<Map<(String, Object, String, String?), String>>((ref) => {});

/// Orders the customer answered on this device, to confirm it in words.
class _JustAnswered extends Notifier<Set<String>> {
  @override
  Set<String> build() => const {};

  void add(String orderId) => state = {...state, orderId};
}

final _justAnsweredProvider = NotifierProvider<_JustAnswered, Set<String>>(
  _JustAnswered.new,
);

/// The cash of an order (T-PAY-CASH-005): what the customer said they would pay with, and, once
/// the courier recorded the cash, whether that is right. Every amount is the server's. Nothing
/// is shown until the store (and so the currency) is loaded.
class OrderCashSection extends ConsumerWidget {
  const OrderCashSection({super.key, required this.order});

  final OrderDto order;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final store = ref.watch(storeProvider(order.storeId)).value;
    if (store == null) return const SizedBox.shrink();
    final s = AppStrings.of(context);
    String money(String minor) => formatMoney(
      minor,
      exponent: store.currency.exponent.toInt(),
      currency: order.currency,
    );
    final check = order.cashCheck;
    final paysWith = order.customerPaysWithMinor;
    final showCard = check != null && (check.answer != null || check.canAnswer);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (paysWith != null && check == null) ...[
          const SizedBox(height: WasselSpace.s3),
          Text(
            order.customerPaysExact
                ? s.paysExactLine
                : s.paysWithLine(money(paysWith)),
            key: const Key('order-pays-with'),
          ),
        ],
        if (showCard) ...[
          const SizedBox(height: WasselSpace.s3),
          _CashAnswerCard(
            key: ValueKey('cash-${order.id}-${check.recordedMinor}'),
            orderId: order.id,
            check: check,
            exponent: store.currency.exponent.toInt(),
            money: money,
          ),
        ],
      ],
    );
  }
}

class _CashAnswerCard extends ConsumerStatefulWidget {
  const _CashAnswerCard({
    super.key,
    required this.orderId,
    required this.check,
    required this.exponent,
    required this.money,
  });

  final String orderId;
  final OrderDtoCashCheck check;
  final int exponent;
  final String Function(String minor) money;

  @override
  ConsumerState<_CashAnswerCard> createState() => _CashAnswerCardState();
}

class _CashAnswerCardState extends ConsumerState<_CashAnswerCard> {
  final _paid = TextEditingController();
  bool _typing = false;
  bool _busy = false;
  bool _invalid = false;
  String? _error;

  @override
  void dispose() {
    _paid.dispose();
    super.dispose();
  }

  void _sendPaid() {
    final minor = parseMoneyInput(_paid.text, exponent: widget.exponent);
    if (minor == null ||
        BigInt.parse(minor) == BigInt.parse(widget.check.recordedMinor)) {
      setState(() => _invalid = true);
      return;
    }
    _send(CashAnswerBodyDtoAnswer.wrong, minor);
  }

  Future<void> _send(CashAnswerBodyDtoAnswer answer, [String? paid]) async {
    if (_busy) return;
    final s = AppStrings.of(context);
    final orderId = widget.orderId;
    final recorded = widget.check.recordedMinor;
    final key = ref.read(_answerKeysProvider).putIfAbsent((
      orderId,
      answer,
      recorded,
      paid,
    ), newRequestId);
    // The customer may leave meanwhile: the order must still be read again.
    final providers = ProviderScope.containerOf(context, listen: false);
    final answered = ref.read(_justAnsweredProvider.notifier);
    setState(() {
      _busy = true;
      _invalid = false;
      _error = null;
    });
    try {
      await ref
          .read(orderRepositoryProvider)
          .answerCash(
            orderId: orderId,
            answer: answer,
            recordedMinor: recorded,
            customerAmountMinor: paid,
            idempotencyKey: key,
          );
      answered.add(orderId);
      providers.invalidate(orderProvider(orderId));
    } catch (error) {
      final failure = toApiFailure(error);
      // Answered elsewhere, too late, or the amount changed: show what the order says now.
      if (failure is ServerRejection && failure.statusCode == 409) {
        providers.invalidate(orderProvider(orderId));
      }
      if (mounted) setState(() => _error = failureMessage(error, s));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  String _said(AppStrings s) {
    final check = widget.check;
    final money = widget.money;
    return switch (check.answer) {
      OrderCashCheckDtoAnswer.correct => s.cashSaidCorrect(
        money(check.recordedMinor),
      ),
      OrderCashCheckDtoAnswer.tip => s.cashSaidTip(
        money(check.tipAmountMinor ?? check.differenceMinor),
      ),
      OrderCashCheckDtoAnswer.notTip => s.cashSaidNotTip(
        money(check.differenceMinor),
      ),
      OrderCashCheckDtoAnswer.wrong => s.cashSaidWrong(
        money(check.customerAmountMinor ?? '0'),
      ),
      _ => '',
    };
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final check = widget.check;
    final extra = BigInt.parse(check.differenceMinor) > BigInt.zero;
    final justAnswered = ref
        .watch(_justAnsweredProvider)
        .contains(widget.orderId);
    Widget button(String key, String label, VoidCallback onPressed) => Padding(
      padding: const EdgeInsets.only(top: WasselSpace.s2),
      child: OutlinedButton(
        key: Key(key),
        onPressed: _busy ? null : onPressed,
        child: Text(label, textAlign: TextAlign.center),
      ),
    );
    return Panel(
      key: const Key('cash-answer-card'),
      title: s.cashCardTitle,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (check.answer != null) ...[
            if (justAnswered)
              Semantics(
                liveRegion: true,
                child: Text(
                  s.cashSaved,
                  key: const Key('cash-answer-saved'),
                  style: theme.textTheme.titleSmall,
                ),
              ),
            Text(_said(s), key: const Key('cash-answer-said')),
          ] else ...[
            Text(
              extra
                  ? s.cashExtraQuestion(widget.money(check.differenceMinor))
                  : s.cashQuestion(widget.money(check.recordedMinor)),
              key: const Key('cash-answer-question'),
              style: theme.textTheme.titleSmall,
            ),
            if (extra) ...[
              if (check.canTip)
                button(
                  'cash-answer-tip',
                  s.cashTip,
                  () => _send(CashAnswerBodyDtoAnswer.tip),
                ),
              button(
                'cash-answer-not-tip',
                s.cashNotTip,
                () => _send(CashAnswerBodyDtoAnswer.notTip),
              ),
            ] else
              button(
                'cash-answer-correct',
                s.cashCorrect,
                () => _send(CashAnswerBodyDtoAnswer.correct),
              ),
            button(
              'cash-answer-wrong',
              s.cashOtherAmount,
              () => setState(() => _typing = true),
            ),
            if (_typing) ...[
              const SizedBox(height: WasselSpace.s3),
              TextField(
                key: const Key('cash-answer-amount'),
                controller: _paid,
                enabled: !_busy,
                textDirection: TextDirection.ltr,
                keyboardType: const TextInputType.numberWithOptions(
                  decimal: true,
                ),
                decoration: InputDecoration(
                  labelText: s.cashPaidField,
                  errorText: _invalid
                      ? s.cashPaidInvalid(widget.money(check.recordedMinor))
                      : null,
                  errorMaxLines: 4,
                ),
              ),
              const SizedBox(height: WasselSpace.s2),
              FilledButton(
                key: const Key('cash-answer-send'),
                onPressed: _busy ? null : _sendPaid,
                child: Text(s.cashSend),
              ),
            ],
          ],
          if (_error != null)
            Semantics(
              liveRegion: true,
              child: Text(
                _error!,
                key: const Key('cash-answer-error'),
                style: TextStyle(color: theme.colorScheme.error),
              ),
            ),
        ],
      ),
    );
  }
}
