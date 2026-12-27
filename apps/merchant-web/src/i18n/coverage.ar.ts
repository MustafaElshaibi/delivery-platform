import type { CoverageMessages } from './coverage.en';

export const coverageAr: CoverageMessages = {
  title: 'مناطق التوصيل',
  intro: 'فرعك والمناطق التي يوصّل إليها.',
  mapLabel: 'خريطة الفرع ومناطق التوصيل. القائمة أدناه تذكر المناطق نفسها.',
  served: 'توصّل إليها',
  notServed: 'لا توصّل إليها',
  inactive: 'لم تُفتح بعد',
  limit: (km) => `حتى ${km} كم من الفرع بخط مستقيم (الدائرة المتقطعة).`,
  none: 'لم تُحدَّد مناطق لهذا الفرع بعد، لذلك لا يظهر للعملاء.',
  change: 'تحدّد المنصة المناطق وموقع الفرع. اطلب من الدعم تغييرها.',
  ask: 'راسل الدعم',
};
