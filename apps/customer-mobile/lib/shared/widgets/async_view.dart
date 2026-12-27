import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';

export 'package:dp_mobile_core/design.dart' show EmptyPanel;

/// Loading, error (with a retry) and data states of one provider, the same way everywhere
/// (plan §19.4). Offline shows the offline message; nothing retries by itself.
class AsyncView<T> extends StatelessWidget {
  const AsyncView({
    super.key,
    required this.value,
    required this.data,
    required this.onRetry,
    this.loading = const Center(child: CircularProgressIndicator()),
  });

  final AsyncValue<T> value;
  final Widget Function(T data) data;
  final VoidCallback onRetry;

  /// The outline of the content where it is known, else a spinner.
  final Widget loading;

  @override
  Widget build(BuildContext context) {
    return switch (value) {
      AsyncData(:final value) => data(value),
      AsyncError(:final error) => ErrorPanel(error: error, onRetry: onRetry),
      _ => loading,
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
