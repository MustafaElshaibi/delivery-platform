import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';

/// The one search box: a pill with a clear button while it holds text.
class SearchField extends StatelessWidget {
  const SearchField({
    super.key,
    required this.controller,
    required this.hint,
    this.focusNode,
    this.autofocus = false,
    this.onSubmitted,
  });

  final TextEditingController controller;
  final String hint;
  final FocusNode? focusNode;
  final bool autofocus;
  final ValueChanged<String>? onSubmitted;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    OutlineInputBorder line(Color color, double width) => OutlineInputBorder(
      borderRadius: const BorderRadius.all(Radius.circular(999)),
      borderSide: BorderSide(color: color, width: width),
    );
    return ValueListenableBuilder(
      valueListenable: controller,
      builder: (context, value, _) => TextField(
        key: const Key('search-input'),
        controller: controller,
        focusNode: focusNode,
        autofocus: autofocus,
        autocorrect: false,
        maxLength: 60,
        onSubmitted: onSubmitted,
        textInputAction: TextInputAction.search,
        decoration: InputDecoration(
          hintText: hint,
          counterText: '',
          prefixIcon: const Icon(Icons.search_rounded),
          suffixIcon: value.text.isEmpty
              ? null
              : IconButton(
                  key: const Key('search-clear'),
                  tooltip: AppStrings.of(context).clearSearch,
                  onPressed: controller.clear,
                  icon: const Icon(Icons.close_rounded),
                ),
          enabledBorder: line(scheme.outline, 1),
          focusedBorder: line(scheme.primary, 2),
        ),
      ),
    );
  }
}
