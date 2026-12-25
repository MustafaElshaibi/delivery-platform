import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';
import '../../shared/widgets/ui.dart';

/// What the server asks and has for today; null when the market does not use it or for a
/// merchant courier.
final ownChangeProvider =
    FutureProvider.autoDispose<CourierOwnChangeMineResponse200Data?>((
      ref,
    ) async {
      final api = ref.watch(mobileApiProvider);
      return (await callApi(() => api.api.couriers.courierOwnChangeMine()))
          .data;
    }, retry: (_, _) => null);

/// The courier's own change money (D-074f): optional, declared, never platform cash and never a
/// condition for going on duty. Loading, an error or "not used here" show nothing.
class OwnChangeCard extends ConsumerStatefulWidget {
  const OwnChangeCard({super.key});

  @override
  ConsumerState<OwnChangeCard> createState() => _OwnChangeCardState();
}

class _OwnChangeCardState extends ConsumerState<OwnChangeCard> {
  final _amount = TextEditingController();
  bool _busy = false;
  bool _invalid = false;
  String? _error;

  @override
  void dispose() {
    _amount.dispose();
    super.dispose();
  }

  Future<void> _save(CourierOwnChangeMineResponse200Data view) async {
    final s = AppStrings.of(context);
    final minor = parseMoneyInput(
      _amount.text,
      exponent: view.currencyExponent.toInt(),
    );
    final maximum = view.maximumMinor!;
    if (minor == null || BigInt.parse(minor) > BigInt.parse(maximum)) {
      setState(() => _invalid = true);
      return;
    }
    setState(() {
      _busy = true;
      _invalid = false;
      _error = null;
    });
    try {
      final api = ref.read(mobileApiProvider);
      await callApi(
        () => api.api.couriers.courierOwnChangeDeclare(
          body: DeclareOwnChangeDto(amountMinor: minor),
        ),
      );
      if (!mounted) return;
      _amount.clear();
      ref.invalidate(ownChangeProvider);
    } catch (error) {
      if (mounted) setState(() => _error = failureMessage(error, s));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final view = ref.watch(ownChangeProvider).value;
    final maximum = view?.maximumMinor;
    if (view == null || maximum == null) return const SizedBox.shrink();
    final s = AppStrings.of(context).change;
    final theme = Theme.of(context);
    String money(String minor) => formatMoney(
      minor,
      exponent: view.currencyExponent.toInt(),
      currency: view.currency,
    );
    final declared = view.declaredMinor;
    final at = view.declaredAt?.toLocal();
    return Padding(
      padding: const EdgeInsets.only(bottom: WasselSpace.s3),
      child: Panel(
        key: const Key('own-change-card'),
        title: s.ownTitle,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(s.ownHelp, style: theme.textTheme.bodySmall),
            if (declared != null && at != null) ...[
              const SizedBox(height: WasselSpace.s2),
              Semantics(
                liveRegion: true,
                child: Text(
                  s.ownDeclared(
                    money(declared),
                    MaterialLocalizations.of(context)
                        .formatTimeOfDay(TimeOfDay.fromDateTime(at)),
                  ),
                  key: const Key('own-change-declared'),
                  style: theme.textTheme.titleSmall,
                ),
              ),
            ],
            const SizedBox(height: WasselSpace.s3),
            TextField(
              key: const Key('own-change-amount'),
              controller: _amount,
              enabled: !_busy,
              textDirection: TextDirection.ltr,
              keyboardType: const TextInputType.numberWithOptions(
                decimal: true,
              ),
              decoration: InputDecoration(
                labelText: s.ownField,
                helperText: s.ownMaximum(money(maximum)),
                helperMaxLines: 3,
                errorText: _invalid ? s.ownInvalid : null,
                errorMaxLines: 3,
              ),
            ),
            if (_error != null) ...[
              const SizedBox(height: WasselSpace.s2),
              Text(_error!, style: TextStyle(color: theme.colorScheme.error)),
            ],
            const SizedBox(height: WasselSpace.s3),
            OutlinedButton(
              key: const Key('own-change-save'),
              onPressed: _busy ? null : () => _save(view),
              child: ButtonLabel(s.ownSave, busy: _busy),
            ),
          ],
        ),
      ),
    );
  }
}
