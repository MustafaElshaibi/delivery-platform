import 'package:material_ui/material_ui.dart';

import '../../features/evidence/photo_picker.dart';

/// Text of the photos of a failed delivery (T-DELIVERY-014), Arabic first. Reached through
/// `AppStrings.of(context).evidence`.
class EvidenceStrings {
  const EvidenceStrings._(this._v);

  factory EvidenceStrings.forLocale(Locale locale) =>
      EvidenceStrings._(locale.languageCode == 'en' ? _en : _ar);

  final Map<_E, String> _v;
  String _t(_E k) => _v[k]!;

  String get photosTitle => _t(_E.photosTitle);
  String get photosIntro => _t(_E.photosIntro);
  String get takePhoto => _t(_E.takePhoto);
  String get choosePhoto => _t(_E.choosePhoto);
  String get waitingForReport => _t(_E.waitingForReport);
  String get sending => _t(_E.sending);
  String get notSent => _t(_E.notSent);
  String get remove => _t(_E.remove);
  String get photo => _t(_E.photo);
  String get markWrong => _t(_E.markWrong);
  String get closed => _t(_E.closed);
  String get close => _t(_E.close);
  String get closeAndDiscard => _t(_E.closeAndDiscard);
  String incidentTitle(String store) =>
      _t(_E.incidentTitleTpl).replaceAll('{store}', store);
  String markedWrong(String reason) =>
      _t(_E.markedWrongTpl).replaceAll('{reason}', reason);

  String problem(PhotoProblem problem) => _t(switch (problem) {
    PhotoProblem.cancelled => _E.cancelled,
    PhotoProblem.cameraDenied => _E.cameraDenied,
    PhotoProblem.photosDenied => _E.photosDenied,
    PhotoProblem.noCamera => _E.noCamera,
    PhotoProblem.unsupportedType => _E.unsupportedType,
    PhotoProblem.tooLarge => _E.tooLarge,
    PhotoProblem.failed => _E.pickFailed,
  });

  /// Message for an evidence or upload error code, or null when this file has none for it.
  String? forCode(String code) => switch (code) {
    'INCIDENT_ALREADY_RESOLVED' => closed,
    'INCIDENT_NOT_FOUND' => _t(_E.errNoIncident),
    'EVIDENCE_LIMIT_REACHED' => _t(_E.errLimit),
    'EVIDENCE_ALREADY_SUPERSEDED' => _t(_E.errAlreadyWrong),
    'FILE_TYPE_NOT_ALLOWED' => _t(_E.unsupportedType),
    'FILE_TOO_LARGE' => _t(_E.tooLarge),
    'FILE_CONTENT_REJECTED' => _t(_E.errRejected),
    'UPLOAD_EXPIRED' ||
    'UPLOAD_MISSING' ||
    'UPLOAD_NOT_PENDING' ||
    'FILE_NOT_FOUND' => _t(_E.errUpload),
    'STORAGE_NOT_CONFIGURED' => _t(_E.errStorage),
    'UPLOAD_HOURLY_LIMIT' => _t(_E.errHourly),
    _ => null,
  };
}

enum _E {
  photosTitle,
  photosIntro,
  takePhoto,
  choosePhoto,
  waitingForReport,
  sending,
  notSent,
  remove,
  photo,
  markWrong,
  markedWrongTpl,
  incidentTitleTpl,
  closed,
  close,
  closeAndDiscard,
  cancelled,
  cameraDenied,
  photosDenied,
  noCamera,
  unsupportedType,
  tooLarge,
  errHourly,
  pickFailed,
  errNoIncident,
  errLimit,
  errAlreadyWrong,
  errRejected,
  errUpload,
  errStorage,
}

const _ar = <_E, String>{
  _E.photosTitle: 'صور (اختياري)',
  _E.photosIntro: 'يُرسل البلاغ أولًا ثم الصور.',
  _E.takePhoto: 'التقط صورة',
  _E.choosePhoto: 'اختر صورة',
  _E.waitingForReport: 'تُرسل بعد البلاغ',
  _E.sending: 'جارٍ الإرسال…',
  _E.notSent: 'لم تُرسل بعد',
  _E.remove: 'إزالة',
  _E.photo: 'صورة',
  _E.markWrong: 'تعليمها كخاطئة',
  _E.markedWrongTpl: 'معلّمة كخاطئة: {reason}',
  _E.incidentTitleTpl: 'تعذّر التسليم: {store}',
  _E.closed: 'أُغلقت هذه المشكلة. أرسل الصورة إلى الدعم.',
  _E.close: 'إغلاق',
  _E.closeAndDiscard: 'إغلاق وحذف الصور غير المرسلة',
  _E.cancelled: 'لم تُضف أي صورة.',
  _E.cameraDenied:
      'لا يُسمح للتطبيق باستخدام الكاميرا. فعّلها من إعدادات الجهاز.',
  _E.photosDenied:
      'لا يُسمح للتطبيق بالوصول إلى الصور. فعّله من إعدادات الجهاز.',
  _E.noCamera: 'لا توجد كاميرا متاحة على هذا الجهاز. اختر صورة.',
  _E.unsupportedType: 'تُقبل صور JPEG أو PNG فقط.',
  _E.tooLarge: 'الصورة أكبر من 10 ميغابايت.',
  _E.errHourly: 'رفعت ملفات كثيرة خلال وقت قصير. حاول مجددًا بعد ساعة.',
  _E.pickFailed: 'تعذّر الحصول على الصورة. حاول مرة أخرى.',
  _E.errNoIncident: 'لا يوجد بلاغ لهذا التوصيل.',
  _E.errLimit: 'بلغت الحد الأقصى لعدد الملفات. علّم الخاطئة منها أولًا.',
  _E.errAlreadyWrong: 'هذه الصورة معلّمة كخاطئة من قبل.',
  _E.errRejected: 'رُفض الملف. اختر صورة أخرى.',
  _E.errUpload: 'لم يكتمل الرفع. أعد المحاولة.',
  _E.errStorage: 'رفع الملفات غير متاح حاليًا.',
};

const _en = <_E, String>{
  _E.photosTitle: 'Photos (optional)',
  _E.photosIntro: 'The report is sent first, then the photos.',
  _E.takePhoto: 'Take a photo',
  _E.choosePhoto: 'Choose a photo',
  _E.waitingForReport: 'Sent after the report',
  _E.sending: 'Sending…',
  _E.notSent: 'Not sent yet',
  _E.remove: 'Remove',
  _E.photo: 'Photo',
  _E.markWrong: 'Mark as wrong',
  _E.markedWrongTpl: 'Marked as wrong: {reason}',
  _E.incidentTitleTpl: 'Failed delivery: {store}',
  _E.closed: 'This problem is closed. Send the photo to support.',
  _E.close: 'Close',
  _E.closeAndDiscard: 'Close and discard unsent photos',
  _E.cancelled: 'No photo was added.',
  _E.cameraDenied:
      'The app may not use the camera. Allow it in the device settings.',
  _E.photosDenied:
      'The app may not read your photos. Allow it in the device settings.',
  _E.noCamera: 'No camera is available on this device. Choose a photo.',
  _E.unsupportedType: 'Only JPEG or PNG photos are accepted.',
  _E.tooLarge: 'The photo is larger than 10 MB.',
  _E.errHourly:
      'You uploaded many files in a short time. Try again in an hour.',
  _E.pickFailed: 'The photo could not be read. Try again.',
  _E.errNoIncident: 'There is no report for this delivery.',
  _E.errLimit: 'You reached the most files allowed. Mark the wrong ones first.',
  _E.errAlreadyWrong: 'This photo is already marked as wrong.',
  _E.errRejected: 'The file was refused. Choose another photo.',
  _E.errUpload: 'The upload did not finish. Try again.',
  _E.errStorage: 'File upload is not available right now.',
};
