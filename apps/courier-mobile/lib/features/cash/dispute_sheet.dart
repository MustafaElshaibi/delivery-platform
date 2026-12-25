import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';

/// What the courier says they handed in, when the recorded amount is wrong.
class HandInClaim {
  const HandInClaim(this.claimedMinor, this.note);

  final String claimedMinor;
  final String note;
}

/// Asks the amount and what happened, then asks once more; null when the courier backs out.
Future<HandInClaim?> showDisputeSheet(BuildContext context, HandInDto handIn) =>
    showModalBottomSheet<HandInClaim>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      useSafeArea: true,
      builder: (_) => _DisputeSheet(handIn),
    );

class _DisputeSheet extends StatefulWidget {
  const _DisputeSheet(this.handIn);

  final HandInDto handIn;

  @override
  State<_DisputeSheet> createState() => _DisputeSheetState();
}

class _DisputeSheetState extends State<_DisputeSheet> {
  final _amount = TextEditingController();
  final _note = TextEditingController();
  String? _amountProblem;
  String? _noteProblem;

  @override
  void dispose() {
    _amount.dispose();
    _note.dispose();
    super.dispose();
  }

  Future<void> _continue() async {
    final s = AppStrings.of(context).cash;
    final h = widget.handIn;
    final minor = parseMoneyInput(_amount.text, exponent: h.currencyExponent);
    final note = _note.text.trim();
    setState(() {
      _amountProblem = minor == null || minor.length > 16
          ? s.badAmount
          : minor == h.amountMinor
          ? s.sameAmount
          : null;
      _noteProblem = note.length < 3 ? s.noteRequired : null;
    });
    if (_amountProblem != null || _noteProblem != null) return;
    String money(String m) =>
        formatMoney(m, exponent: h.currencyExponent, currency: h.currency);
    final sure = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        scrollable: true,
        title: Text(s.sureTitle),
        content: Text(s.sure(money(minor!), money(h.amountMinor))),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialog).pop(false),
            child: Text(s.back),
          ),
          FilledButton(
            key: const Key('dispute-sure'),
            onPressed: () => Navigator.of(dialog).pop(true),
            child: Text(s.sureYes),
          ),
        ],
      ),
    );
    if (sure == true && mounted) {
      Navigator.of(context).pop(HandInClaim(minor!, note));
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context).cash;
    final h = widget.handIn;
    return Padding(
      padding: EdgeInsets.only(
        left: 20,
        right: 20,
        bottom: 20 + MediaQuery.viewInsetsOf(context).bottom,
      ),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(s.wrongTitle, style: Theme.of(context).textTheme.titleLarge),
            const SizedBox(height: WasselSpace.s2),
            Text(
              s.recorded(
                formatMoney(
                  h.amountMinor,
                  exponent: h.currencyExponent,
                  currency: h.currency,
                ),
              ),
            ),
            const SizedBox(height: WasselSpace.s3),
            TextField(
              key: const Key('dispute-amount'),
              controller: _amount,
              keyboardType: const TextInputType.numberWithOptions(
                decimal: true,
              ),
              textDirection: TextDirection.ltr,
              decoration: InputDecoration(
                labelText: s.claimed,
                suffixText: h.currency,
                errorText: _amountProblem,
                errorMaxLines: 3,
              ),
            ),
            const SizedBox(height: WasselSpace.s3),
            TextField(
              key: const Key('dispute-note'),
              controller: _note,
              maxLength: 500,
              minLines: 2,
              maxLines: 4,
              decoration: InputDecoration(
                labelText: s.note,
                errorText: _noteProblem,
                errorMaxLines: 3,
              ),
            ),
            const SizedBox(height: WasselSpace.s3),
            FilledButton(
              key: const Key('dispute-continue'),
              onPressed: _continue,
              child: Text(s.send),
            ),
          ],
        ),
      ),
    );
  }
}
