import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/routing/gate.dart';

/// The home's search field: a button that looks like a field, opening the search screen where
/// the typing happens.
class SearchField extends StatelessWidget {
  const SearchField({super.key});

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
    child: Semantics(
      button: true,
      child: InkWell(
        key: const Key('open-search'),
        borderRadius: BorderRadius.circular(4),
        onTap: () => context.push(Routes.search),
        child: InputDecorator(
          decoration: const InputDecoration(
            prefixIcon: Icon(Icons.search),
            border: OutlineInputBorder(),
            isDense: true,
          ),
          child: Text(AppStrings.of(context).searchHint),
        ),
      ),
    ),
  );
}
