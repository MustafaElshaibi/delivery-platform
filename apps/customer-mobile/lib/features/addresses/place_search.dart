import 'dart:async';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/location/location_source.dart';
import '../shop_providers.dart';

/// The search box over the address map (ADR-0052): streets, areas and landmarks. Choosing one
/// moves the map there; the customer then puts the pin on the door, and that point is saved.
class PlaceSearch extends ConsumerStatefulWidget {
  const PlaceSearch({super.key, required this.near, required this.onChosen});

  /// Where the map is: places around it come first.
  final GeoPoint Function() near;
  final ValueChanged<MapPlaceDto> onChosen;

  @override
  ConsumerState<PlaceSearch> createState() => _PlaceSearchState();
}

class _PlaceSearchState extends ConsumerState<PlaceSearch> {
  static const _rest = Duration(milliseconds: 350);

  final _text = TextEditingController();
  final _focus = FocusNode();
  Timer? _wait;
  int _request = 0;

  /// Null: nothing asked, or no answer.
  List<MapPlaceDto>? _places;

  @override
  void dispose() {
    _wait?.cancel();
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  void _typed(String value) {
    _wait?.cancel();
    final request = ++_request;
    final query = value.trim();
    if (query.length < 2) {
      setState(() => _places = null);
      return;
    }
    setState(() {});
    final language = Localizations.localeOf(context).languageCode;
    _wait = Timer(_rest, () async {
      List<MapPlaceDto>? places;
      try {
        places = await ref
            .read(addressRepositoryProvider)
            .searchPlaces(query, near: widget.near(), language: language);
      } catch (_) {
        // No answer: the map itself still works.
      }
      if (mounted && request == _request) setState(() => _places = places);
    });
  }

  void _clear() {
    _text.clear();
    _typed('');
  }

  void _choose(MapPlaceDto place) {
    _wait?.cancel();
    _request++;
    _focus.unfocus();
    _text.text = place.label;
    setState(() => _places = null);
    widget.onChosen(place);
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final scheme = Theme.of(context).colorScheme;
    final places = _places;
    return Padding(
      padding: const EdgeInsets.all(WasselSpace.s3),
      child: Material(
        color: scheme.surface,
        elevation: 4,
        borderRadius: BorderRadius.circular(WasselRadius.card),
        clipBehavior: Clip.antiAlias,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              key: const Key('map-search'),
              controller: _text,
              focusNode: _focus,
              onChanged: _typed,
              maxLength: 120,
              textInputAction: TextInputAction.search,
              decoration: InputDecoration(
                hintText: s.mapSearch,
                counterText: '',
                border: InputBorder.none,
                enabledBorder: InputBorder.none,
                focusedBorder: InputBorder.none,
                prefixIcon: const Icon(Icons.search_rounded),
                suffixIcon: _text.text.isEmpty
                    ? null
                    : IconButton(
                        onPressed: _clear,
                        tooltip: s.mapSearchClear,
                        icon: const Icon(Icons.close_rounded),
                      ),
              ),
            ),
            if (places != null && places.isEmpty)
              Padding(
                padding: const EdgeInsets.all(WasselSpace.s4),
                child: Semantics(
                  liveRegion: true,
                  child: Text(s.mapSearchNone),
                ),
              ),
            if (places != null && places.isNotEmpty)
              Flexible(
                child: ListView(
                  shrinkWrap: true,
                  padding: EdgeInsets.zero,
                  children: [
                    for (final (i, place) in places.indexed)
                      ListTile(
                        key: Key('place-$i'),
                        leading: const Icon(Icons.place_outlined),
                        title: Text(place.label),
                        subtitle: place.detail == null
                            ? null
                            : Text(place.detail!),
                        onTap: () => _choose(place),
                      ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}
