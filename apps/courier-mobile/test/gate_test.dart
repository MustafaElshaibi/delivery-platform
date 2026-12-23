import 'package:dp_courier/core/routing/gate.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  const signedIn = SignedIn('s');
  const everywhere = [
    Routes.splash,
    Routes.signIn,
    Routes.resetPassword,
    Routes.work,
  ];

  test(
    'restoring waits on splash; signed out allows only sign-in and reset',
    () {
      for (final l in everywhere) {
        expect(
          gate(
            session: const SessionRestoring(),
            dutyLoaded: false,
            location: l,
          ),
          l == Routes.splash ? null : Routes.splash,
        );
        expect(
          gate(session: const SignedOut(), dutyLoaded: false, location: l),
          Routes.public.contains(l) ? null : Routes.signIn,
        );
      }
    },
  );

  test('signed in: splash until the courier profile loads, then work', () {
    for (final l in everywhere) {
      expect(
        gate(session: signedIn, dutyLoaded: false, location: l),
        l == Routes.splash ? null : Routes.splash,
      );
      expect(
        gate(session: signedIn, dutyLoaded: true, location: l),
        l == Routes.work ? null : Routes.work,
      );
    }
  });

  test('no redirect points where it already is, and one hop settles', () {
    for (final s in [const SessionRestoring(), const SignedOut(), signedIn]) {
      for (final loaded in [false, true]) {
        for (final l in everywhere) {
          final target = gate(session: s, dutyLoaded: loaded, location: l);
          if (target != null) {
            expect(target, isNot(l));
            expect(
              gate(session: s, dutyLoaded: loaded, location: target),
              isNull,
            );
          }
        }
      }
    }
  });

  test('second factor pending: only the code screen, and no loop', () {
    const pending = SecondFactorRequired('s');
    for (final l in [...everywhere, Routes.secondFactor]) {
      expect(
        gate(session: pending, dutyLoaded: false, location: l),
        l == Routes.secondFactor ? null : Routes.secondFactor,
        reason: l,
      );
    }
    expect(
      gate(session: signedIn, dutyLoaded: true, location: Routes.secondFactor),
      Routes.work,
    );
  });
}
