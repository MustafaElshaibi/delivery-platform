import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/account.dart';
import 'package:dp_mobile_core/support.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';
import '../../core/location/location_source.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
import '../nominations/nomination_repository.dart';
import '../nominations/nominations_entry.dart';
import '../notifications/notifications_screen.dart';
import '../jobs/job_controller.dart';
import '../jobs/job_section.dart';
import 'duty_controller.dart';

/// The courier's home: who they are, the online/offline switch, then the active delivery or
/// the pending offer (T-MOBILE-006).
class WorkScreen extends ConsumerStatefulWidget {
  const WorkScreen({super.key});

  @override
  ConsumerState<WorkScreen> createState() => _WorkScreenState();
}

class _WorkScreenState extends ConsumerState<WorkScreen> {
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(
      onResume: () {
        ref.read(dutyProvider.notifier).setForeground(true);
        ref.read(jobProvider.notifier).setForeground(true);
        ref.invalidate(nominationsProvider);
      },
      onHide: () {
        ref.read(dutyProvider.notifier).setForeground(false);
        ref.read(jobProvider.notifier).setForeground(false);
      },
    );
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final duty = ref.watch(dutyProvider);
    final controller = ref.read(dutyProvider.notifier);
    return Scaffold(
      appBar: AppBar(
        title: Text(
          appNameOf(
            ref.watch(brandingProvider),
            Localizations.localeOf(context),
          ),
        ),
        actions: [
          const NotificationsBell(),
          IconButton(
            key: const Key('open-earnings'),
            tooltip: s.job.openEarnings,
            icon: const Icon(Icons.payments_outlined),
            onPressed: () => context.push(Routes.earnings),
          ),
          IconButton(
            key: const Key('open-security'),
            tooltip: SecurityStrings.of(context).title,
            icon: const Icon(Icons.lock_outline),
            onPressed: () => context.push(Routes.security),
          ),
          IconButton(
            key: const Key('open-support'),
            tooltip: SupportStrings.of(context).title,
            icon: const Icon(Icons.support_agent),
            onPressed: () => context.push(Routes.support),
          ),
          TextButton(
            onPressed: duty.value?.busy ?? false ? null : controller.signOut,
            child: Text(s.signOut),
          ),
        ],
      ),
      body: AsyncView(
        value: duty,
        onRetry: () => ref.invalidate(dutyProvider),
        data: (d) => RefreshIndicator(
          onRefresh: () async {
            ref.invalidate(nominationsProvider);
            final duty = ref.read(dutyProvider.notifier);
            final job = ref.read(jobProvider.notifier);
            await duty.reload();
            await job.refresh();
          },
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              _Profile(courier: d.courier),
              const SizedBox(height: 16),
              _DutyCard(state: d),
              const SizedBox(height: 16),
              if (d.online && !d.notificationsAllowed)
                Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: Text(
                    s.job.notificationsOff,
                    key: const Key('notifications-off'),
                    style: TextStyle(
                      color: Theme.of(context).colorScheme.error,
                    ),
                  ),
                ),
              if (kDebugMode) const _DevelopmentLocationSwitch(),
              JobSection(online: d.online),
              const NominationsEntry(),
            ],
          ),
        ),
      ),
    );
  }
}

class _Profile extends StatelessWidget {
  const _Profile({required this.courier});

  final CourierDto courier;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final status = switch (courier.status) {
      CourierDtoStatus.approved => s.statusApproved,
      CourierDtoStatus.applied => s.statusApplied,
      CourierDtoStatus.rejected => s.statusRejected,
      CourierDtoStatus.suspended => s.statusSuspended,
      _ => courier.status.toJson(),
    };
    final vehicle = switch (courier.vehicleType) {
      CourierDtoVehicleType.motorcycle => s.vehicleMotorcycle,
      CourierDtoVehicleType.car => s.vehicleCar,
      CourierDtoVehicleType.bicycle => s.vehicleBicycle,
      CourierDtoVehicleType.onFoot => s.vehicleOnFoot,
      _ => courier.vehicleType.toJson(),
    };
    return ListTile(
      contentPadding: EdgeInsets.zero,
      leading: const CircleAvatar(child: Icon(Icons.delivery_dining)),
      title: Text(s.welcome(courier.displayName)),
      subtitle: Text('$status · $vehicle'),
    );
  }
}

class _DutyCard extends ConsumerWidget {
  const _DutyCard({required this.state});

  final DutyState state;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final controller = ref.read(dutyProvider.notifier);
    final approved = state.courier.status == CourierDtoStatus.approved;
    final problem = state.problem;
    final sentAt = state.lastSentAt;
    return Card(
      color: state.online ? theme.colorScheme.primaryContainer : null,
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              state.online ? s.online : s.offline,
              key: const Key('duty-status'),
              style: theme.textTheme.headlineSmall,
            ),
            const SizedBox(height: 4),
            Text(state.online ? s.onlineHint : s.offlineHint),
            if (state.online) ...[
              const SizedBox(height: 12),
              Row(
                children: [
                  Icon(
                    state.reportFailing
                        ? Icons.location_disabled
                        : Icons.my_location,
                    size: 18,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      state.reportFailing
                          ? s.locationProblem
                          : sentAt == null
                          ? s.locationNotYet
                          : '${s.locationShared} · ${s.lastShared(_time(sentAt))}',
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              Text(s.keepAppOpen, style: theme.textTheme.bodySmall),
            ],
            if (problem != null) ...[
              const SizedBox(height: 12),
              Semantics(
                liveRegion: true,
                child: Text(
                  _problemText(problem, s),
                  key: const Key('duty-problem'),
                  style: TextStyle(color: theme.colorScheme.error),
                ),
              ),
            ],
            const SizedBox(height: 16),
            FilledButton(
              key: const Key('duty-toggle'),
              onPressed: state.busy || (!state.online && !approved)
                  ? null
                  : state.online
                  ? controller.goOffline
                  : controller.goOnline,
              child: state.busy
                  ? const SizedBox.square(
                      dimension: 20,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : Text(state.online ? s.goOffline : s.goOnline),
            ),
          ],
        ),
      ),
    );
  }

  static String _time(DateTime t) {
    final l = t.toLocal();
    String two(int n) => n.toString().padLeft(2, '0');
    return '${two(l.hour)}:${two(l.minute)}:${two(l.second)}';
  }

  static String _problemText(Object problem, AppStrings s) => switch (problem) {
    LocationUnavailable(:final problem) => switch (problem) {
      LocationProblem.servicesOff => s.locServicesOff,
      LocationProblem.denied => s.locDenied,
      LocationProblem.deniedForever => s.locDeniedForever,
      LocationProblem.unavailable => s.locUnavailable,
    },
    _ => failureMessage(problem, s),
  };
}

/// DEBUG BUILDS ONLY: share a fixed point in Aden instead of the GPS, so a phone anywhere can be
/// offered the development demo store's deliveries.
class _DevelopmentLocationSwitch extends ConsumerWidget {
  const _DevelopmentLocationSwitch();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context).job;
    final on = ref.watch(useDevelopmentLocationProvider);
    return SwitchListTile(
      key: const Key('dev-location'),
      contentPadding: EdgeInsets.zero,
      value: on,
      onChanged: ref.read(useDevelopmentLocationProvider.notifier).set,
      title: Text(s.useDevLocation),
      subtitle: on ? Text(s.devLocationOn) : null,
    );
  }
}
