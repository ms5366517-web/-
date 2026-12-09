import {
  DispensingType,
  OrderStatus,
  Product,
  ProductCategory,
} from '../types/pharmacy';

export function formatKwd(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `${safe.toFixed(3)} د.ك`;
}

export function getActiveDiscountInfo(
  product: Product,
  nowMs: number = Date.now(),
): {
  hasActiveDiscount: boolean;
  effectivePrice: number;
  originalPrice: number;
  endsAtFormatted: string;
} {
  const originalPrice = product.priceKwd;
  if (
    typeof product.discountPriceKwd === 'number' &&
    product.discountPriceKwd >= 0 &&
    product.discountPriceKwd < originalPrice &&
    product.discountStartIso &&
    product.discountEndIso
  ) {
    const startMs = Date.parse(product.discountStartIso);
    const endMs = Date.parse(product.discountEndIso);
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && nowMs >= startMs && nowMs <= endMs) {
      return {
        hasActiveDiscount: true,
        effectivePrice: product.discountPriceKwd,
        originalPrice,
        endsAtFormatted: formatArabicDateTime(endMs),
      };
    }
  }
  return {
    hasActiveDiscount: false,
    effectivePrice: originalPrice,
    originalPrice,
    endsAtFormatted: '',
  };
}

export function formatArabicDateTime(msOrIso: number | string): string {
  const date = typeof msOrIso === 'number' ? new Date(msOrIso) : new Date(msOrIso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ar-KW', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function getStockBadge(stockQty: number): {
  label: string;
  tone: 'available' | 'limited' | 'out';
} {
  if (stockQty <= 0) {
    return { label: 'غير متوفر', tone: 'out' };
  }
  if (stockQty <= 5) {
    return { label: 'كمية محدودة', tone: 'limited' };
  }
  return { label: 'متوفر', tone: 'available' };
}

export function getCategoryLabelAr(category: ProductCategory): string {
  switch (category) {
    case 'medicines':
      return 'أدوية';
    case 'skincare':
      return 'العناية بالبشرة';
    case 'vitamins':
      return 'فيتامينات';
    default:
      return 'أصناف أخرى';
  }
}

export function resolveDispensingType(product: Pick<Product, 'dispensingType' | 'requiresPrescription'>): DispensingType {
  if (
    product.dispensingType === 'otc' ||
    product.dispensingType === 'prescription' ||
    product.dispensingType === 'controlled'
  ) {
    return product.dispensingType;
  }
  return product.requiresPrescription ? 'prescription' : 'otc';
}

export function getDispensingLabelAr(type: DispensingType): string {
  switch (type) {
    case 'otc':
      return 'بدون وصفة (OTC)';
    case 'controlled':
      return 'خاضع للرقابة';
    case 'prescription':
    default:
      return 'يتطلب وصفة طبية';
  }
}

export function getOrderStatusLabelAr(status: OrderStatus): string {
  switch (status) {
    case 'pending_rx_review':
      return 'بانتظار مراجعة الوصفة';
    case 'approved':
      return 'تم اعتماد الصرف';
    case 'preparing':
      return 'جاري التجهيز';
    case 'completed':
      return 'مكتمل';
    case 'rejected':
      return 'مرفوض / مراجعة صيدلي';
  }
}

export function normalizeText(str: string): string {
  return (str || '')
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractStrengthLabel(
  nameEn: string,
  nameAr: string,
  dosageForm: string,
): string {
  const combined = `${nameEn || ''} ${nameAr || ''} ${dosageForm || ''}`;
  const match = combined.match(
    /\b\d+(?:\.\d+)?\s*(?:mg|mcg|ug|g|ml|iu|%|gm)\b/i,
  );
  if (match) {
    return match[0].replace(/\s+/g, '').toUpperCase();
  }
  const countMatch = combined.match(/\b(\d+\s*(?:tabs?|caps?|ml|sachets?))\b/i);
  if (countMatch) {
    return countMatch[0];
  }
  return '';
}

export async function withTimeout<T>(
  promise: Promise<T>,
  ms = 5000,
  timeoutMessage = 'انتهت مهلة الاتصال بالخادم، يرجى المحاولة مرة أخرى.',
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function sanitizeDocId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
  return cleaned || `item_${Date.now()}`;
}

export async function compressImageFile(
  file: File | Blob,
  maxDim = 360,
  quality = 0.78,
): Promise<{ dataUrl: string; mimeType: string }> {
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('تنسيق الصورة غير صالح'));
    el.src = rawUrl;
  });

  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const targetW = Math.max(1, Math.round(img.width * scale));
  const targetH = Math.max(1, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { dataUrl: rawUrl, mimeType: file.type || 'image/jpeg' };
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  return { dataUrl, mimeType: 'image/jpeg' };
}

/**
 * High-precision prescription compression:
 * Preserves sharp micro-text, concentrations, and MOH prescription handwriting
 * while keeping payload fast (~250KB-450KB) instead of raw 8MB camera files.
 */
export async function compressPrescriptionImage(
  file: File | Blob,
): Promise<{ dataUrl: string; mimeType: string }> {
  return compressImageFile(file, 1600, 0.9);
}

export async function readFileAsBase64(file: File | Blob): Promise<{ dataUrl: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result);
      const mimeType = file.type || 'image/jpeg';
      resolve({ dataUrl, mimeType });
    };
    reader.onerror = () => reject(new Error('تعذر قراءة الصورة'));
    reader.readAsDataURL(file);
  });
}

const SKINCARE_KEYWORDS = [
  'cerave', 'la roche', 'laroche', 'cetaphil', 'bioderma', 'eucerin', 'vichy',
  'aveeno', 'bepanthen', 'panoxyl', 'uriage', 'avene', 'isdin', 'neutrogena',
  'garnier', 'nivea', 'sebamed', 'qv', 'mustela', 'niacinamide', 'salicylic',
  'hyaluronic', 'retinol', 'ceramide', 'sunscreen', 'spf', 'cleanser',
  'moisturizer', 'moisturizing', 'serum', 'toner', 'lotion', 'facial',
  'acne', 'anti-aging', 'sunblock', 'micellar', 'shampoo', 'derma',
  'سيروم', 'غسول', 'مرطب', 'واقي شمس', 'بشره', 'البشره', 'للبشره',
  'جلديه', 'تفتيح', 'مقشر', 'لوشن', 'تونر', 'كريم وجه', 'مزيل عرق',
  'عنايه بالبشره', 'العنايه بالبشره', 'حب الشباب',
];

const VITAMIN_KEYWORDS = [
  'vitamin', 'vit ', 'vit-', 'multivitamin', 'omega', 'fish oil', 'zinc',
  'magnesium', 'calcium', 'iron', 'collagen', 'biotin', 'folic', 'b12',
  'b-complex', 'b complex', 'd3', 'cholecalciferol', 'ascorbic', 'melatonin',
  'probiotic', 'coq10', 'glucosamine', 'centrum', 'seven seas', 'perfectil',
  'osteo', 'feroglobin', 'pregnacare', 'wellman', 'wellwoman', 'electrolyte',
  'supplement', 'gummies', 'softgel',
  'فيتامين', 'اوميغا', 'أوميغا', 'زنك', 'مغنيسيوم', 'ماغنيسيوم', 'كالسيوم',
  'حديد', 'كولاجين', 'بيوتين', 'حمض الفوليك', 'مكمل', 'مكملات', 'مقوي',
  'زيت السمك', 'ملتي فيتامين', 'بروبيوتيك', 'ميلاتونين',
];

const MEDICINE_KEYWORDS = [
  'paracetamol', 'acetaminophen', 'ibuprofen', 'amoxicillin', 'clavulanic',
  'azithromycin', 'omeprazole', 'esomeprazole', 'pantoprazole', 'diclofenac',
  'atorvastatin', 'metformin', 'insulin', 'salbutamol', 'albuterol',
  'loratadine', 'cetirizine', 'fexofenadine', 'cephalexin', 'cefixime',
  'ciprofloxacin', 'metronidazole', 'amlodipine', 'losartan', 'aspirin',
  'prednisolone', 'hydrocortisone', 'panadol', 'augmentin', 'voltaren',
  'ventolin', 'glucophage', 'nexium', 'concor', 'lipitor', 'zithromax',
  'brufen', 'cataflam', 'flagyl', 'zyrtec', 'claritin', 'lantus', 'novorapid',
  'antibiotic', 'inhaler', 'tablet', 'capsule', 'syrup', 'suspension',
  'suppository', 'injection', 'ampoule', 'drops', 'antihistamine',
  'دواء', 'ادويه', 'أدوية', 'مضاد حيوي', 'مسكن', 'خافض حراره', 'اقراص',
  'أقراص', 'كبسولات', 'شراب', 'بخاخ', 'تحاميل', 'امبول', 'حقن', 'انسولين',
  'إنسولين', 'قطره', 'مرهم طبي', 'معده', 'ضغط', 'سكري', 'كحه', 'سعال',
];

const CONTROLLED_KEYWORDS = [
  'tramadol', 'pregabalin', 'lyrica', 'gabapentin', 'neurontin', 'alprazolam',
  'xanax', 'diazepam', 'valium', 'clonazepam', 'rivotril', 'lorazepam',
  'ativan', 'zolpidem', 'stilnox', 'codeine', 'morphine', 'oxycodone',
  'fentanyl', 'pethidine', 'methylphenidate', 'ritalin', 'concerta',
  'pseudoephedrine', 'phenobarbital', 'bromazepam', 'lexotanil',
  'ترامادول', 'ليريكا', 'بريغابالين', 'بريجابالين', 'زاناكس', 'ديازيبام',
  'كلونازيبام', 'ريفوتريل', 'كودايين', 'مورفين', 'فنتانيل', 'مراقب',
  'خاضع للرقابه', 'نفسيه', 'مخدرات',
];

const PRESCRIPTION_KEYWORDS = [
  'amoxicillin', 'clavulanic', 'augmentin', 'megamox', 'azithromycin',
  'zithromax', 'ciprofloxacin', 'levofloxacin', 'cefixime', 'cephalexin',
  'cefuroxime', 'zinnat', 'metronidazole', 'flagyl', 'clarithromycin',
  'doxycycline', 'metformin', 'glucophage', 'dialon', 'sitagliptin',
  'januvia', 'empagliflozin', 'jardiance', 'insulin', 'lantus', 'novorapid',
  'humalog', 'levemir', 'tresiba', 'ozempic', 'semaglutide', 'saxenda',
  'liraglutide', 'mounjaro', 'tirzepatide', 'atorvastatin', 'lipitor',
  'rosuvastatin', 'crestor', 'amlodipine', 'norvasc', 'bisoprolol', 'concor',
  'losartan', 'valsartan', 'lisinopril', 'perindopril', 'warfarin',
  'rivaroxaban', 'xarelto', 'apixaban', 'eliquis', 'clopidogrel', 'plavix',
  'salbutamol', 'ventolin', 'budesonide', 'symbicort', 'fluticasone',
  'prednisolone', 'methylprednisolone', 'levothyroxine', 'eltroxin',
  'esomeprazole', 'nexium', 'omeprazole', 'pantoprazole', 'diclofenac',
  'voltaren', 'cataflam', 'celecoxib', 'celebrex', 'meloxicam', 'latanoprost',
  'xalatan', 'isotretinoin', 'roaccutane', 'sildenafil', 'tadalafil',
  'antibiotic', 'antihypertensive', 'prescription',
  'مضاد حيوي', 'اوغمنتين', 'اوجمنتين', 'ميغاموكس', 'زيثروماكس', 'سيبروفلوكساسين',
  'انسولين', 'إنسولين', 'لانتوس', 'جلوكوفاج', 'منظم سكر', 'ضغط', 'كونكور',
  'ليبيتور', 'فنتولين', 'فولتارين', 'وصفه طبيه', 'بوصفه', 'روشتة', 'حقن', 'امبول',
];

const FRIDGE_KEYWORDS = [
  'insulin', 'lantus', 'novorapid', 'humalog', 'levemir', 'tresiba',
  'apidra', 'mixtard', 'actrapid', 'ozempic', 'wegovy', 'saxenda', 'victoza',
  'trulicity', 'mounjaro', 'semaglutide', 'liraglutide', 'tirzepatide',
  'erythropoietin', 'eprex', 'neupogen', 'filgrastim', 'adalimumab',
  'humira', 'etanercept', 'enbrel', 'rituximab', 'vaccine', 'tetanus',
  'hepatitis', 'latanoprost', 'xalatan', 'travoprost', 'bimatoprost',
  'timolol', 'chloramphenicol eye', 'oxytocin', 'ergometrine', 'somatropin',
  'genotropin', 'norditropin', 'interferon', 'glargine', 'aspart', 'detemir',
  'probiotic drops', 'biogaia', 'fridge', 'refrigerat', '2-8', '2c-8c',
  'انسولين', 'إنسولين', 'لانتوس', 'نوفورابيد', 'هيومالوج', 'اوزمبك',
  'ساكسندا', 'مونجارو', 'تطعيم', 'لقاح', 'مصل', 'ثلاجه', 'تبريد',
  'يحفظ في الثلاجه', '2 8',
];

export function detectProductCategory(input: {
  nameAr?: string;
  nameEn?: string;
  activeIngredient?: string;
  dosageForm?: string;
  rawCategory?: string;
}): ProductCategory {
  const raw = normalizeText(input.rawCategory || '');
  if (raw) {
    if (raw.includes('skin') || raw.includes('بشره') || raw.includes('عنايه') || raw.includes('تجميل')) {
      return 'skincare';
    }
    if (raw.includes('vit') || raw.includes('فيتامين') || raw.includes('مكمل') || raw.includes('supp')) {
      return 'vitamins';
    }
    if (raw.includes('med') || raw.includes('drug') || raw.includes('دوا') || raw.includes('ادوي')) {
      return 'medicines';
    }
    if (raw.includes('other') || raw.includes('اخر') || raw.includes('مستلزم')) {
      return 'other';
    }
  }

  const combined = normalizeText(
    `${input.nameEn || ''} ${input.nameAr || ''} ${input.activeIngredient || ''} ${input.dosageForm || ''}`,
  );
  if (!combined) return 'medicines';

  if (SKINCARE_KEYWORDS.some((kw) => combined.includes(normalizeText(kw)))) {
    return 'skincare';
  }
  if (VITAMIN_KEYWORDS.some((kw) => combined.includes(normalizeText(kw)))) {
    return 'vitamins';
  }
  if (MEDICINE_KEYWORDS.some((kw) => combined.includes(normalizeText(kw)))) {
    return 'medicines';
  }

  return 'medicines';
}

export function classifyMedicineRuleBased(input: {
  nameAr?: string;
  nameEn?: string;
  activeIngredient?: string;
  dosageForm?: string;
  rawCategory?: string;
  rawDispensing?: string;
  rawFridge?: string;
}): {
  category: ProductCategory;
  dispensingType: DispensingType;
  requiresPrescription: boolean;
  requiresFridge: boolean;
} {
  const category = detectProductCategory(input);
  const combined = normalizeText(
    `${input.nameEn || ''} ${input.nameAr || ''} ${input.activeIngredient || ''} ${input.dosageForm || ''}`,
  );
  const rawDisp = normalizeText(input.rawDispensing || '');
  const rawFridge = normalizeText(input.rawFridge || '');

  let requiresFridge = false;
  if (
    rawFridge === 'true' ||
    rawFridge === '1' ||
    rawFridge === 'yes' ||
    rawFridge === 'نعم' ||
    rawFridge === 'ثلاجه' ||
    FRIDGE_KEYWORDS.some((kw) => combined.includes(normalizeText(kw)))
  ) {
    requiresFridge = true;
  }

  let dispensingType: DispensingType = 'otc';
  if (
    rawDisp.includes('control') ||
    rawDisp.includes('رقاب') ||
    rawDisp.includes('مقيد') ||
    CONTROLLED_KEYWORDS.some((kw) => combined.includes(normalizeText(kw)))
  ) {
    dispensingType = 'controlled';
  } else if (
    rawDisp === 'true' ||
    rawDisp === '1' ||
    rawDisp === 'yes' ||
    rawDisp === 'نعم' ||
    rawDisp.includes('rx') ||
    rawDisp.includes('presc') ||
    rawDisp.includes('وصفه') ||
    requiresFridge ||
    PRESCRIPTION_KEYWORDS.some((kw) => combined.includes(normalizeText(kw)))
  ) {
    dispensingType = 'prescription';
  } else if (rawDisp.includes('otc') || rawDisp.includes('بدون')) {
    dispensingType = 'otc';
  }

  return {
    category,
    dispensingType,
    requiresPrescription: dispensingType !== 'otc',
    requiresFridge,
  };
}

export function isFirestoreQuotaError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error || '');
  const lower = raw.toLowerCase();
  return (
    lower.includes('resource_exhausted') ||
    lower.includes('resource-exhausted') ||
    lower.includes('quota exceeded') ||
    lower.includes('quota limit exceeded') ||
    lower.includes('free daily')
  );
}

export function extractUserFriendlyError(
  error: unknown,
  fallback = 'تعذر تنفيذ العملية في قاعدة البيانات، يرجى المحاولة مرة أخرى.',
): string {
  const raw = error instanceof Error ? error.message : String(error || '');
  if (!raw) return fallback;

  let extracted = raw;
  if (raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as { error?: string };
      if (parsed.error && typeof parsed.error === 'string') {
        extracted = parsed.error;
      }
    } catch {
      // ignore parse failure
    }
  }

  const lower = extracted.toLowerCase();
  if (
    lower.includes('permission-denied') ||
    lower.includes('permission_denied') ||
    lower.includes('insufficient permissions')
  ) {
    return 'ليست لديك صلاحية لتنفيذ هذا الإجراء. يرجى مراجعة المدير العام.';
  }
  if (
    lower.includes('resource_exhausted') ||
    lower.includes('resource-exhausted') ||
    lower.includes('quota exceeded') ||
    lower.includes('quota limit exceeded') ||
    lower.includes('free daily')
  ) {
    return 'تم بلوغ الحد اليومي المجاني لعمليات الكتابة والحذف في قاعدة البيانات (40,000 عملية يومياً). يتجدد الرصيد تلقائياً عند منتصف الليل بتوقيت المحيط الهادئ (11:00 صباحاً بتوقيت الكويت)، أو يمكنك الترقية فوراً من لوحة Firebase.';
  }
  if (lower.includes('deadline-exceeded') || lower.includes('unavailable')) {
    return 'الشبكة بطيئة مؤقتاً — يرجى المحاولة مرة أخرى.';
  }
  return extracted.length > 240 ? fallback : extracted;
}
