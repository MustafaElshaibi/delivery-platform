import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../config/api_config.dart';

/// A name in both app languages.
@immutable
class LocalizedName {
  const LocalizedName(this.ar, this.en);

  final String ar;
  final String en;

  /// The name for a language code; Arabic unless English is asked for.
  String of(String languageCode) => languageCode == 'en' ? en : ar;

  @override
  bool operator ==(Object other) =>
      other is LocalizedName && other.ar == ar && other.en == en;

  @override
  int get hashCode => Object.hash(ar, en);
}

/// Public platform identity as `GET /api/v1/branding` returns it (T-BRAND-001), reduced to what
/// the apps show: names, colours, logos and contact (T-BRAND-003).
@immutable
class Branding {
  const Branding({
    required this.version,
    required this.name,
    required this.customerApp,
    required this.courierApp,
    required this.primary,
    required this.secondary,
    required this.accent,
    this.logoLight,
    this.logoDark,
    this.supportPhone,
    this.supportEmail,
  });

  /// Bundled Wassel identity: what an app shows before the API has ever answered, so it starts
  /// offline. Mirrors the `platform.branding` policy defaults in the API.
  static const wassel = Branding(
    version: 'fallback',
    name: LocalizedName('وصّل', 'Wassel'),
    customerApp: LocalizedName('وصّل', 'Wassel'),
    courierApp: LocalizedName('مندوب وصّل', 'Wassel Courier'),
    primary: 0xFFD13B00,
    secondary: 0xFF411517,
    accent: 0xFFFFC629,
  );

  /// Whether nobody chose the primary colour: it is Wassel's, or the one a platform started with
  /// before the design system.
  bool get primaryIsWassel =>
      primary == wassel.primary || primary == 0xFF0F766E;
  bool get accentIsWassel => accent == wassel.accent || accent == 0xFFF59E0B;

  final String version;
  final LocalizedName name;
  final LocalizedName customerApp;
  final LocalizedName courierApp;

  /// Colours as ARGB values (`Color(primary)`), always opaque.
  final int primary;
  final int secondary;
  final int accent;
  final Uri? logoLight;
  final Uri? logoDark;
  final String? supportPhone;
  final String? supportEmail;

  /// The name of one app.
  LocalizedName appName(ClientApp app) => switch (app) {
    ClientApp.customer => customerApp,
    ClientApp.courier => courierApp,
  };

  /// Reads an API answer (the envelope's `data`) or a cached copy. Names and colours are
  /// required, else null (the last good copy stays); malformed optional fields become null.
  static Branding? fromJson(Object? json) {
    if (json is! Map) return null;
    final version = _text(json['version'], 64);
    final name = _localized(json['name']);
    final apps = json['apps'];
    final colors = json['colors'];
    if (version == null || name == null || apps is! Map || colors is! Map) {
      return null;
    }
    final customer = _localized(apps['customer']);
    final courier = _localized(apps['courier']);
    final primary = _color(colors['primary']);
    final secondary = _color(colors['secondary']);
    final accent = _color(colors['accent']);
    if (customer == null ||
        courier == null ||
        primary == null ||
        secondary == null ||
        accent == null) {
      return null;
    }
    final assets = json['assets'] is Map ? json['assets'] as Map : const {};
    final support = json['support'] is Map ? json['support'] as Map : const {};
    return Branding(
      version: version,
      name: name,
      customerApp: customer,
      courierApp: courier,
      primary: primary,
      secondary: secondary,
      accent: accent,
      logoLight: _link(assets['logoLight']),
      logoDark: _link(assets['logoDark']),
      supportPhone: _text(support['phone'], 20),
      supportEmail: _text(support['email'], 254),
    );
  }

  /// The API's shape, so a cached copy is read back by [fromJson].
  Map<String, Object?> toJson() => {
    'version': version,
    'name': {'ar': name.ar, 'en': name.en},
    'apps': {
      'customer': {'ar': customerApp.ar, 'en': customerApp.en},
      'courier': {'ar': courierApp.ar, 'en': courierApp.en},
    },
    'colors': {
      'primary': _hex(primary),
      'secondary': _hex(secondary),
      'accent': _hex(accent),
    },
    'assets': {
      'logoLight': logoLight?.toString(),
      'logoDark': logoDark?.toString(),
    },
    'support': {'phone': supportPhone, 'email': supportEmail},
  };

  @override
  bool operator ==(Object other) =>
      other is Branding && jsonEncode(other.toJson()) == jsonEncode(toJson());

  @override
  int get hashCode => jsonEncode(toJson()).hashCode;

  static String? _text(Object? v, int max) =>
      v is String && v.trim().isNotEmpty && v.length <= max ? v : null;

  static LocalizedName? _localized(Object? v) {
    if (v is! Map) return null;
    final ar = _text(v['ar'], 120);
    final en = _text(v['en'], 120);
    return ar == null || en == null ? null : LocalizedName(ar, en);
  }

  static final _hexPattern = RegExp(r'^#[0-9a-fA-F]{6}$');

  static int? _color(Object? v) => v is String && _hexPattern.hasMatch(v)
      ? 0xFF000000 | int.parse(v.substring(1), radix: 16)
      : null;

  static String _hex(int argb) =>
      '#${(argb & 0xFFFFFF).toRadixString(16).padLeft(6, '0').toUpperCase()}';

  /// Images load from http(s) only.
  static Uri? _link(Object? v) {
    if (v is! String) return null;
    final uri = Uri.tryParse(v);
    return uri != null && (uri.scheme == 'https' || uri.scheme == 'http')
        ? uri
        : null;
  }
}

/// Keeps the last good branding between launches.
abstract interface class BrandingStore {
  Future<String?> read();
  Future<void> write(String json);
}

/// The cached copy in the platform's secure storage, the one store the apps already have. The
/// content is public; this avoids a second storage dependency for a few hundred bytes.
class SecureBrandingStore implements BrandingStore {
  SecureBrandingStore(ClientApp app, {FlutterSecureStorage? storage})
    : _key = 'dp.branding.${app.storageName}',
      _storage = storage ?? const FlutterSecureStorage();

  final String _key;
  final FlutterSecureStorage _storage;

  @override
  Future<String?> read() async {
    try {
      return await _storage.read(key: _key);
    } on Object {
      return null; // an unreadable cache is no cache
    }
  }

  @override
  Future<void> write(String json) async {
    try {
      await _storage.write(key: _key, value: json);
    } on Object {
      // Not fatal: the app keeps the copy in memory and the fallback on the next start.
    }
  }
}

/// For tests.
class MemoryBrandingStore implements BrandingStore {
  MemoryBrandingStore([this.value]);

  String? value;

  @override
  Future<String?> read() async => value;

  @override
  Future<void> write(String json) async => value = json;
}

/// Loads the branding for an app (T-BRAND-003): the cached copy or the bundled Wassel identity
/// at once, then the API's current one. Never throws: offline or a bad answer keeps what the
/// app already shows.
class BrandingRepository {
  BrandingRepository({required this._http, required this._store});

  final Dio _http;
  final BrandingStore _store;
  String? _etag;

  /// The last good copy from a previous launch, or [Branding.wassel].
  Future<Branding> cached() async {
    final raw = await _store.read();
    if (raw == null) return Branding.wassel;
    try {
      return Branding.fromJson(jsonDecode(raw)) ?? Branding.wassel;
    } on FormatException {
      return Branding.wassel;
    }
  }

  /// The API's branding when it has changed, else null (unchanged, offline or unusable).
  Future<Branding?> refresh() async {
    try {
      final res = await _http.get<Object?>(
        '/api/v1/branding',
        options: Options(
          headers: {if (_etag != null) 'If-None-Match': _etag},
          validateStatus: (s) => s != null && (s == 200 || s == 304),
          responseType: ResponseType.json,
        ),
      );
      if (res.statusCode == 304) return null;
      final body = res.data;
      final branding = Branding.fromJson(body is Map ? body['data'] : null);
      if (branding == null) return null;
      _etag = res.headers.value('etag');
      await _store.write(jsonEncode(branding.toJson()));
      return branding;
    } on DioException {
      return null;
    }
  }
}
