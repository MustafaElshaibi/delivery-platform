import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/location/location_source.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import '../../shared/map/base_map.dart';
import '../../shared/widgets/async_view.dart';
import '../../shared/widgets/form_parts.dart';
import '../addresses/map_picker.dart';
import '../shop_providers.dart';
import '../stores/store_type_icon.dart';
import 'merchant_application_repository.dart';
import 'merchant_application_strings.dart';

String _messageFor(BuildContext context, Object error) {
  final failure = toApiFailure(error);
  final own = failure is ServerRejection
      ? MerchantApplicationStrings.of(context).forCode(failure.code)
      : null;
  return own ?? failureMessage(failure, AppStrings.of(context));
}

/// "Add your store": where the account's application stands, and the form while one may be sent.
class MerchantApplicationScreen extends ConsumerStatefulWidget {
  const MerchantApplicationScreen({super.key});

  @override
  ConsumerState<MerchantApplicationScreen> createState() =>
      _MerchantApplicationScreenState();
}

class _MerchantApplicationScreenState
    extends ConsumerState<MerchantApplicationScreen> {
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    // Staff decide elsewhere.
    _lifecycle = AppLifecycleListener(
      onResume: () => ref.invalidate(merchantApplicationProvider),
    );
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = MerchantApplicationStrings.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(s.entry)),
      body: RefreshIndicator(
        onRefresh: () {
          ref.invalidate(merchantApplicationOptionsProvider);
          return ref.refresh(merchantApplicationProvider.future);
        },
        child: SingleChildScrollView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.all(16),
          child: AsyncView(
            value: ref.watch(merchantApplicationProvider),
            onRetry: () => ref.invalidate(merchantApplicationProvider),
            data: (application) => _State(application: application),
          ),
        ),
      ),
    );
  }
}

class _State extends StatelessWidget {
  const _State({required this.application});

  final OwnMerchantApplicationDto? application;

  @override
  Widget build(BuildContext context) {
    final s = MerchantApplicationStrings.of(context);
    final theme = Theme.of(context).textTheme;
    final a = application;
    if (a == null) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(s.intro),
          const SizedBox(height: 8),
          Text(s.needs),
          const SizedBox(height: 16),
          const _ApplyForm(),
        ],
      );
    }
    final state = a.state.toJson();
    final (String title, String? text) = switch (state) {
      'PENDING_REVIEW' => (s.waitingTitle, s.waitingBody),
      'APPROVED' => (s.approvedTitle, s.approvedBody),
      'REJECTED' => (s.rejectedTitle, null),
      'CLOSED' => (s.closedTitle, null),
      _ => (s.unknownStatus, null),
    };
    final ended = state == 'REJECTED' || state == 'CLOSED';
    final reason = a.reason;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          header: true,
          child: Text(
            title,
            key: const Key('merchant-state'),
            style: theme.headlineSmall,
          ),
        ),
        const SizedBox(height: 8),
        ListTile(
          contentPadding: EdgeInsets.zero,
          leading: StoreTypeTile(iconKey: a.storeType.icon.toJson()),
          title: Text(s.arabic ? a.nameAr ?? a.name : a.name),
          subtitle: Text(
            s.arabic
                ? '${a.storeType.nameAr}، ${a.cityNameAr}'
                : '${a.storeType.name}, ${a.cityNameEn}',
          ),
        ),
        if (text != null) Text(text),
        if (ended && reason != null) Text(s.reason(reason)),
        if (!ended) _NextSteps(application: a),
        if (ended) ...[
          const Divider(height: 32),
          Text(a.mayApplyAgain ? s.applyAgain : s.noMoreNow),
          const SizedBox(height: 12),
          if (a.mayApplyAgain) const _ApplyForm(),
        ],
      ],
    );
  }
}

class _NextSteps extends StatelessWidget {
  const _NextSteps({required this.application});

  final OwnMerchantApplicationDto application;

  @override
  Widget build(BuildContext context) {
    final s = MerchantApplicationStrings.of(context);
    final theme = Theme.of(context).textTheme;
    final a = application;
    final url = a.consoleUrl;
    final email = a.signInEmail;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Divider(height: 32),
        Semantics(
          header: true,
          child: Text(s.nextSteps, style: theme.titleMedium),
        ),
        const SizedBox(height: 8),
        Text(a.documents.isEmpty ? s.noDocuments : s.documents),
        for (final d in a.documents)
          ListTile(
            contentPadding: EdgeInsets.zero,
            dense: true,
            leading: Icon(
              d.status.toJson() == 'ACCEPTED'
                  ? Icons.check_circle_outline
                  : Icons.description_outlined,
            ),
            title: Text(s.documentName(d.type.toJson())),
            subtitle: Text(s.documentState(d.status.toJson())),
          ),
        const SizedBox(height: 8),
        if (url == null)
          Text(s.consoleNoUrl)
        else
          SelectableText(s.console(url), key: const Key('merchant-console')),
        const SizedBox(height: 8),
        if (email == null) const _AddEmail() else Text(s.signIn(email)),
      ],
    );
  }
}

/// Adds and confirms the email the store console signs in with.
class _AddEmail extends ConsumerStatefulWidget {
  const _AddEmail();

  @override
  ConsumerState<_AddEmail> createState() => _AddEmailState();
}

class _AddEmailState extends ConsumerState<_AddEmail> {
  final _form = GlobalKey<FormState>();
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _code = TextEditingController();
  String? _challenge;
  bool _busy = false;
  Object? _error;

  @override
  void dispose() {
    _email.dispose();
    _password.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_form.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final providers = ProviderScope.containerOf(context, listen: false);
    final repository = ref.read(merchantApplicationRepositoryProvider);
    try {
      final challenge = _challenge;
      if (challenge == null) {
        final sent = await repository.requestEmail(
          email: _email.text,
          password: _password.text,
        );
        if (mounted) setState(() => _challenge = sent);
      } else {
        await repository.confirmEmail(challengeId: challenge, code: _code.text);
        providers.invalidate(merchantApplicationProvider);
      }
    } catch (error) {
      if (mounted) setState(() => _error = error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = MerchantApplicationStrings.of(context);
    final error = _error;
    return Form(
      key: _form,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(s.addEmailBody),
          const SizedBox(height: 12),
          if (_challenge == null) ...[
            TextFormField(
              key: const Key('merchant-email'),
              controller: _email,
              keyboardType: TextInputType.emailAddress,
              autofillHints: const [AutofillHints.email],
              textDirection: TextDirection.ltr,
              decoration: InputDecoration(labelText: s.email),
              validator: (v) =>
                  (v ?? '').trim().contains('@') ? null : s.emailInvalid,
            ),
            const SizedBox(height: 12),
            PasswordField(
              controller: _password,
              label: s.password,
              fieldKey: const Key('merchant-password'),
            ),
          ] else ...[
            Text(s.codeSent(_email.text.trim())),
            const SizedBox(height: 12),
            CodeField(controller: _code),
          ],
          const SizedBox(height: 12),
          ErrorText(error == null ? null : _messageFor(context, error)),
          BusyButton(
            key: const Key('merchant-email-send'),
            label: _challenge == null ? s.sendCode : s.confirmEmail,
            busy: _busy,
            onPressed: _submit,
          ),
        ],
      ),
    );
  }
}

class _ApplyForm extends ConsumerStatefulWidget {
  const _ApplyForm();

  @override
  ConsumerState<_ApplyForm> createState() => _ApplyFormState();
}

class _ApplyFormState extends ConsumerState<_ApplyForm> {
  final _form = GlobalKey<FormState>();
  final _name = TextEditingController();
  final _nameAr = TextEditingController();
  final _address = TextEditingController();
  final _phone = TextEditingController();
  final _note = TextEditingController();
  String? _city;
  String? _kind;
  GeoPoint? _point;
  bool _checked = false;
  bool _locating = false;
  bool _busy = false;
  Object? _error;

  /// The last send: the same content keeps its key, so a retry after a lost answer creates
  /// nothing twice.
  (String, String)? _attempt;

  @override
  void dispose() {
    for (final c in [_name, _nameAr, _address, _phone, _note]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _place(Future<GeoPoint?> Function() find) async {
    final s = AppStrings.of(context);
    setState(() {
      _locating = true;
      _error = null;
    });
    try {
      final point = await find();
      if (point != null && mounted) setState(() => _point = point);
    } on LocationUnavailable catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(s.locationProblem(e.problem))));
      }
    } catch (error) {
      if (mounted) setState(() => _error = error);
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  Future<void> _locate() =>
      _place(() => ref.read(locationSourceProvider).current());

  Future<void> _onMap(MapTilesDto tiles) => _place(() async {
    var start = _point;
    final chosen = start != null && insideTileArea(tiles, start);
    if (!chosen) {
      final area = tileArea(tiles);
      start = area == null
          ? await ref.read(locationSourceProvider).current()
          : GeoPoint(
              (area.southWest.latitude + area.northEast.latitude) / 2,
              (area.southWest.longitude + area.northEast.longitude) / 2,
            );
    }
    if (!mounted) return null;
    return Navigator.of(context).push<GeoPoint>(
      MaterialPageRoute(
        builder: (_) =>
            MapPickerPage(tiles: tiles, start: start!, startIsChoice: chosen),
      ),
    );
  });

  Future<void> _send(
    ApplicationMarketDto market,
    ApplicationCityDto city,
    StoreTypeSummaryDto kind,
  ) async {
    final s = MerchantApplicationStrings.of(context);
    final point = _point!;
    String? optional(TextEditingController c) =>
        c.text.trim().isEmpty ? null : c.text.trim();
    final application = MerchantApplicationRequestDto(
      marketId: market.marketId,
      cityId: city.id,
      storeType: kind.code,
      name: _name.text.trim(),
      nameAr: optional(_nameAr),
      addressText: _address.text.trim(),
      location: StoreLocationDto(lat: point.lat, lng: point.lng),
      phone: optional(_phone),
      note: optional(_note),
    );
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: Text(s.confirmTitle),
        content: Text(
          s.confirmBody(
            application.name,
            s.arabic ? kind.nameAr : kind.name,
            s.arabic ? city.nameAr : city.nameEn,
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialog).pop(false),
            child: Text(AppStrings.of(context).cancel),
          ),
          FilledButton(
            key: const Key('merchant-confirm'),
            onPressed: () => Navigator.of(dialog).pop(true),
            child: Text(s.send),
          ),
        ],
      ),
    );
    if (!(confirmed ?? false) || !mounted) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    // The state above replaces this form once the application exists.
    final providers = ProviderScope.containerOf(context, listen: false);
    final repository = ref.read(merchantApplicationRepositoryProvider);
    final content = application.toJson().toString();
    if (_attempt?.$1 != content) _attempt = (content, newRequestId());
    try {
      await repository.apply(
        application: application,
        idempotencyKey: _attempt!.$2,
      );
      providers.invalidate(merchantApplicationProvider);
      if (mounted) setState(() => _busy = false);
    } catch (error) {
      final failure = toApiFailure(error);
      final code = failure is ServerRejection ? failure.code : null;
      // Sent before or decided meanwhile: read where it stands.
      if (code == 'MERCHANT_APPLICATION_EXISTS' ||
          code == 'MERCHANT_APPLICATION_LIMIT') {
        providers.invalidate(merchantApplicationProvider);
      }
      if (code == 'CITY_NOT_FOUND' || code == 'STORE_TYPE_NOT_AVAILABLE') {
        providers.invalidate(merchantApplicationOptionsProvider);
      }
      if (code == 'PHONE_NOT_VERIFIED') providers.invalidate(profileProvider);
      if (mounted) {
        setState(() {
          _error = failure;
          _busy = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = MerchantApplicationStrings.of(context);
    final me = ref.watch(profileProvider).value;
    if (me != null && !me.phoneVerified) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(s.verifyFirst),
          const SizedBox(height: 8),
          FilledButton(
            key: const Key('merchant-verify'),
            onPressed: () =>
                context.go(Routes.verifyThen(Routes.merchantApplication)),
            child: Text(s.verifyNow),
          ),
        ],
      );
    }
    return AsyncView(
      value: ref.watch(merchantApplicationOptionsProvider),
      onRetry: () => ref.invalidate(merchantApplicationOptionsProvider),
      data: (markets) => markets.isEmpty ? Text(s.noCities) : _fields(markets),
    );
  }

  Widget _fields(List<ApplicationMarketDto> markets) {
    final s = MerchantApplicationStrings.of(context);
    final a = AppStrings.of(context);
    final cities = [for (final m in markets) ...m.cities];
    if (!cities.any((c) => c.id == _city)) {
      _city = cities.length == 1 ? cities.single.id : null;
    }
    final at = _point;
    final place = switch (_city) {
      final city? => mapOfCity(city),
      null => at == null ? anywhere : mapAround(at.lat, at.lng),
    };
    final loaded = ref.watch(mapTilesProvider(place)).value;
    final tiles = hasTiles(loaded) ? loaded : null;
    ApplicationMarketDto? market;
    ApplicationCityDto? city;
    for (final m in markets) {
      for (final c in m.cities) {
        if (c.id == _city) (market, city) = (m, c);
      }
    }
    final kind = market?.storeTypes.where((k) => k.code == _kind).firstOrNull;
    final point = _point;
    final error = _error;
    final scheme = Theme.of(context).colorScheme;
    Widget missing(String text) =>
        Text(text, style: TextStyle(color: scheme.error));
    const gap = SizedBox(height: 12);
    TextFormField field(
      String key,
      TextEditingController controller,
      String label, {
      int maxLength = 150,
      String? hint,
      TextInputType? keyboard,
      String? Function(String text)? check,
    }) => TextFormField(
      key: Key(key),
      controller: controller,
      enabled: !_busy,
      keyboardType: keyboard,
      maxLength: maxLength,
      decoration: InputDecoration(
        labelText: label,
        hintText: hint,
        counterText: '',
      ),
      validator: check == null ? null : (v) => check((v ?? '').trim()),
    );
    return Form(
      key: _form,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          DropdownButtonFormField<String>(
            key: const Key('merchant-city'),
            initialValue: _city,
            isExpanded: true,
            decoration: InputDecoration(labelText: s.city),
            items: [
              for (final c in cities)
                DropdownMenuItem(
                  value: c.id,
                  child: Text(s.arabic ? c.nameAr : c.nameEn),
                ),
            ],
            onChanged: _busy ? null : (v) => setState(() => _city = v),
            validator: (v) => v == null ? s.chooseCity : null,
          ),
          if (market != null) ...[
            gap,
            Text(s.kind, style: Theme.of(context).textTheme.titleSmall),
            const SizedBox(height: 4),
            Wrap(
              spacing: 8,
              runSpacing: 4,
              children: [
                for (final k in market.storeTypes)
                  ChoiceChip(
                    key: Key('merchant-kind-${k.code}'),
                    avatar: Icon(storeTypeIcon(k.icon.toJson()), size: 18),
                    showCheckmark: false,
                    label: Text(s.arabic ? k.nameAr : k.name),
                    selected: _kind == k.code,
                    onSelected: _busy
                        ? null
                        : (_) => setState(() => _kind = k.code),
                  ),
              ],
            ),
            if (_checked && kind == null) missing(s.chooseKind),
          ],
          gap,
          field(
            'merchant-name',
            _name,
            s.name,
            check: (v) => v.isEmpty ? a.required : null,
          ),
          gap,
          field('merchant-name-ar', _nameAr, s.nameAr),
          gap,
          field(
            'merchant-address',
            _address,
            s.address,
            hint: s.addressHint,
            maxLength: 500,
            check: (v) => v.length < 5 ? s.addressShort : null,
          ),
          gap,
          field(
            'merchant-phone',
            _phone,
            s.phone,
            maxLength: 32,
            keyboard: TextInputType.phone,
            check: (v) => v.isNotEmpty && v.length < 5 ? a.required : null,
          ),
          gap,
          field('merchant-note', _note, s.note, maxLength: 500),
          gap,
          Text(s.position, style: Theme.of(context).textTheme.titleSmall),
          const SizedBox(height: 8),
          if (point != null) ...[
            if (tiles != null) PointPreview(tiles: tiles, point: point),
            Text(
              formatPoint(point),
              key: const Key('merchant-point'),
              textDirection: TextDirection.ltr,
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 8),
          ],
          OutlinedButton.icon(
            key: const Key('merchant-locate'),
            onPressed: _locating || _busy ? null : _locate,
            icon: const Icon(Icons.my_location),
            label: Text(a.useMyLocation),
          ),
          if (tiles != null) ...[
            const SizedBox(height: 8),
            OutlinedButton.icon(
              key: const Key('merchant-map'),
              onPressed: _locating || _busy ? null : () => _onMap(tiles),
              icon: const Icon(Icons.map_outlined),
              label: Text(a.chooseOnMap),
            ),
          ],
          if (_checked && point == null) missing(s.choosePosition),
          gap,
          ErrorText(error == null ? null : _messageFor(context, error)),
          BusyButton(
            key: const Key('merchant-send'),
            label: s.send,
            busy: _busy,
            onPressed: () {
              setState(() => _checked = true);
              final valid = _form.currentState!.validate();
              if (!valid || kind == null || _point == null) return;
              _send(market!, city!, kind);
            },
          ),
        ],
      ),
    );
  }
}
