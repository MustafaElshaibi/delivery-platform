type Label = (en: string, ar: string) => string;

/** What a connection test found, in words. Staff act on it, so it says what to do next. */
export function connectionResultText(result: string, label: Label): string {
  switch (result) {
    case 'OK':
      return label(
        'The provider accepts the saved key. The webhook is proven by the first payment.',
        'قبل المزود المفتاح المحفوظ. ويتأكد عمل الإشعارات مع أول عملية دفع.',
      );
    case 'CREDENTIALS_MISSING':
      return label(
        'No usable key is saved. Enter the keys and save them, then test again.',
        'لا يوجد مفتاح صالح محفوظ. أدخل المفاتيح واحفظها ثم أعد الاختبار.',
      );
    case 'CREDENTIALS_REFUSED':
      return label(
        'The provider refused the saved key. Copy it again and save both values.',
        'رفض المزود المفتاح المحفوظ. انسخه من جديد واحفظ القيمتين معًا.',
      );
    default:
      return label(
        'The provider did not answer. This says nothing about the key: try again later.',
        'لم يرد المزود. هذا لا يعني أن المفتاح خاطئ: حاول لاحقًا.',
      );
  }
}

export function healthText(status: string, label: Label): string {
  if (status === 'HEALTHY') return label('Working', 'يعمل');
  if (status === 'FAILING') return label('Not working', 'لا يعمل');
  return label('Not tested', 'لم يُختبر');
}
