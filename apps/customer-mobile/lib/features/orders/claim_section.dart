import 'dart:typed_data';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:dp_mobile_core/photo.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../shop_providers.dart';
import 'claim_repository.dart';
import 'claim_strings.dart';

/// Wrong or missing items of a delivered order (T-PAYMENT-009): report, photo and status.
/// Shows nothing unless the server offers a report or already holds one.
class OrderClaimsSection extends ConsumerWidget {
  const OrderClaimsSection({super.key, required this.order});

  final OrderDto order;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final view = ref.watch(orderClaimsProvider(order.id)).value;
    final store = ref.watch(storeProvider(order.storeId)).value;
    if (view == null || store == null) return const SizedBox.shrink();
    if (!view.canClaim && view.claims.isEmpty) return const SizedBox.shrink();
    final s = AppStrings.of(context);
    final c = ClaimStrings.of(s.locale.languageCode);
    String money(String minor) => formatMoney(
      minor,
      exponent: store.currency.exponent.toInt(),
      currency: view.currency,
    );
    final deadline = view.deadline;
    return Padding(
      padding: const EdgeInsets.only(top: WasselSpace.s3),
      child: Panel(
        key: const Key('claims-panel'),
        title: c.title,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            for (final claim in view.claims)
              _Claim(key: ValueKey(claim.id), claim: claim, money: money),
            if (view.canClaim) ...[
              if (deadline != null) Text(c.deadline(_when(context, deadline))),
              const SizedBox(height: WasselSpace.s2),
              OutlinedButton(
                key: const Key('claim-start'),
                onPressed: () => Navigator.of(context).push(
                  MaterialPageRoute<void>(
                    builder: (_) => ClaimFormScreen(orderId: order.id),
                  ),
                ),
                child: Text(c.report),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

String _when(BuildContext context, DateTime time) {
  final local = time.toLocal();
  final material = MaterialLocalizations.of(context);
  return '${material.formatShortDate(local)} '
      '${material.formatTimeOfDay(TimeOfDay.fromDateTime(local))}';
}

class _Claim extends ConsumerStatefulWidget {
  const _Claim({super.key, required this.claim, required this.money});

  final CustomerClaimDto claim;
  final String Function(String minor) money;

  @override
  ConsumerState<_Claim> createState() => _ClaimState();
}

class _ClaimState extends ConsumerState<_Claim> {
  bool _busy = false;
  String? _error;

  Future<void> _send(Future<void> Function(ClaimRepository repo) action) async {
    if (_busy) return;
    final s = AppStrings.of(context);
    final c = ClaimStrings.of(s.locale.languageCode);
    final orderId = widget.claim.orderId;
    final providers = ProviderScope.containerOf(context, listen: false);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action(ref.read(claimRepositoryProvider));
      providers.invalidate(orderClaimsProvider(orderId));
    } catch (error) {
      final failure = toApiFailure(error);
      if (failure is ServerRejection && failure.statusCode == 409) {
        providers.invalidate(orderClaimsProvider(orderId));
      }
      if (mounted) {
        final own = failure is ServerRejection ? c.error(failure.code) : '';
        setState(() => _error = own.isEmpty ? failureMessage(error, s) : own);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final c = ClaimStrings.of(s.locale.languageCode);
    final theme = Theme.of(context);
    final claim = widget.claim;
    final arabic = s.locale.languageCode != 'en';
    final result = claim.result;
    final amount = claim.refundAmountMinor;
    final replacement = claim.replacement;
    final asked =
        claim.status == CustomerClaimDtoStatus.replacementOffered &&
        replacement?.accepted == null;
    Widget button(String key, String label, VoidCallback onPressed) => Padding(
      padding: const EdgeInsets.only(top: WasselSpace.s2),
      child: OutlinedButton(
        key: Key(key),
        onPressed: _busy ? null : onPressed,
        child: Text(label, textAlign: TextAlign.center),
      ),
    );
    return Padding(
      padding: const EdgeInsets.only(bottom: WasselSpace.s3),
      child: Column(
        key: Key('claim-${claim.id}'),
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            c.status(claim.status.toJson()),
            key: const Key('claim-status'),
            style: theme.textTheme.titleSmall,
          ),
          for (final item in claim.items)
            Text(
              '${item.quantity.toInt()} × '
              '${(arabic ? item.nameAr : null) ?? item.name}',
            ),
          Text(c.reported(_when(context, claim.createdAt))),
          if (result != null) Text(c.result(result.toJson())),
          if (amount != null && amount != '0')
            Text(switch (claim.refundState?.toJson()) {
              'PAID' => c.refundPaid(widget.money(amount)),
              'FAILED' => c.refundFailed(widget.money(amount)),
              _ => c.refundWaiting(widget.money(amount)),
            }, key: const Key('claim-refund')),
          if (asked) ...[
            Text(c.offerQuestion, key: const Key('claim-offer')),
            if (replacement?.note case final note?) Text(note),
            button(
              'claim-accept',
              c.accept,
              () => _send(
                (r) => r.respond(claim.orderId, claim.id, accept: true),
              ),
            ),
            button(
              'claim-decline',
              c.decline,
              () => _send(
                (r) => r.respond(claim.orderId, claim.id, accept: false),
              ),
            ),
          ],
          if (claim.status == CustomerClaimDtoStatus.replacementAccepted) ...[
            Text(c.receivedQuestion),
            button(
              'claim-received',
              c.received,
              () => _send(
                (r) => r.received(claim.orderId, claim.id, received: true),
              ),
            ),
            button(
              'claim-not-received',
              c.notReceived,
              () => _send(
                (r) => r.received(claim.orderId, claim.id, received: false),
              ),
            ),
          ],
          if (_error != null)
            Semantics(
              liveRegion: true,
              child: Text(
                _error!,
                key: const Key('claim-error'),
                style: TextStyle(color: theme.colorScheme.error),
              ),
            ),
        ],
      ),
    );
  }
}

/// The report itself. What may be chosen, and how much of it, comes from the server.
class ClaimFormScreen extends ConsumerStatefulWidget {
  const ClaimFormScreen({super.key, required this.orderId});

  final String orderId;

  @override
  ConsumerState<ClaimFormScreen> createState() => _ClaimFormScreenState();
}

class _ClaimFormScreenState extends ConsumerState<ClaimFormScreen> {
  final _note = TextEditingController();
  final _quantities = <String, int>{};
  OpenClaimDtoKind _kind = OpenClaimDtoKind.missing;
  Uint8List? _photo;
  String? _photoType;

  /// The stored file of [_photo], so a retry does not upload again.
  String? _fileId;

  /// One key per report as shown: sending again after a lost response replays the first result.
  String? _key;
  String? _signature;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  Future<void> _pick(PhotoSource source) async {
    final c = ClaimStrings.of(AppStrings.of(context).locale.languageCode);
    String? problem;
    try {
      final bytes = await ref.read(photoPickerProvider).pick(source);
      if (bytes == null) return;
      final type = sniffPhotoType(bytes);
      if (type == null) {
        problem = c.unsupported;
      } else if (bytes.length > maxPhotoBytes) {
        problem = c.tooLarge;
      } else if (mounted) {
        setState(() {
          _photo = bytes;
          _photoType = type;
          _fileId = null;
          _error = null;
        });
        return;
      }
    } on PhotoPickFailed catch (e) {
      problem = switch (e.problem) {
        PhotoProblem.cancelled => null,
        PhotoProblem.cameraDenied => c.cameraDenied,
        PhotoProblem.photosDenied => c.photosDenied,
        PhotoProblem.noCamera => c.noCamera,
        PhotoProblem.unsupportedType => c.unsupported,
        PhotoProblem.tooLarge => c.tooLarge,
        PhotoProblem.failed => c.pickFailed,
      };
    }
    if (mounted) setState(() => _error = problem);
  }

  Future<void> _send() async {
    if (_busy) return;
    final s = AppStrings.of(context);
    final c = ClaimStrings.of(s.locale.languageCode);
    final chosen = {
      for (final e in _quantities.entries)
        if (e.value > 0) e.key: e.value,
    };
    final photo = _photo;
    if (chosen.isEmpty || photo == null) {
      setState(() => _error = chosen.isEmpty ? c.needItem : c.needPhoto);
      return;
    }
    final providers = ProviderScope.containerOf(context, listen: false);
    final repo = ref.read(claimRepositoryProvider);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final fileId = _fileId ??= await repo.upload(photo, _photoType!);
      final note = _note.text.trim();
      final signature = '$fileId|${_kind.toJson()}|$note|$chosen';
      if (signature != _signature) {
        _signature = signature;
        _key = newRequestId();
      }
      await repo.open(
        widget.orderId,
        OpenClaimDto(
          kind: _kind,
          note: note.isEmpty ? null : note,
          photoFileId: fileId,
          items: [
            for (final e in chosen.entries)
              ClaimItemInputDto(orderItemId: e.key, quantity: e.value),
          ],
        ),
        idempotencyKey: _key!,
      );
      providers.invalidate(orderClaimsProvider(widget.orderId));
      if (mounted) Navigator.of(context).pop();
    } catch (error) {
      final failure = toApiFailure(error);
      if (failure is ServerRejection && failure.statusCode == 409) {
        providers.invalidate(orderClaimsProvider(widget.orderId));
      }
      if (mounted) {
        final own = failure is ServerRejection ? c.error(failure.code) : '';
        setState(() => _error = own.isEmpty ? failureMessage(error, s) : own);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final c = ClaimStrings.of(s.locale.languageCode);
    final theme = Theme.of(context);
    final arabic = s.locale.languageCode != 'en';
    final items =
        ref.watch(orderClaimsProvider(widget.orderId)).value?.items ?? const [];
    return Scaffold(
      appBar: AppBar(title: Text(c.report)),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Wrap(
            spacing: WasselSpace.s2,
            children: [
              ChoiceChip(
                key: const Key('claim-kind-missing'),
                label: Text(c.missing),
                selected: _kind == OpenClaimDtoKind.missing,
                onSelected: (_) =>
                    setState(() => _kind = OpenClaimDtoKind.missing),
              ),
              ChoiceChip(
                key: const Key('claim-kind-wrong'),
                label: Text(c.wrong),
                selected: _kind == OpenClaimDtoKind.wrong,
                onSelected: (_) =>
                    setState(() => _kind = OpenClaimDtoKind.wrong),
              ),
            ],
          ),
          const SizedBox(height: WasselSpace.s3),
          Text(c.chooseItems, style: theme.textTheme.titleSmall),
          for (final item in items)
            if (item.claimableQuantity > 0)
              Row(
                children: [
                  Expanded(
                    child: Text((arabic ? item.nameAr : null) ?? item.name),
                  ),
                  IconButton(
                    key: Key('claim-less-${item.orderItemId}'),
                    tooltip: s.decrease,
                    onPressed: (_quantities[item.orderItemId] ?? 0) == 0
                        ? null
                        : () => setState(
                            () => _quantities.update(
                              item.orderItemId,
                              (q) => q - 1,
                            ),
                          ),
                    icon: const Icon(Icons.remove_circle_outline_rounded),
                  ),
                  Text(
                    '${_quantities[item.orderItemId] ?? 0}',
                    key: Key('claim-quantity-${item.orderItemId}'),
                  ),
                  IconButton(
                    key: Key('claim-more-${item.orderItemId}'),
                    tooltip: s.increase,
                    onPressed:
                        (_quantities[item.orderItemId] ?? 0) >=
                            item.claimableQuantity
                        ? null
                        : () => setState(
                            () => _quantities[item.orderItemId] =
                                (_quantities[item.orderItemId] ?? 0) + 1,
                          ),
                    icon: const Icon(Icons.add_circle_outline_rounded),
                  ),
                ],
              ),
          const SizedBox(height: WasselSpace.s3),
          TextField(
            key: const Key('claim-note'),
            controller: _note,
            maxLength: 500,
            maxLines: 3,
            decoration: InputDecoration(labelText: c.note),
          ),
          Wrap(
            spacing: WasselSpace.s2,
            children: [
              OutlinedButton.icon(
                key: const Key('claim-camera'),
                onPressed: _busy ? null : () => _pick(PhotoSource.camera),
                icon: const Icon(Icons.photo_camera_outlined),
                label: Text(c.camera),
              ),
              OutlinedButton.icon(
                key: const Key('claim-gallery'),
                onPressed: _busy ? null : () => _pick(PhotoSource.gallery),
                icon: const Icon(Icons.photo_library_outlined),
                label: Text(c.gallery),
              ),
            ],
          ),
          if (_photo != null) Text(c.photoReady, key: const Key('claim-photo')),
          if (_error != null)
            Semantics(
              liveRegion: true,
              child: Text(
                _error!,
                key: const Key('claim-form-error'),
                style: TextStyle(color: theme.colorScheme.error),
              ),
            ),
          const SizedBox(height: WasselSpace.s3),
          FilledButton(
            key: const Key('claim-send'),
            onPressed: _busy ? null : _send,
            child: Text(c.send),
          ),
        ],
      ),
    );
  }
}
