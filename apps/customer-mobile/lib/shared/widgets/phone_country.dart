import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:dp_mobile_core/formatting.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';

/// The country a phone number is typed for. Yemen, the launch country, is only the starting
/// choice: the number is sent as typed and the server reads it in the selected country.
class PhoneCountry extends Notifier<({String code, String dialCode})> {
  @override
  ({String code, String dialCode}) build() => (code: 'YE', dialCode: '967');

  void select(PhoneCountryDto country) =>
      state = (code: country.code, dialCode: country.dialCode);
}

final phoneCountryProvider =
    NotifierProvider<PhoneCountry, ({String code, String dialCode})>(
      PhoneCountry.new,
    );

final phoneCountriesProvider = FutureProvider<List<PhoneCountryDto>>(
  (ref) async => (await callApi(
    () => ref.watch(mobileApiProvider).api.auth.phoneCountriesList(),
  )).data,
  retry: (_, _) => null,
);

/// The dialling-code button of a phone field; opens a searchable list of countries.
class PhoneCountryButton extends ConsumerWidget {
  const PhoneCountryButton({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final selected = ref.watch(phoneCountryProvider);
    return TextButton(
      key: const Key('phone-country'),
      onPressed: () => showDialog<void>(
        context: context,
        builder: (_) => const _CountryDialog(),
      ),
      child: Text(
        '${selected.code} +${selected.dialCode}',
        textDirection: TextDirection.ltr,
      ),
    );
  }
}

class _CountryDialog extends ConsumerStatefulWidget {
  const _CountryDialog();

  @override
  ConsumerState<_CountryDialog> createState() => _CountryDialogState();
}

class _CountryDialogState extends ConsumerState<_CountryDialog> {
  String _query = '';

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    String name(PhoneCountryDto c) => arabic ? c.nameAr : c.nameEn;
    final query = toAsciiDigits(_query).trim().toLowerCase();
    return AlertDialog(
      content: SizedBox(
        width: 320,
        height: 420,
        child: Column(
          children: [
            TextField(
              key: const Key('country-search'),
              decoration: const InputDecoration(icon: Icon(Icons.search)),
              onChanged: (v) => setState(() => _query = v),
            ),
            Expanded(
              child: ref
                  .watch(phoneCountriesProvider)
                  .when(
                    loading: () =>
                        const Center(child: CircularProgressIndicator()),
                    error: (error, _) => Center(
                      child: TextButton(
                        onPressed: () => ref.invalidate(phoneCountriesProvider),
                        child: Text(failureMessage(error, s)),
                      ),
                    ),
                    data: (all) {
                      final found = [
                        for (final c in all)
                          if (c.nameEn.toLowerCase().contains(query) ||
                              c.nameAr.contains(query) ||
                              c.dialCode.startsWith(
                                query.replaceFirst('+', ''),
                              ))
                            c,
                      ];
                      return ListView.builder(
                        itemCount: found.length,
                        itemBuilder: (_, i) => ListTile(
                          title: Text(name(found[i])),
                          trailing: Text(
                            '+${found[i].dialCode}',
                            textDirection: TextDirection.ltr,
                          ),
                          onTap: () {
                            ref
                                .read(phoneCountryProvider.notifier)
                                .select(found[i]);
                            Navigator.of(context).pop();
                          },
                        ),
                      );
                    },
                  ),
            ),
          ],
        ),
      ),
    );
  }
}
