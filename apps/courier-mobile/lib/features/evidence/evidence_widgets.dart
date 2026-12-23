import 'dart:typed_data';

import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import 'evidence_controller.dart';
import 'evidence_repository.dart';
import 'photo_picker.dart';

/// "Take a photo" and "Choose a photo" for one delivery, with why the last one failed.
class PhotoButtons extends ConsumerWidget {
  const PhotoButtons({super.key, required this.delivery, this.enabled = true});

  final DeliveryRef delivery;
  final bool enabled;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context).evidence;
    final state = ref.watch(evidenceProvider);
    final controller = ref.read(evidenceProvider.notifier);
    final on = enabled && !state.picking;
    final problem = state.pickProblem;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            OutlinedButton.icon(
              key: const Key('take-photo'),
              onPressed: on
                  ? () => controller.pick(delivery, PhotoSource.camera)
                  : null,
              icon: const Icon(Icons.photo_camera_outlined),
              label: Text(s.takePhoto),
            ),
            OutlinedButton.icon(
              key: const Key('choose-photo'),
              onPressed: on
                  ? () => controller.pick(delivery, PhotoSource.gallery)
                  : null,
              icon: const Icon(Icons.photo_library_outlined),
              label: Text(s.choosePhoto),
            ),
          ],
        ),
        if (problem != null)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Semantics(
              liveRegion: true,
              child: Notice(
                key: const Key('photo-problem'),
                message: s.problem(problem),
                icon: Icons.error_outline_rounded,
                tone: Tone.bad,
              ),
            ),
          ),
      ],
    );
  }
}

/// A photo not attached yet: waiting for the report, being sent, or failed.
class PendingPhotoTile extends ConsumerWidget {
  const PendingPhotoTile({
    super.key,
    required this.photo,
    this.reported = true,
    this.closed = false,
  });

  final PendingPhoto photo;
  final bool reported;
  final bool closed;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final strings = AppStrings.of(context);
    final s = strings.evidence;
    final controller = ref.read(evidenceProvider.notifier);
    final problem = photo.problem;
    final text = photo.uploading
        ? s.sending
        : problem != null
        ? failureMessage(problem, strings)
        : reported
        ? s.notSent
        : s.waitingForReport;
    return ListTile(
      key: Key('pending-${photo.localId}'),
      contentPadding: EdgeInsets.zero,
      leading: _Thumbnail(photo.bytes),
      title: Text(photo.fileName, textDirection: TextDirection.ltr),
      subtitle: Semantics(liveRegion: true, child: Text(text)),
      trailing: photo.uploading
          ? const SizedBox.square(
              dimension: 20,
              child: CircularProgressIndicator(strokeWidth: 2),
            )
          : Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (reported && !closed)
                  IconButton(
                    key: Key('retry-${photo.localId}'),
                    tooltip: strings.retry,
                    icon: const Icon(Icons.refresh),
                    onPressed: () => controller.upload(photo.localId),
                  ),
                IconButton(
                  key: Key('discard-${photo.localId}'),
                  tooltip: s.remove,
                  icon: const Icon(Icons.close),
                  onPressed: () => controller.discard(photo.localId),
                ),
              ],
            ),
    );
  }
}

class _Thumbnail extends StatelessWidget {
  const _Thumbnail(this.bytes);

  final Uint8List? bytes;

  @override
  Widget build(BuildContext context) {
    const placeholder = SizedBox.square(
      dimension: 56,
      child: Icon(Icons.image_outlined),
    );
    final data = bytes;
    if (data == null) return placeholder;
    return ClipRRect(
      borderRadius: BorderRadius.circular(WasselRadius.control),
      child: Image.memory(
        data,
        width: 56,
        height: 56,
        cacheWidth: 168,
        fit: BoxFit.cover,
        excludeFromSemantics: true,
        errorBuilder: (_, _, _) => placeholder,
      ),
    );
  }
}

/// The failed delivery the courier reported: its photos, and adding more while it is open.
class IncidentCard extends ConsumerWidget {
  const IncidentCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final strings = AppStrings.of(context);
    final s = strings.evidence;
    final state = ref.watch(evidenceProvider);
    final controller = ref.read(evidenceProvider.notifier);
    final incident = state.incident;
    if (incident == null) return const SizedBox.shrink();
    final theme = Theme.of(context);
    final pending = state.pendingFor(incident.deliveryId);
    final listProblem = state.listProblem;
    return Card(
      key: const Key('incident-card'),
      margin: const EdgeInsets.symmetric(vertical: WasselSpace.s3),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              s.incidentTitle(incident.storeName),
              style: theme.textTheme.titleMedium,
            ),
            const SizedBox(height: 8),
            if (state.closed)
              Notice(key: const Key('incident-closed'), message: s.closed)
            else
              PhotoButtons(delivery: incident),
            for (final p in pending)
              PendingPhotoTile(photo: p, closed: state.closed),
            if (listProblem != null) ...[
              Notice(
                key: const Key('evidence-list-problem'),
                message: failureMessage(listProblem, strings),
                icon: Icons.error_outline_rounded,
                tone: Tone.bad,
              ),
              TextButton(
                key: const Key('evidence-reload'),
                onPressed: controller.refresh,
                child: Text(strings.retry),
              ),
            ],
            for (final item in state.items)
              _EvidenceTile(
                item: item,
                thumbnail: state.thumbnails[item.id],
                closed: state.closed,
              ),
            TextButton(
              key: const Key('incident-dismiss'),
              onPressed: pending.any((p) => p.uploading)
                  ? null
                  : controller.dismiss,
              child: Text(pending.isEmpty ? s.close : s.closeAndDiscard),
            ),
          ],
        ),
      ),
    );
  }
}

class _EvidenceTile extends ConsumerWidget {
  const _EvidenceTile({
    required this.item,
    required this.thumbnail,
    required this.closed,
  });

  final Evidence item;
  final Uint8List? thumbnail;
  final bool closed;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context).evidence;
    final wrong = item.supersededAt != null;
    final at = item.createdAt.toLocal();
    String two(int n) => n.toString().padLeft(2, '0');
    final time =
        '${at.year}-${two(at.month)}-${two(at.day)} '
        '${two(at.hour)}:${two(at.minute)}';
    return ListTile(
      key: Key('evidence-${item.id}'),
      contentPadding: EdgeInsets.zero,
      leading: _Thumbnail(thumbnail),
      title: Text(
        item.fileName ?? s.photo,
        textDirection: item.fileName == null ? null : TextDirection.ltr,
      ),
      subtitle: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(time, textDirection: TextDirection.ltr),
          if (wrong) Text(s.markedWrong(item.supersedeReason ?? '')),
          if (!wrong && !closed)
            TextButton(
              key: Key('mark-wrong-${item.id}'),
              onPressed: () {
                ref.read(evidenceProvider.notifier).clearMarkProblem();
                showDialog<void>(
                  context: context,
                  builder: (_) => _MarkWrongDialog(evidenceId: item.id),
                );
              },
              child: Text(s.markWrong),
            ),
        ],
      ),
    );
  }
}

class _MarkWrongDialog extends ConsumerStatefulWidget {
  const _MarkWrongDialog({required this.evidenceId});

  final String evidenceId;

  @override
  ConsumerState<_MarkWrongDialog> createState() => _MarkWrongDialogState();
}

class _MarkWrongDialogState extends ConsumerState<_MarkWrongDialog> {
  final _reason = TextEditingController();

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final strings = AppStrings.of(context);
    final s = strings.evidence;
    final state = ref.watch(evidenceProvider);
    final problem = state.markProblem;
    return AlertDialog(
      title: Text(s.markWrong),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          TextField(
            key: const Key('wrong-reason'),
            controller: _reason,
            maxLength: 500,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(labelText: strings.job.reason),
          ),
          if (problem != null)
            Text(
              failureMessage(problem, strings),
              key: const Key('wrong-problem'),
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(strings.job.cancel),
        ),
        FilledButton(
          key: const Key('confirm-wrong'),
          onPressed: _reason.text.trim().length < 3 || state.marking
              ? null
              : () async {
                  final navigator = Navigator.of(context);
                  final done = await ref
                      .read(evidenceProvider.notifier)
                      .markAsWrong(widget.evidenceId, _reason.text);
                  if (done && context.mounted) navigator.pop();
                },
          child: Text(s.markWrong),
        ),
      ],
    );
  }
}
