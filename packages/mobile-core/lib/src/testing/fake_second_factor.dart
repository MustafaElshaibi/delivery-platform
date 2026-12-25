import 'dart:convert';

import 'fake_backend.dart';

/// Gives [backend]'s account a second factor (T-AUTH-022): sign-in answers
/// PENDING_VERIFICATION and `POST /auth/mfa/verify` takes [code] or [recoveryCode]. The
/// [limit]th wrong one ends the session, as the server does.
class FakeSecondFactor {
  FakeSecondFactor(this.backend, {this.limit = 5}) {
    backend.overrides['/api/v1/auth/login'] = (_) =>
        reply(200, ok(tokens(1, mfa: 'PENDING_VERIFICATION')));
    backend.overrides['/api/v1/auth/mfa/verify'] = (options) {
      if (backend.revoked ||
          options.headers['Authorization'] != 'Bearer ${backend.liveAccess}') {
        return reply(401, failure('UNAUTHENTICATED'));
      }
      final body = jsonDecode(options.data as String) as Map<String, Object?>;
      sent.add(body);
      if (body['code'] == code || body['recoveryCode'] == recoveryCode) {
        return reply(200, ok({'status': 'ok'}));
      }
      if (++wrong >= limit) backend.revoked = true;
      return reply(422, failure('MFA_CODE_INVALID'));
    };
  }

  static const code = '123456';
  static const recoveryCode = 'a1b2-c3d4-e5f6-a7b8-c9d0-e1f2-a3b4';

  final FakeBackend backend;
  final int limit;
  int wrong = 0;

  /// The bodies the server was asked to verify.
  final sent = <Map<String, Object?>>[];
}

/// What any call answers while the factor is missing (the account enrolled elsewhere).
Map<String, Object?> mfaRequired({String issue = 'PENDING_VERIFICATION'}) =>
    failure(
      'MFA_REQUIRED',
      details: [
        {'field': 'mfa', 'issue': issue},
      ],
    );
