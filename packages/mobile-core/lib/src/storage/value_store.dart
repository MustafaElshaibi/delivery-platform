import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// One small text value kept on the device. Failures are swallowed: what is stored this way only
/// helps the app pick up where it was, and never decides what the server does.
abstract interface class ValueStore {
  Future<String?> read();

  /// Null removes the value.
  Future<void> write(String? value);
}

/// In the platform's secure storage, the one store the apps already have.
class SecureValueStore implements ValueStore {
  SecureValueStore(this._key, {FlutterSecureStorage? storage})
    : _storage = storage ?? const FlutterSecureStorage();

  final String _key;
  final FlutterSecureStorage _storage;

  @override
  Future<String?> read() async {
    try {
      return await _storage.read(key: _key);
    } on Object {
      return null;
    }
  }

  @override
  Future<void> write(String? value) async {
    try {
      value == null
          ? await _storage.delete(key: _key)
          : await _storage.write(key: _key, value: value);
    } on Object {
      // Not fatal: the app keeps its copy in memory.
    }
  }
}

/// For tests.
class MemoryValueStore implements ValueStore {
  MemoryValueStore([this.value]);

  String? value;

  @override
  Future<String?> read() async => value;

  @override
  Future<void> write(String? next) async => value = next;
}
