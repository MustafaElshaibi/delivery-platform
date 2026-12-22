import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
import '../../shared/widgets/form_parts.dart';
import '../nominations/nomination_strings.dart';
import '../nominations/nominations_entry.dart';
import 'courier_application_repository.dart';
import 'courier_application_strings.dart';

const _vehicles = ['MOTORCYCLE', 'CAR', 'BICYCLE', 'ON_FOOT'];

/// Where the account stands as a courier, and the application form while one may be sent.
class CourierApplicationScreen extends ConsumerStatefulWidget {
  const CourierApplicationScreen({super.key});

  @override
  ConsumerState<CourierApplicationScreen> createState() =>
      _CourierApplicationScreenState();
}

class _CourierApplicationScreenState
    extends ConsumerState<CourierApplicationScreen> {
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    // Operations decide elsewhere.
    _lifecycle = AppLifecycleListener(
      onResume: () => ref.invalidate(courierApplicationProvider),
    );
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = CourierApplicationStrings.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(s.entry)),
      body: RefreshIndicator(
        onRefresh: () {
          ref.invalidate(applicationCitiesProvider);
          return ref.refresh(courierApplicationProvider.future);
        },
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            const NominationsEntry(),
            AsyncView(
              value: ref.watch(courierApplicationProvider),
              onRetry: () => ref.invalidate(courierApplicationProvider),
              data: (courier) => _State(courier: courier),
            ),
          ],
        ),
      ),
    );
  }
}

class _State extends StatelessWidget {
  const _State({required this.courier});

  final CourierDto? courier;

  @override
  Widget build(BuildContext context) {
    final s = CourierApplicationStrings.of(context);
    final c = courier;
    if (c == null) {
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
    final ended = c.employmentEndedAt != null;
    final status = c.status.toJson();
    final reason = c.statusReason;
    final (String title, String? text) = ended
        ? (s.endedTitle, s.endedBody)
        : switch (status) {
            'APPLIED' => (s.waitingTitle, s.waitingBody),
            'APPROVED' => (s.approvedTitle, s.approvedBody),
            'REJECTED' => (s.rejectedTitle, null),
            'SUSPENDED' => (s.suspendedTitle, s.suspendedBody),
            _ => (s.unknownStatus, null),
          };
    final employer = c.employerName;
    // The API accepts a new application after a rejection or an ended employment only.
    final mayApply = ended || status == 'REJECTED';
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          header: true,
          child: Text(
            title,
            key: const Key('application-state'),
            style: Theme.of(context).textTheme.headlineSmall,
          ),
        ),
        const SizedBox(height: 8),
        if (text != null) Text(text),
        if (employer != null && !ended) Text(s.employer(employer)),
        if (!ended &&
            reason != null &&
            (status == 'REJECTED' || status == 'SUSPENDED'))
          Text(s.reason(reason)),
        if (!ended && (status == 'APPLIED' || status == 'APPROVED'))
          Text(
            NominationStrings.of(context).vehicle(
              NominationStrings.of(context).vehicleName(c.vehicleType.toJson()),
            ),
          ),
        if (mayApply) ...[
          const Divider(height: 32),
          if (!ended) Text(s.applyAgain),
          const SizedBox(height: 8),
          const _ApplyForm(),
        ],
      ],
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
  String? _city;
  String? _vehicle;
  bool _busy = false;
  Object? _error;

  Future<void> _send() async {
    setState(() => _error = null);
    if (!_form.currentState!.validate()) return;
    setState(() => _busy = true);
    // The state above replaces this form once the application exists.
    final providers = ProviderScope.containerOf(context, listen: false);
    final repository = ref.read(courierApplicationRepositoryProvider);
    try {
      await repository.apply(cityId: _city!, vehicle: _vehicle!);
      providers.invalidate(courierApplicationProvider);
      if (mounted) setState(() => _busy = false);
    } catch (error) {
      final failure = toApiFailure(error);
      final code = failure is ServerRejection ? failure.code : null;
      // Sent before (a lost response) or decided meanwhile: read where it stands.
      if (code == 'COURIER_APPLICATION_EXISTS') {
        providers.invalidate(courierApplicationProvider);
      }
      if (code == 'CITY_NOT_FOUND') {
        providers.invalidate(applicationCitiesProvider);
        _city = null;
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

  /// The server's refusal of one field, shown under it.
  String? _fieldError(String field, String message) {
    final error = _error;
    return error is ServerRejection &&
            error.details.any((d) => d.field == field)
        ? message
        : null;
  }

  String? _message(Object? error) {
    if (error == null) return null;
    final failure = toApiFailure(error);
    final own = failure is ServerRejection
        ? CourierApplicationStrings.of(context).forCode(failure.code)
        : null;
    return own ?? failureMessage(failure, AppStrings.of(context));
  }

  @override
  Widget build(BuildContext context) {
    final s = CourierApplicationStrings.of(context);
    final me = ref.watch(profileProvider).value;
    if (me != null && !me.phoneVerified) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(s.verifyFirst),
          const SizedBox(height: 8),
          FilledButton(
            key: const Key('application-verify'),
            onPressed: () =>
                context.go(Routes.verifyThen(Routes.courierApplication)),
            child: Text(s.verifyNow),
          ),
        ],
      );
    }
    final arabic = Localizations.localeOf(context).languageCode != 'en';
    final vehicles = NominationStrings.of(context);
    return AsyncView(
      value: ref.watch(applicationCitiesProvider),
      onRetry: () => ref.invalidate(applicationCitiesProvider),
      data: (cities) {
        if (cities.isEmpty) return Text(s.noCities);
        final chosen = cities.any((c) => c.id == _city) ? _city : null;
        return Form(
          key: _form,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              DropdownButtonFormField<String>(
                key: const Key('application-city'),
                initialValue: chosen,
                decoration: InputDecoration(
                  labelText: s.city,
                  errorText: _fieldError('cityId', s.chooseCity),
                ),
                items: [
                  for (final c in cities)
                    DropdownMenuItem(
                      value: c.id,
                      child: Text(arabic ? c.nameAr : c.nameEn),
                    ),
                ],
                onChanged: _busy ? null : (v) => _city = v,
                validator: (v) => v == null ? s.chooseCity : null,
              ),
              const SizedBox(height: 12),
              DropdownButtonFormField<String>(
                key: const Key('application-vehicle'),
                initialValue: _vehicle,
                decoration: InputDecoration(
                  labelText: s.vehicle,
                  errorText: _fieldError('vehicleType', s.chooseVehicle),
                ),
                items: [
                  for (final code in _vehicles)
                    DropdownMenuItem(
                      value: code,
                      child: Text(vehicles.vehicleName(code)),
                    ),
                ],
                onChanged: _busy ? null : (v) => _vehicle = v,
                validator: (v) => v == null ? s.chooseVehicle : null,
              ),
              const SizedBox(height: 12),
              ErrorText(_message(_error)),
              BusyButton(
                key: const Key('send-application'),
                label: s.send,
                busy: _busy,
                onPressed: _send,
              ),
            ],
          ),
        );
      },
    );
  }
}
