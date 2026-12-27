import type { MapLocale } from './types';

const en = {
  loading: 'Loading the map…',
  failed: 'The map cannot be shown in this browser. Everything else on the page works.',
  noBase: 'No map is switched on, so only our own shapes are drawn.',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  showAll: 'Show everything',
  dark: 'Dark map',
  light: 'Light map',
  tools: 'Drawing tools',
  draw: 'Draw',
  edit: 'Move corners',
  erase: 'Remove a shape',
  undo: 'Undo',
  clear: 'Clear all',
  hints: {
    draw: 'Click each corner of the zone, then click the first corner again to close it. Draw another shape to add a separate part.',
    edit: 'Click the shape, then drag a corner. Drag the small dot between two corners to add one; right-click a corner to delete it.',
    erase: 'Click the shape to remove.',
  },
};
type Texts = typeof en;
const ar: Texts = {
  loading: 'جارٍ تحميل الخريطة…',
  failed: 'لا يمكن عرض الخريطة في هذا المتصفح. بقية الصفحة تعمل كالمعتاد.',
  noBase: 'لا توجد خريطة مفعّلة، لذلك تظهر أشكالنا فقط.',
  zoomIn: 'تكبير',
  zoomOut: 'تصغير',
  showAll: 'عرض الكل',
  dark: 'خريطة داكنة',
  light: 'خريطة فاتحة',
  tools: 'أدوات الرسم',
  draw: 'رسم',
  edit: 'تحريك الزوايا',
  erase: 'حذف شكل',
  undo: 'تراجع',
  clear: 'مسح الكل',
  hints: {
    draw: 'انقر على كل زاوية من زوايا المنطقة، ثم انقر على الزاوية الأولى مرة أخرى لإغلاقها. ارسم شكلاً آخر لإضافة جزء منفصل.',
    edit: 'انقر على الشكل ثم اسحب إحدى زواياه. اسحب النقطة الصغيرة بين زاويتين لإضافة زاوية، وانقر بالزر الأيمن على زاوية لحذفها.',
    erase: 'انقر على الشكل الذي تريد حذفه.',
  },
};

export const textsFor = (locale: MapLocale): Texts => (locale === 'ar' ? ar : en);
