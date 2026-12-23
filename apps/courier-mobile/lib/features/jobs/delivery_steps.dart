import '../../core/l10n/app_strings.dart';
import 'job_repository.dart';

/// What a delivery status means on the screen: its words, its place on the way (0 to 3) and the
/// one action it allows. A status from a newer server keeps its own name and offers nothing.
class DeliveryStep {
  const DeliveryStep(this.title, this.index, this.actionLabel, this.action);

  factory DeliveryStep.of(String status, JobStrings s) => switch (status) {
    'ASSIGNED' => DeliveryStep(
      s.statusAssigned,
      0,
      s.arrived,
      DeliveryAction.arrived,
    ),
    'AT_STORE' => DeliveryStep(
      s.statusAtStore,
      1,
      s.pickedUp,
      DeliveryAction.pickedUp,
    ),
    'PICKED_UP' => DeliveryStep(
      s.statusPickedUp,
      2,
      s.departed,
      DeliveryAction.departed,
    ),
    'EN_ROUTE' => DeliveryStep(
      s.statusEnRoute,
      3,
      s.delivered,
      DeliveryAction.delivered,
    ),
    _ => DeliveryStep(status, null, null, null),
  };

  static const count = 4;

  final String title;
  final int? index;
  final String? actionLabel;
  final DeliveryAction? action;

  /// The order is still at the store.
  bool get beforePickup => index != null && index! < 2;
}
