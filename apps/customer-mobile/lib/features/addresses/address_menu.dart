import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../shared/widgets/form_parts.dart';
import '../shop_providers.dart';

/// Texts of managing saved addresses (T-MOBILE-014).
class AddressMenuStrings {
  const AddressMenuStrings._({
    required this.more,
    required this.edit,
    required this.makeDefault,
    required this.remove,
    required this.removeTitle,
    required this.removeBody,
    required this.placeStays,
  });

  final String more;
  final String edit;
  final String makeDefault;
  final String remove;
  final String removeTitle;
  final String removeBody;
  final String placeStays;

  static AddressMenuStrings of(BuildContext context) =>
      Localizations.localeOf(context).languageCode == 'en' ? en : ar;

  static const ar = AddressMenuStrings._(
    more: 'خيارات العنوان',
    edit: 'تعديل',
    makeDefault: 'اجعله العنوان الأساسي',
    remove: 'حذف',
    removeTitle: 'حذف هذا العنوان؟',
    removeBody: 'لا تتأثر طلباتك السابقة.',
    placeStays: 'يبقى المكان على الخريطة كما هو. لمكان آخر أضف عنواناً جديداً.',
  );

  static const en = AddressMenuStrings._(
    more: 'Address options',
    edit: 'Edit',
    makeDefault: 'Make it the default',
    remove: 'Delete',
    removeTitle: 'Delete this address?',
    removeBody: 'Your past orders are not affected.',
    placeStays: 'The place on the map stays as it is. For another place, add a new address.',
  );
}

enum _Choice { edit, makeDefault, remove }

/// What can be done with a saved address beside delivering to it.
class AddressMenu extends ConsumerWidget {
  const AddressMenu({super.key, required this.address});

  final AddressDto address;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final t = AddressMenuStrings.of(context);
    return PopupMenuButton<_Choice>(
      key: Key('address-menu-${address.id}'),
      tooltip: t.more,
      onSelected: (choice) => switch (choice) {
        _Choice.edit => _edit(context),
        _Choice.makeDefault => _do(
          context,
          ref,
          () => ref.read(addressRepositoryProvider).makeDefault(address.id),
        ),
        _Choice.remove => _remove(context, ref),
      },
      itemBuilder: (_) => [
        PopupMenuItem(value: _Choice.edit, child: Text(t.edit)),
        if (!address.isDefault)
          PopupMenuItem(value: _Choice.makeDefault, child: Text(t.makeDefault)),
        PopupMenuItem(value: _Choice.remove, child: Text(t.remove)),
      ],
    );
  }

  Future<void> _edit(BuildContext context) => showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (_) => _EditSheet(address: address),
  );

  Future<void> _remove(BuildContext context, WidgetRef ref) async {
    final t = AddressMenuStrings.of(context);
    final sure = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: Text(t.removeTitle),
        content: Text(
          '${address.label}\n${address.details}\n\n${t.removeBody}',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialog).pop(false),
            child: Text(AppStrings.of(dialog).cancel),
          ),
          FilledButton(
            key: const Key('address-remove-confirm'),
            onPressed: () => Navigator.of(dialog).pop(true),
            child: Text(t.remove),
          ),
        ],
      ),
    );
    if (!(sure ?? false) || !context.mounted) return;
    await _do(
      context,
      ref,
      () => ref.read(addressRepositoryProvider).remove(address.id),
    );
  }

  /// The list is read again also after a failure: someone may have changed it elsewhere.
  Future<void> _do(
    BuildContext context,
    WidgetRef ref,
    Future<void> Function() action,
  ) async {
    final s = AppStrings.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final providers = ProviderScope.containerOf(context, listen: false);
    try {
      await action();
    } catch (error) {
      messenger.showSnackBar(SnackBar(content: Text(failureMessage(error, s))));
    } finally {
      providers.invalidate(addressesProvider);
    }
  }
}

class _EditSheet extends ConsumerStatefulWidget {
  const _EditSheet({required this.address});

  final AddressDto address;

  @override
  ConsumerState<_EditSheet> createState() => _EditSheetState();
}

class _EditSheetState extends ConsumerState<_EditSheet> {
  final _form = GlobalKey<FormState>();
  late final _label = TextEditingController(text: widget.address.label);
  late final _details = TextEditingController(text: widget.address.details);
  late final _notes = TextEditingController(text: widget.address.courierNotes);
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _label.dispose();
    _details.dispose();
    _notes.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!_form.currentState!.validate()) return;
    final s = AppStrings.of(context);
    final providers = ProviderScope.containerOf(context, listen: false);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(addressRepositoryProvider)
          .edit(
            widget.address,
            label: _label.text,
            details: _details.text,
            courierNotes: _notes.text,
          );
      providers.invalidate(addressesProvider);
      if (mounted) Navigator.of(context).pop();
    } catch (error) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = failureMessage(error, s);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    return SafeArea(
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(
          24,
          0,
          24,
          24 + MediaQuery.viewInsetsOf(context).bottom,
        ),
        child: Form(
          key: _form,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(AddressMenuStrings.of(context).placeStays),
              const SizedBox(height: WasselSpace.s4),
              TextFormField(
                key: const Key('edit-label'),
                controller: _label,
                maxLength: 40,
                decoration: InputDecoration(labelText: s.addressLabel),
                validator: (v) =>
                    (v == null || v.trim().isEmpty) ? s.required : null,
              ),
              TextFormField(
                key: const Key('edit-details'),
                controller: _details,
                maxLength: 500,
                maxLines: 3,
                minLines: 2,
                decoration: InputDecoration(labelText: s.addressDetails),
                validator: (v) =>
                    (v == null || v.trim().length < 5) ? s.detailsRule : null,
              ),
              TextFormField(
                key: const Key('edit-notes'),
                controller: _notes,
                maxLength: 300,
                decoration: InputDecoration(labelText: s.courierNotes),
              ),
              const SizedBox(height: WasselSpace.s3),
              ErrorText(_error),
              BusyButton(label: s.saveAddress, busy: _busy, onPressed: _save),
            ],
          ),
        ),
      ),
    );
  }
}
