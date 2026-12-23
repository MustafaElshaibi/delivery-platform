import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';

/// Loading, error (with a retry) and data states of one provider, the same way everywhere
/// (plan §19.4). Offline shows the offline message; nothing retries by itself.
class AsyncView<T> extends StatelessWidget {
  const AsyncView({
    super.key,
    required this.value,
    required this.data,
    required this.onRetry,
  });

  final AsyncValue<T> value;
  final Widget Function(T data) data;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return switch (value) {
      AsyncData(:final value) => data(value),
      AsyncError(:final error) => ErrorPanel(error: error, onRetry: onRetry),
      _ => const Center(child: CircularProgressIndicator()),
    };
  }
}

class ErrorPanel extends StatelessWidget {
  const ErrorPanel({super.key, required this.error, required this.onRetry});

  final Object error;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    return EmptyPanel(
      picture: Icon(
        Icons.cloud_off_rounded,
        size: 40,
        color: context.palette.onTile,
      ),
      message: failureMessage(error, s),
      action: FilledButton(onPressed: onRetry, child: Text(s.retry)),
    );
  }
}

/// A centred message with an optional action, for empty states. The bag of the logo stands above
/// it unless another [picture] is given. Scrolls when there is little room.
class EmptyPanel extends StatelessWidget {
  const EmptyPanel({
    super.key,
    required this.message,
    this.title,
    this.action,
    this.picture,
  });

  final String? title;
  final String message;
  final Widget? action;
  final Widget? picture;

  @override
  Widget build(BuildContext context) {
    final heading = title;
    final theme = Theme.of(context);
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(WasselSpace.s6),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 360),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              ExcludeSemantics(
                child: Container(
                  width: 104,
                  height: 104,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    color: context.palette.tilePeach,
                    shape: BoxShape.circle,
                  ),
                  child:
                      picture ??
                      WasselMark(size: 52, color: context.palette.onTile),
                ),
              ),
              const SizedBox(height: WasselSpace.s5),
              if (heading != null) ...[
                Text(
                  heading,
                  style: theme.textTheme.titleLarge,
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: WasselSpace.s2),
              ],
              Text(
                message,
                textAlign: TextAlign.center,
                style: theme.textTheme.bodyMedium?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
              if (action != null) ...[
                const SizedBox(height: WasselSpace.s5),
                action!,
              ],
            ],
          ),
        ),
      ),
    );
  }
}
