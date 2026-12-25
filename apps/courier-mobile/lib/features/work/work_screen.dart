import 'package:dp_mobile_core/design.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart' show SystemUiOverlayStyle;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../shared/widgets/async_view.dart';
import '../../shared/widgets/brand_logo.dart';
import '../cash/my_cash_entry.dart';
import '../earnings/earnings_screen.dart';
import '../jobs/job_action_bar.dart';
import '../jobs/job_controller.dart';
import '../jobs/job_section.dart';
import '../nominations/nomination_repository.dart';
import '../nominations/nominations_entry.dart';
import '../notifications/notifications_screen.dart';
import 'duty_controller.dart';
import 'duty_header.dart';
import 'own_change_card.dart';
import 'today_card.dart';

/// The courier's home: the online/offline switch, then the active delivery or the pending offer
/// (T-MOBILE-006). The next step of either stays in reach in a bar at the bottom.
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
        ref.invalidate(ownChangeProvider);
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
    final palette = context.palette;
    final duty = ref.watch(dutyProvider);
    final hasJob = ref.watch(
      jobProvider.select(
        (j) => j.value?.delivery != null || j.value?.offer != null,
      ),
    );
    // A delivery was just paid: today's total is out of date.
    ref.listen(jobProvider.select((j) => j.value?.notice), (_, notice) {
      if (notice == JobNotice.delivered) ref.invalidate(earningsProvider);
    });
    return Scaffold(
      body: Column(
        children: [
          // Stays put while the rest scrolls, so the status bar always has its colour.
          AnnotatedRegion<SystemUiOverlayStyle>(
            value: SystemUiOverlayStyle.light,
            child: Material(
              color: palette.header,
              child: SafeArea(
                bottom: false,
                child: Padding(
                  padding: const EdgeInsetsDirectional.fromSTEB(16, 4, 4, 4),
                  child: Row(
                    children: [
                      const Expanded(
                        child: Align(
                          alignment: AlignmentDirectional.centerStart,
                          child: BrandLogo(height: 30),
                        ),
                      ),
                      NotificationsBell(color: palette.onHeader),
                    ],
                  ),
                ),
              ),
            ),
          ),
          Expanded(
            child: AsyncView(
              value: duty,
              onRetry: () => ref.invalidate(dutyProvider),
              data: (d) => RefreshIndicator(
                onRefresh: () async {
                  ref.invalidate(nominationsProvider);
                  ref.invalidate(ownChangeProvider);
                  final duty = ref.read(dutyProvider.notifier);
                  final job = ref.read(jobProvider.notifier);
                  await duty.reload();
                  await job.refresh();
                },
                child: SingleChildScrollView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      DutyHeader(state: d, compact: hasJob),
                      Padding(
                        padding: const EdgeInsets.all(WasselSpace.s4),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            if (d.online && !d.notificationsAllowed)
                              Padding(
                                padding: const EdgeInsets.only(
                                  bottom: WasselSpace.s3,
                                ),
                                child: Notice(
                                  key: const Key('notifications-off'),
                                  message: s.job.notificationsOff,
                                  icon: Icons.notifications_off_outlined,
                                  tone: Tone.bad,
                                ),
                              ),
                            if (kDebugMode) const _DevelopmentLocationSwitch(),
                            const NominationsEntry(),
                            JobSection(online: d.online),
                            if (!hasJob) const OwnChangeCard(),
                            if (!hasJob) const TodayCard(),
                            const SizedBox(height: WasselSpace.s3),
                            const MyCashEntry(),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
          const JobActionBar(),
        ],
      ),
    );
  }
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
