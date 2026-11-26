import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import 'core/providers.dart';

/// Application shell. Sign-in, routing, Arabic and RTL come with T-MOBILE-002.
class CustomerApp extends StatelessWidget {
  const CustomerApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Customer app',
      theme: ThemeData(colorSchemeSeed: const Color(0xFF0F766E)),
      home: const _SessionGate(),
    );
  }
}

class _SessionGate extends ConsumerWidget {
  const _SessionGate();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state =
        ref.watch(sessionStateProvider).value ?? const SessionRestoring();
    return Scaffold(
      appBar: AppBar(title: const Text('Customer app')),
      body: Center(
        child: switch (state) {
          SessionRestoring() => const CircularProgressIndicator(),
          SignedOut() => const Text('Signed out'),
          SignedIn() => const Text('Signed in'),
        },
      ),
    );
  }
}
