import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:dp_api_client/dp_api_client.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/location/location_source.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
import '../../shared/widgets/form_parts.dart';
import '../shop_providers.dart';
import 'cart_address_check.dart';

/// Choose where to deliver; browsing and checkout follow the choice.
class AddressesScreen extends ConsumerWidget {
  const AddressesScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final current = ref.watch(deliveryAddressProvider).value?.id;
    return Scaffold(
      appBar: AppBar(title: Text(s.addressesTitle)),
      floatingActionButton: FloatingActionButton.extended(
        heroTag: 'add-address',
        onPressed: () => context.push(Routes.newAddress),
        icon: const Icon(Icons.add_location_alt_outlined),
        label: Text(s.addAddress),
      ),
      body: AsyncView(
        value: ref.watch(addressesProvider),
        onRetry: () => ref.invalidate(addressesProvider),
        data: (addresses) => addresses.isEmpty
            ? EmptyPanel(message: s.noAddressBody)
            : ListView(
                padding: const EdgeInsets.fromLTRB(12, 8, 12, 88),
                children: [
                  for (final a in addresses)
                    Card(
                      child: ListTile(
                        leading: Icon(
                          a.id == current
                              ? Icons.radio_button_checked
                              : Icons.radio_button_unchecked,
                        ),
                        title: Text(
                          a.isDefault
                              ? '${a.label} · ${s.defaultAddress}'
                              : a.label,
                        ),
                        subtitle: Text(a.details),
                        onTap: () async {
                          final selected = ref.read(
                            selectedAddressProvider.notifier,
                          );
                          selected.select(a.id);
                          if (a.id != current &&
                              !await confirmCartFits(context, ref, a.id)) {
                            selected.select(current);
                          }
                          if (context.mounted) context.pop();
                        },
                      ),
                    ),
                ],
              ),
      ),
    );
  }
}

/// A new delivery address: the device location plus a landmark description (no map, D-020).
class NewAddressScreen extends ConsumerStatefulWidget {
  const NewAddressScreen({super.key});

  @override
  ConsumerState<NewAddressScreen> createState() => _NewAddressScreenState();
}

class _NewAddressScreenState extends ConsumerState<NewAddressScreen> {
  final _form = GlobalKey<FormState>();
  final _label = TextEditingController();
  final _details = TextEditingController();
  final _notes = TextEditingController();
  final _fields = <String, TextEditingController>{};
  List<AddressFieldRuleDto> _rules = const [];
  GeoPoint? _point;
  bool _locating = false;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _label.dispose();
    _details.dispose();
    _notes.dispose();
    for (final c in _fields.values) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _locate() async {
    final s = AppStrings.of(context);
    setState(() {
      _locating = true;
      _error = null;
    });
    try {
      await _setPoint(await ref.read(locationSourceProvider).current());
    } on LocationUnavailable catch (e) {
      if (mounted) {
        setState(
          () => _error = switch (e.problem) {
            LocationProblem.servicesOff => s.locServicesOff,
            LocationProblem.denied => s.locDenied,
            LocationProblem.deniedForever => s.locDeniedForever,
            LocationProblem.unavailable => s.locUnavailable,
          },
        );
      }
    } catch (error) {
      if (mounted) setState(() => _error = failureMessage(error, s));
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  /// The pin counts only once its country's form is known, so required fields are never hidden.
  Future<void> _setPoint(GeoPoint point) async {
    final rules = await ref.read(addressRepositoryProvider).fieldRules(point);
    if (!mounted) return;
    setState(() {
      _point = point;
      _rules = rules;
      _error = null;
    });
  }

  Future<void> _useDevelopmentLocation() async {
    final s = AppStrings.of(context);
    try {
      await _setPoint(developmentLocation);
    } catch (error) {
      if (mounted) setState(() => _error = failureMessage(error, s));
    }
  }

  TextEditingController _field(String name) =>
      _fields.putIfAbsent(name, TextEditingController.new);

  Future<void> _save() async {
    final s = AppStrings.of(context);
    final point = _point;
    if (!_form.currentState!.validate()) return;
    if (point == null) {
      setState(() => _error = s.locationNeeded);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final previous = ref.read(deliveryAddressProvider).value?.id;
      final created = await _create(point);
      if (created == null || !mounted) return;
      final selected = ref.read(selectedAddressProvider.notifier);
      selected.select(created.id);
      ref.invalidate(addressesProvider);
      if (previous != null &&
          !await confirmCartFits(context, ref, created.id)) {
        selected.select(previous);
      }
      if (mounted) context.go(Routes.home);
    } catch (error) {
      if (mounted) setState(() => _error = failureMessage(error, s));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Saves the address. Where several markets serve the pin the customer chooses one (DC-003);
  /// null when they dismiss the choice, which saves nothing.
  Future<AddressDto?> _create(GeoPoint point, {String? marketId}) async {
    try {
      return await ref
          .read(addressRepositoryProvider)
          .create(
            label: _label.text,
            details: _details.text,
            courierNotes: _notes.text,
            location: point,
            marketId: marketId,
            fields: {
              for (final r in _rules)
                if (r.name case AddressFieldRuleDtoNameKnown(:final value))
                  value.value: _field(value.value).text,
            },
          );
    } on ServerRejection catch (e) {
      if (e.code != 'MARKET_AMBIGUOUS' || marketId != null || !mounted) rethrow;
      final chosen = await showDialog<String>(
        context: context,
        builder: (context) => SimpleDialog(
          title: Text(AppStrings.of(context).chooseMarket),
          children: [
            // Each detail is "<marketId> <name>".
            for (final d in e.details)
              SimpleDialogOption(
                onPressed: () =>
                    Navigator.of(context).pop(d.issue.split(' ').first),
                child: Text(d.issue.substring(d.issue.indexOf(' ') + 1)),
              ),
          ],
        ),
      );
      return chosen == null ? null : _create(point, marketId: chosen);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final point = _point;
    return FormPage(
      title: s.newAddressTitle,
      children: [
        OutlinedButton.icon(
          key: const Key('locate'),
          onPressed: _locating || _busy ? null : _locate,
          icon: _locating
              ? const SizedBox.square(
                  dimension: 18,
                  child: CircularProgressIndicator(strokeWidth: 2),
                )
              : const Icon(Icons.my_location),
          label: Text(s.useMyLocation),
        ),
        if (kDebugMode)
          TextButton(
            key: const Key('dev-location'),
            onPressed: _busy ? null : _useDevelopmentLocation,
            child: Text(s.useDevLocation),
          ),
        if (point != null)
          ListTile(
            leading: const Icon(Icons.check_circle_outline),
            title: Text(s.locationCaptured),
            subtitle: Text(
              '${point.lat.toStringAsFixed(5)}, ${point.lng.toStringAsFixed(5)}',
              textDirection: TextDirection.ltr,
            ),
          ),
        const SizedBox(height: 8),
        Form(
          key: _form,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              TextFormField(
                key: const Key('label'),
                controller: _label,
                maxLength: 40,
                decoration: InputDecoration(labelText: s.addressLabel),
                validator: (v) =>
                    (v == null || v.trim().isEmpty) ? s.required : null,
              ),
              for (final r in _rules)
                if (r.name case AddressFieldRuleDtoNameKnown(
                  value: AddressFieldRuleDtoNameValue(value: final name),
                ))
                  TextFormField(
                    key: Key(name),
                    controller: _field(name),
                    maxLength: name == 'postalCode' ? 20 : 80,
                    decoration: InputDecoration(
                      labelText: r.required2
                          ? s.addressField(name)
                          : '${s.addressField(name)} (${s.optionalField})',
                      counterText: '',
                    ),
                    validator: (v) =>
                        r.required2 && (v == null || v.trim().isEmpty)
                        ? s.required
                        : null,
                  ),
              TextFormField(
                key: const Key('details'),
                controller: _details,
                maxLength: 500,
                maxLines: 3,
                minLines: 2,
                decoration: InputDecoration(labelText: s.addressDetails),
                validator: (v) =>
                    (v == null || v.trim().length < 5) ? s.detailsRule : null,
              ),
              TextFormField(
                key: const Key('notes'),
                controller: _notes,
                maxLength: 300,
                decoration: InputDecoration(labelText: s.courierNotes),
              ),
            ],
          ),
        ),
        const SizedBox(height: 16),
        ErrorText(_error),
        BusyButton(label: s.saveAddress, busy: _busy, onPressed: _save),
      ],
    );
  }
}
