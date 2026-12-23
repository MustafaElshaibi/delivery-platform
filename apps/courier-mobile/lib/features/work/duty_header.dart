import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/location/location_source.dart';
import '../../shared/widgets/ui.dart';
import '../account/account_screen.dart';
import 'duty_controller.dart';

/// Online or offline in large words, the position being shared, and the button that changes it.
/// While there is a job ([compact]) it shrinks to one line, because the job matters more.
class DutyHeader extends ConsumerWidget {
  const DutyHeader({super.key, required this.state, required this.compact});

  final DutyState state;
  final bool compact;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final text = Theme.of(context).textTheme;
    final palette = context.palette;
    final controller = ref.read(dutyProvider.notifier);
    final approved = state.courier.status == CourierDtoStatus.approved;
    final problem = state.problem;
    final online = state.online;

    final status = Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        // The words say it; the dot only repeats them.
        Container(
          width: 14,
          height: 14,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            color: online ? palette.accent : Colors.transparent,
            border: Border.all(
              color: online ? palette.accent : palette.onHeader,
              width: 2,
            ),
          ),
        ),
        const SizedBox(width: WasselSpace.s2),
        Flexible(
          child: Text(
            online ? s.online : s.offline,
            key: const Key('duty-status'),
            style: (compact ? text.titleLarge : text.headlineSmall)?.copyWith(
              color: palette.onHeader,
            ),
          ),
        ),
      ],
    );
    final toggle = FilledButton(
      key: const Key('duty-toggle'),
      style: (compact ? const ButtonStyle() : bigButton(context)).copyWith(
        backgroundColor: WidgetStateProperty.resolveWith(
          (states) => states.contains(WidgetState.disabled) || online
              ? palette.onHeader.withValues(alpha: 0.14)
              : palette.accent,
        ),
        foregroundColor: WidgetStateProperty.resolveWith(
          (states) => states.contains(WidgetState.disabled) || online
              ? palette.onHeader
              : palette.onAccent,
        ),
      ),
      onPressed: state.busy || (!online && !approved)
          ? null
          : online
          ? controller.goOffline
          : controller.goOnline,
      child: ButtonLabel(online ? s.goOffline : s.goOnline, busy: state.busy),
    );

    return Material(
      color: palette.header,
      borderRadius: const BorderRadius.vertical(
        bottom: Radius.circular(WasselRadius.sheet),
      ),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 20),
        child: DefaultTextStyle.merge(
          style: TextStyle(color: palette.onHeader),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (compact) ...[
                Wrap(
                  alignment: WrapAlignment.spaceBetween,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  spacing: WasselSpace.s3,
                  runSpacing: WasselSpace.s2,
                  children: [status, toggle],
                ),
                if (online) ...[
                  const SizedBox(height: WasselSpace.s2),
                  _Position(state: state),
                ],
              ] else ...[
                Text(
                  s.welcome(state.courier.displayName),
                  style: text.titleMedium?.copyWith(color: palette.onHeader),
                ),
                Text(
                  courierSummary(state.courier, s),
                  style: text.bodySmall?.copyWith(color: palette.onHeader),
                ),
                const SizedBox(height: WasselSpace.s5),
                status,
                const SizedBox(height: WasselSpace.s1),
                Text(online ? s.onlineHint : s.offlineHint),
                if (online) ...[
                  const SizedBox(height: WasselSpace.s3),
                  _Position(state: state),
                  const SizedBox(height: WasselSpace.s1),
                  Text(
                    s.keepAppOpen,
                    style: text.bodySmall?.copyWith(color: palette.onHeader),
                  ),
                ],
              ],
              if (problem != null) ...[
                const SizedBox(height: WasselSpace.s3),
                Semantics(
                  liveRegion: true,
                  child: Notice(
                    key: const Key('duty-problem'),
                    message: _problemText(problem, s),
                    icon: Icons.error_outline_rounded,
                    tone: Tone.bad,
                  ),
                ),
              ],
              if (!compact) ...[const SizedBox(height: WasselSpace.s4), toggle],
            ],
          ),
        ),
      ),
    );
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

/// Whether the position reaches the server, and when it last did.
class _Position extends StatelessWidget {
  const _Position({required this.state});

  final DutyState state;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final palette = context.palette;
    final sentAt = state.lastSentAt;
    final failing = state.reportFailing;
    return Row(
      children: [
        Icon(
          failing ? Icons.location_disabled : Icons.my_location,
          size: 18,
          color: failing ? palette.accent : palette.onHeader,
        ),
        const SizedBox(width: WasselSpace.s2),
        Expanded(
          child: Text(
            failing
                ? s.locationProblem
                : sentAt == null
                ? s.locationNotYet
                : '${s.locationShared} · ${s.lastShared(_time(sentAt))}',
            style: Theme.of(context).textTheme.bodySmall?.copyWith(
              color: palette.onHeader,
              fontWeight: failing ? FontWeight.w600 : null,
            ),
          ),
        ),
      ],
    );
  }

  static String _time(DateTime t) {
    final l = t.toLocal();
    String two(int n) => n.toString().padLeft(2, '0');
    return '${two(l.hour)}:${two(l.minute)}:${two(l.second)}';
  }
}
