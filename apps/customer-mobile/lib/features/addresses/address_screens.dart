import 'package:dp_mobile_core/design.dart';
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
import '../../shared/map/base_map.dart';
import '../../shared/widgets/async_view.dart';
import '../../shared/widgets/form_parts.dart';
import '../shop_providers.dart';
import 'address_menu.dart';
import 'cart_address_check.dart';
import 'map_picker.dart';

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
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 96),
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
                        trailing: AddressMenu(address: a),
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

/// A new delivery address: a point (the device location, or chosen on the map when a tile
/// provider is on) plus a landmark description.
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

  /// Whether the platform delivers to [_point].
  bool _covered = true;
  MapTilesDto? _loaded;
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
      if (mounted) setState(() => _error = s.locationProblem(e.problem));
    } catch (error) {
      if (mounted) setState(() => _error = failureMessage(error, s));
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  /// Where the picker opens: the point already chosen, else the current delivery address,
  /// else the middle of the tile area (those outside the area are passed over), else the
  /// device location. `isChoice` is false for the middle of the area, which nobody chose.
  Future<({GeoPoint point, bool isChoice})> _pickerStart(
    MapTilesDto tiles,
  ) async {
    final point = _point;
    if (point != null && insideTileArea(tiles, point)) {
      return (point: point, isChoice: true);
    }
    final location = ref.read(locationSourceProvider);
    AddressDto? address;
    try {
      address = await ref.read(deliveryAddressProvider.future);
    } catch (_) {
      // No address to start from.
    }
    if (address != null) {
      final at = GeoPoint(
        address.location.lat.toDouble(),
        address.location.lng.toDouble(),
      );
      if (insideTileArea(tiles, at)) return (point: at, isChoice: true);
    }
    final area = tileArea(tiles);
    if (area != null) {
      final middle = GeoPoint(
        (area.south + area.north) / 2,
        (area.west + area.east) / 2,
      );
      return (point: middle, isChoice: false);
    }
    final here = await location.current();
    return (point: here, isChoice: true);
  }

  Future<void> _chooseOnMap(MapTilesDto tiles) async {
    final s = AppStrings.of(context);
    setState(() {
      _locating = true;
      _error = null;
    });
    try {
      final start = await _pickerStart(tiles);
      if (!mounted) return;
      final chosen = await Navigator.of(context).push<GeoPoint>(
        MaterialPageRoute(
          builder: (_) => MapPickerPage(
            tiles: tiles,
            start: start.point,
            startIsChoice: start.isChoice,
            forDelivery: true,
          ),
        ),
      );
      if (chosen != null && mounted) await _setPoint(chosen);
    } on LocationUnavailable catch (e) {
      if (mounted) setState(() => _error = s.locationProblem(e.problem));
    } catch (error) {
      if (mounted) setState(() => _error = failureMessage(error, s));
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  /// The pin counts only once its country's form is known, so required fields are never hidden.
  Future<void> _setPoint(GeoPoint point) async {
    final form = await ref.read(addressRepositoryProvider).formAt(point);
    if (!mounted) return;
    setState(() {
      _point = point;
      _rules = form.rules;
      _covered = form.covered;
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
    // Said above already; an address nothing delivers to is of no use.
    if (!_covered) {
      setState(() => _error = s.outsideDelivery);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    // A saved address must show even if the customer has left the form meanwhile.
    final providers = ProviderScope.containerOf(context, listen: false);
    final selected = ref.read(selectedAddressProvider.notifier);
    try {
      final previous = ref.read(deliveryAddressProvider).value?.id;
      final created = await _create(point);
      if (created == null) return;
      selected.select(created.id);
      providers.invalidate(addressesProvider);
      if (mounted &&
          previous != null &&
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
      // The form is gone: nothing was saved, and nobody is waiting for it.
      if (chosen == null || !mounted) return null;
      return _create(point, marketId: chosen);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final point = _point;
    // The map of the chosen point, else of the address in use. The device's location is not
    // looked up for this: it leaves the phone only when the customer uses it.
    final current = ref.watch(deliveryAddressProvider).value?.location;
    final answer = ref.watch(
      mapTilesProvider(
        point != null
            ? mapAround(point.lat, point.lng)
            : current != null
            ? mapAround(current.lat.toDouble(), current.lng.toDouble())
            : anywhere,
      ),
    );
    // The last map stays while that of another place is asked for.
    if (!answer.isLoading) _loaded = answer.value;
    final loaded = _loaded;
    // Null while unknown, off or unreachable: the screen then works without a map.
    final tiles = hasTiles(loaded) ? loaded : null;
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
        if (tiles != null) ...[
          const SizedBox(height: 8),
          OutlinedButton.icon(
            key: const Key('choose-on-map'),
            style: OutlinedButton.styleFrom(
              minimumSize: const Size.fromHeight(48),
            ),
            onPressed: _locating || _busy ? null : () => _chooseOnMap(tiles),
            icon: const Icon(Icons.map_outlined),
            label: Text(point == null ? s.chooseOnMap : s.adjustOnMap),
          ),
        ],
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
              formatPoint(point),
              textDirection: TextDirection.ltr,
            ),
          ),
        if (point != null && tiles != null)
          PointPreview(tiles: tiles, point: point),
        if (point != null && !_covered)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Notice(
              key: const Key('outside-delivery'),
              message: s.outsideDelivery,
              icon: Icons.wrong_location_outlined,
              tone: Tone.bad,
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
                  Padding(
                    padding: const EdgeInsets.only(top: 8, bottom: 8),
                    child: TextFormField(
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
                  ),
              const SizedBox(height: 8),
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
              const SizedBox(height: 8),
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
