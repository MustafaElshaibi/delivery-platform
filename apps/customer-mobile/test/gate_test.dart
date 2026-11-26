import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  const signedIn = SignedIn('s');
  const everywhere = [
    Routes.splash,
    Routes.signIn,
    Routes.register,
    Routes.resetPassword,
    Routes.verifyPhone,
    Routes.home,
  ];

  String? at(SessionState s, ProfileStatus p, String location) =>
      gate(session: s, profile: p, location: location);

  test('restoring: everything waits on splash', () {
    for (final l in everywhere) {
      expect(
        at(const SessionRestoring(), ProfileStatus.none, l),
        l == Routes.splash ? null : Routes.splash,
      );
    }
  });

  test('signed out: public screens stay, the rest go to sign-in', () {
    for (final l in everywhere) {
      final expected = Routes.public.contains(l) ? null : Routes.signIn;
      expect(at(const SignedOut(), ProfileStatus.none, l), expected, reason: l);
    }
  });

  test('signed in while the profile loads or failed: splash', () {
    for (final p in [
      ProfileStatus.none,
      ProfileStatus.loading,
      ProfileStatus.failed,
    ]) {
      for (final l in everywhere) {
        expect(
          at(signedIn, p, l),
          l == Routes.splash ? null : Routes.splash,
          reason: '$p $l',
        );
      }
    }
  });

  test('signed in with an unverified phone: verification', () {
    for (final l in everywhere) {
      expect(
        at(signedIn, ProfileStatus.unverified, l),
        l == Routes.verifyPhone ? null : Routes.verifyPhone,
      );
    }
  });

  test('signed in and verified: home, and app screens stay', () {
    expect(at(signedIn, ProfileStatus.ready, Routes.home), isNull);
    for (final l in [...Routes.public, Routes.splash, Routes.verifyPhone]) {
      expect(at(signedIn, ProfileStatus.ready, l), Routes.home, reason: l);
    }
  });

  test('no combination redirects to where it already is', () {
    final sessions = [const SessionRestoring(), const SignedOut(), signedIn];
    for (final s in sessions) {
      for (final p in ProfileStatus.values) {
        for (final l in everywhere) {
          final target = at(s, p, l);
          if (target != null) {
            expect(target, isNot(l));
            expect(
              at(s, p, target),
              isNull,
              reason: 'one hop: $s $p $l -> $target',
            );
          }
        }
      }
    }
  });
}
