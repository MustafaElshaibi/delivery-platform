import 'dart:convert';
import 'dart:io';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_map_maplibre/flutter_map_maplibre.dart';
import 'package:maplibre/maplibre.dart' show MapErrorKind, MapStyle;

/// Whether the platform has a vector map: the one the web consoles draw. It is not limited to the
/// area of the pictures (`docs/maps.md`, ADR-0053).
bool hasVectorMap(MapTilesDto tiles) =>
    tiles.enabled && tiles.vectorStyleUrl != null;

/// Our styles link relative to themselves, so that one build works on every domain; the map engine
/// wants whole addresses. Null when this is not a style.
String? resolveStyle(String json, Uri address) {
  final Object? style;
  try {
    style = jsonDecode(json);
  } on FormatException {
    return null;
  }
  if (style is! Map<String, dynamic> || style['layers'] is! List) return null;
  // Not Uri.resolve: it would escape the braces of {fontstack}.
  final base = address.resolve('.').toString();
  String whole(String link) => link.contains('://') ? link : '$base$link';
  const archive = 'pmtiles://';
  if (style['glyphs'] case final String glyphs) style['glyphs'] = whole(glyphs);
  if (style['sources'] case final Map<String, dynamic> sources) {
    for (final source in sources.values) {
      if (source case {'url': final String url}) {
        source['url'] = url.startsWith(archive)
            ? '$archive${whole(url.substring(archive.length))}'
            : whole(url);
      }
    }
  }
  return jsonEncode(style);
}

/// Loads and draws the vector map; replaced in tests, which have no map engine.
class VectorMap {
  const VectorMap();

  static const _patience = Duration(seconds: 8);

  /// The style at [address], ready for [layer], or null when it cannot be had. Sent without the
  /// session, like every map request.
  Future<String?> style(String address) async {
    final client = HttpClient()..connectionTimeout = _patience;
    try {
      final uri = Uri.parse(address);
      return await () async {
        final reply = await (await client.getUrl(uri)).close();
        if (reply.statusCode != HttpStatus.ok) return null;
        return resolveStyle(await utf8.decodeStream(reply), uri);
      }().timeout(_patience);
    } on Exception {
      // Offline, no such file or too slow. Nothing is logged: it would tell where the map is.
      return null;
    } finally {
      client.close(force: true);
    }
  }

  /// A layer for a `FlutterMap` that follows its camera. [onDrawn] is called once the engine runs,
  /// [onBroken] when it cannot draw at all, [onGap] when a part of the map could not be loaded.
  Widget layer({
    required String style,
    required Color ground,
    required VoidCallback onDrawn,
    required VoidCallback onBroken,
    required VoidCallback onGap,
  }) => MapLibreLayer(
    style: MapStyle.json(style),
    loadColor: ground,
    onMapCreated: (_) => onDrawn(),
    onError: (event) => switch (event.kind) {
      MapErrorKind.style ||
      MapErrorKind.styleParse ||
      MapErrorKind.render => onBroken(),
      MapErrorKind.source => onGap(),
      // A missing letter or picture; the map itself is there.
      MapErrorKind.glyphs || MapErrorKind.sprite || MapErrorKind.other => null,
    },
  );
}
