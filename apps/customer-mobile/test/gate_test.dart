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
    Routes.checkout,
  ];
  final entering = [...Routes.public, Routes.splash];

  String? at(
    SessionState s,
    ProfileStatus p,
    String location, {
    bool codePending = false,
    String? next,
  }) => gate(
    session: s,
    profile: p,
    location: location,
    codePending: codePending,
    next: next,
  );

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

  test('unverified: browses freely; entering goes home (owner decision, session 20)', () {
    for (final l in entering) {
      expect(at(signedIn, ProfileStatus.unverified, l), Routes.home, reason: l);
    }
    for (final l in [Routes.home, Routes.checkout, Routes.verifyPhone]) {
      expect(at(signedIn, ProfileStatus.unverified, l), isNull, reason: l);
    }
  });

  test('unverified right after registration: the verify screen first, then "Later" is allowed', () {
    for (final l in entering) {
      expect(
        at(signedIn, ProfileStatus.unverified, l, codePending: true),
        Routes.verifyPhone,
        reason: l,
      );
    }
    expect(
      at(signedIn, ProfileStatus.unverified, Routes.home, codePending: true),
      isNull,
    );
  });

  test('verified: entering and verification go home, or back to the checkout that sent them', () {
    for (final l in [...entering, Routes.verifyPhone]) {
      expect(at(signedIn, ProfileStatus.ready, l), Routes.home, reason: l);
    }
    expect(
      at(
        signedIn,
        ProfileStatus.ready,
        Routes.verifyPhone,
        next: Routes.checkout,
      ),
      Routes.checkout,
    );
    expect(at(signedIn, ProfileStatus.ready, Routes.home), isNull);
    expect(at(signedIn, ProfileStatus.ready, Routes.checkout), isNull);
  });

  test('next only returns to known in-app places', () {
    for (final bad in [
      'https://evil.example',
      '/sign-in',
      '//evil',
      '/home/../admin',
      '',
    ]) {
      expect(
        at(signedIn, ProfileStatus.ready, Routes.verifyPhone, next: bad),
        Routes.home,
        reason: bad,
      );
    }
  });

  test('no combination redirects to where it already is, and one hop settles', () {
    final sessions = [const SessionRestoring(), const SignedOut(), signedIn];
    for (final s in sessions) {
      for (final p in ProfileStatus.values) {
        for (final pending in [false, true]) {
          for (final next in [null, Routes.checkout]) {
            for (final l in everywhere) {
              final target = at(s, p, l, codePending: pending, next: next);
              if (target != null) {
                expect(target, isNot(l));
                expect(
                  at(s, p, target, codePending: pending, next: next),
                  isNull,
                  reason:
                      'one hop: $s $p pending=$pending next=$next $l -> $target',
                );
              }
            }
          }
        }
      }
    }
  });

  test('verifyThen encodes the return place', () {
    expect(
      Routes.verifyThen(Routes.checkout),
      '/verify-phone?next=%2Fcheckout',
    );
  });

  test('second factor pending: only the code screen, and no loop', () {
    const pending = SecondFactorRequired('s');
    for (final l in [...everywhere, Routes.secondFactor]) {
      expect(
        gate(session: pending, profile: ProfileStatus.none, location: l),
        l == Routes.secondFactor ? null : Routes.secondFactor,
        reason: l,
      );
    }
    expect(
      gate(
        session: signedIn,
        profile: ProfileStatus.ready,
        location: Routes.secondFactor,
      ),
      Routes.home,
    );
  });
}
