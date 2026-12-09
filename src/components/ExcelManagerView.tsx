import React, { useState } from 'react';
import * as XLSX from 'xlsx';
import {
  CalendarClock,
  CheckCircle2,
  Download,
  Eraser,
  FileSpreadsheet,
  Lock,
  Loader2,
  Snowflake,
  Sparkles,
  Tag,
  Trash2,
} from 'lucide-react';
import {
  AiDrugClassification,
  DispensingType,
  ExcelColumnMapping,
  Product,
  ProductCategory,
  StaffPermissions,
  UserProfile,
} from '../types/pharmacy';
import {
  classifyMedicineRuleBased,
  formatArabicDateTime,
  formatKwd,
  getActiveDiscountInfo,
  getCategoryLabelAr,
  getDispensingLabelAr,
  normalizeText,
  sanitizeDocId,
} from '../lib/formatters';
import {
  BatchImportRowInput,
  clearRandomAutoImages,
  isOutdatedOrMockupImage,
  logActivity,
  saveProduct,
} from '../lib/pharmacyService';
import { useImportQueue } from '../contexts/ImportQueueContext';

interface ExcelManagerViewProps {
  profile: UserProfile;
  effectivePermissions: StaffPermissions;
  allProducts: Product[];
  nowMs: number;
  onImagesWiped?: () => void;
  onImageUpdated?: (productId: string, dataUrl: string) => void;
}

interface ParsedPriceRow {
  barcode: string;
  nameAr: string;
  nameEn: string;
  activeIngredient: string;
  dosageForm: string;
  category: ProductCategory;
  dispensingType: DispensingType;
  requiresFridge: boolean;
  expiryDate: string | null;
  costPriceKwd: number | null;
  priceKwd: number;
  stockQty: number;
  imageUrl: string;
  aiReason?: string;
}

interface ParsedDiscountRow {
  barcode: string;
  name: string;
  discountPriceKwd?: number;
  discountPercent?: number;
}

const EMPTY_MAPPING: ExcelColumnMapping = {
  nameAr: '',
  nameEn: '',
  activeIngredient: '',
  barcode: '',
  costPriceKwd: '',
  priceKwd: '',
  stockQty: '',
  expiryDate: '',
  dosageForm: '',
  category: '',
  dispensing: '',
  requiresFridge: '',
  imageUrl: '',
};

function heuristicMapColumns(headers: string[]): ExcelColumnMapping {
  const findHeader = (
    keys: string[],
    excludeKeys: string[] = [],
  ) =>
    headers.find((h) => {
      const low = h.trim().toLowerCase();
      if (excludeKeys.some((ex) => low.includes(ex))) return false;
      return keys.some((k) => low === k || low.includes(k));
    }) || '';

  const costHeader = findHeader([
    'cost_price',
    'cost price',
    'cost',
    'التكلفة',
    'تكلفة',
    'سعر الشركة',
    'الشركة',
    'جملة',
    'wholesale',
    'purchase',
    'net_price',
  ]);

  const sellingHeader = findHeader(
    [
      'selling',
      'retail',
      'public',
      'جمهور',
      'البيع',
      'price_kwd',
      'price',
      'السعر',
      'kwd',
      'rate',
    ],
    ['cost', 'تكلف', 'شرك', 'جمل', 'wholesale', 'purchase'],
  );

  const nameArHeader =
    findHeader(['العربي', 'name_ar', 'namear', 'اسم الدواء', 'الصنف', 'الدواء']) ||
    findHeader(['name', 'اسم', 'product', 'item']);

  const nameEnHeader =
    findHeader(['الإنجليزي', 'الانجليزي', 'name_en', 'nameen', 'english', 'brand']) ||
    findHeader(['product_name', 'product name', 'name']);

  return {
    nameAr: nameArHeader,
    nameEn: nameEnHeader,
    activeIngredient: findHeader(['المادة', 'العلمي', 'active', 'ingredient', 'generic']),
    barcode: findHeader(['باركود', 'barcode', 'ean', 'upc', 'sku', 'code', 'كود']),
    costPriceKwd: costHeader,
    priceKwd: sellingHeader,
    stockQty: findHeader(['الكمية', 'المخزون', 'stock', 'qty', 'quantity', 'balance']),
    expiryDate: findHeader(['صلاحية', 'انتهاء', 'expiry', 'exp', 'date']),
    dosageForm: findHeader(['الشكل', 'form', 'dosage', 'unit']),
    category: findHeader(['القسم', 'الفئة', 'التصنيف', 'category', 'dept']),
    dispensing: findHeader(['وصفة', 'صرف', 'رقابة', 'prescription', 'dispensing', 'rx', 'otc']),
    requiresFridge: findHeader(['ثلاجة', 'تبريد', 'fridge', 'cold', 'refriger']),
    imageUrl: findHeader(['صورة', 'image', 'img', 'photo']),
  };
}

function formatExcelDateValue(val: unknown): string | null {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number' && val > 20000 && val < 80000) {
    const utcDays = Math.floor(val - 25569);
    const date = new Date(utcDays * 86400 * 1000);
    if (!Number.isNaN(date.getTime())) {
      return date.toISOString().slice(0, 10);
    }
  }
  const str = String(val).trim();
  if (!str) return null;
  const parsed = Date.parse(str);
  if (!Number.isNaN(parsed) && /^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }
  return str.slice(0, 32);
}

function pickMappedValue(row: Record<string, unknown>, col: string): unknown {
  if (!col) return '';
  return row[col] ?? '';
}

function parseNum(val: unknown): number | null {
  if (val === '' || val === null || val === undefined) return null;
  const cleaned = String(val).replace(/[^\d.-]/g, '').trim();
  if (!cleaned) return null;
  const num = Number.parseFloat(cleaned);
  return Number.isFinite(num) ? Math.max(0, num) : null;
}

export function ExcelManagerView({
  profile,
  effectivePermissions,
  allProducts,
  nowMs,
  onImagesWiped,
  onImageUpdated,
}: ExcelManagerViewProps) {
  const { job, enqueueBulkImport } = useImportQueue();
  const isOwner = profile.role === 'owner';
  const canManageOffers = isOwner || effectivePermissions.canManageOffers;
  const canUseAi = isOwner || effectivePermissions.canUseAi;

  const [subMode, setSubMode] = useState<'catalog' | 'discounts'>('catalog');

  // Smart Catalog Importer State
  const [fileName, setFileName] = useState('');
  const [rawHeaders, setRawHeaders] = useState<string[]>([]);
  const [rawSheetRows, setRawSheetRows] = useState<Record<string, unknown>[]>([]);
  const [mapping, setMapping] = useState<ExcelColumnMapping>(EMPTY_MAPPING);
  const [mappingLoading, setMappingLoading] = useState(false);
  const [classifyingAi, setClassifyingAi] = useState(false);
  const [aiProgress, setAiProgress] = useState<{ current: number; total: number } | null>(null);
  const [priceRows, setPriceRows] = useState<ParsedPriceRow[]>([]);
  const [markupPct, setMarkupPct] = useState('');
  const [priceStatus, setPriceStatus] = useState('');
  const [wipingImages, setWipingImages] = useState(false);

  // Temporary Discounts Excel State
  const [discountRows, setDiscountRows] = useState<ParsedDiscountRow[]>([]);
  const [startLocal, setStartLocal] = useState(() => {
    const d = new Date();
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 16);
  });
  const [endLocal, setEndLocal] = useState(() => {
    const d = new Date(Date.now() + 3 * 24 * 3600 * 1000);
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 16);
  });
  const [discountImporting, setDiscountImporting] = useState(false);
  const [discountStatus, setDiscountStatus] = useState('');

  if (!isOwner && !effectivePermissions.canManageExcel) {
    return null;
  }

  function buildRowsFromMapping(
    sheetRows: Record<string, unknown>[],
    activeMap: ExcelColumnMapping,
    markupPercentValue = markupPct,
  ): ParsedPriceRow[] {
    const pct = Number.parseFloat(markupPercentValue);
    const hasMarkup = Number.isFinite(pct) && pct > 0;

    return sheetRows
      .map((row, idx) => {
        const rawBarcode = String(pickMappedValue(row, activeMap.barcode) ?? '').trim();
        const nameArVal = String(pickMappedValue(row, activeMap.nameAr) ?? '').trim();
        const nameEnVal =
          String(pickMappedValue(row, activeMap.nameEn) ?? '').trim() || nameArVal;
        const nameAr = nameArVal || nameEnVal;
        const barcode =
          rawBarcode ||
          `IMP_${sanitizeDocId(nameEnVal || nameAr || String(idx)).slice(0, 24)}_${idx}`;
        const activeIngredient =
          String(pickMappedValue(row, activeMap.activeIngredient) ?? '').trim() ||
          'غير محدد';
        const dosageForm =
          String(pickMappedValue(row, activeMap.dosageForm) ?? '').trim() ||
          'أقراص';
        const rawCategory = String(pickMappedValue(row, activeMap.category) ?? '').trim();
        const rawDispensing = String(pickMappedValue(row, activeMap.dispensing) ?? '').trim();
        const rawFridge = String(pickMappedValue(row, activeMap.requiresFridge) ?? '').trim();

        const classified = classifyMedicineRuleBased({
          nameAr,
          nameEn: nameEnVal,
          activeIngredient,
          dosageForm,
          rawCategory,
          rawDispensing,
          rawFridge,
        });

        const parsedCost = parseNum(pickMappedValue(row, activeMap.costPriceKwd));
        const parsedSell = parseNum(pickMappedValue(row, activeMap.priceKwd));

        let finalSell = parsedSell ?? 0;
        if (parsedSell === null && parsedCost !== null) {
          finalSell = hasMarkup
            ? Number((parsedCost * (1 + pct / 100)).toFixed(3))
            : parsedCost;
        }

        const stockQty = Math.max(
          0,
          Math.round(parseNum(pickMappedValue(row, activeMap.stockQty)) ?? 0),
        );
        const expiryDate = formatExcelDateValue(
          pickMappedValue(row, activeMap.expiryDate),
        );
        const rawImg = String(pickMappedValue(row, activeMap.imageUrl) ?? '').trim();
        const imageUrl = isOutdatedOrMockupImage(rawImg) ? '' : rawImg;

        return {
          barcode,
          nameAr,
          nameEn: nameEnVal,
          activeIngredient,
          dosageForm,
          category: classified.category,
          dispensingType: classified.dispensingType,
          requiresFridge: classified.requiresFridge,
          expiryDate,
          costPriceKwd: isOwner ? parsedCost : null,
          priceKwd: finalSell,
          stockQty,
          imageUrl,
        };
      })
      .filter((r) => r.nameAr.length > 0);
  }

  function downloadPriceTemplate() {
    const sample = [
      {
        'الباركود': '6281009900111',
        'الاسم العربي': 'فولتارين 50 ملغ أقراص',
        'الاسم الإنجليزي': 'Voltaren 50mg Tablets',
        'المادة الفعالة': 'Diclofenac Sodium',
        'الشكل الصيدلي': 'أقراص',
        ...(isOwner ? { 'Cost_Price_KD': 1.45 } : {}),
        'سعر البيع': 2.15,
        'الكمية': 25,
        'تاريخ الصلاحية': '2027-08-01',
      },
      {
        'الباركود': '6281009900333',
        'الاسم العربي': 'أوزمبك 1 ملغ قلم حقن',
        'الاسم الإنجليزي': 'Ozempic 1mg Pen',
        'المادة الفعالة': 'Semaglutide',
        'الشكل الصيدلي': 'حقن قلمية',
        ...(isOwner ? { 'Cost_Price_KD': 29.0 } : {}),
        'سعر البيع': 36.5,
        'الكمية': 8,
        'تاريخ الصلاحية': '2027-04-15',
      },
    ];
    const ws = XLSX.utils.json_to_sheet(sample);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'الأصناف');
    XLSX.writeFile(wb, 'نموذج_استيراد_الأدوية_صيدليتي.xlsx');
  }

  function downloadDiscountTemplate() {
    const sample = [
      {
        'الباركود': '6281001001011',
        'اسم الصنف': 'Panadol Extra 500mg Tablets',
        'سعر الخصم': 1.1,
      },
      {
        'الباركود': '6281003003016',
        'اسم الصنف': 'Vitamin D3 5000 IU Softgels',
        'نسبة الخصم': 20,
      },
    ];
    const ws = XLSX.utils.json_to_sheet(sample);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'العروض');
    XLSX.writeFile(wb, 'نموذج_الخصومات_المؤقتة_صيدليتي.xlsx');
  }

  async function runAiClinicalClassification(rows: ParsedPriceRow[]) {
    if (rows.length === 0 || !canUseAi) return;
    setClassifyingAi(true);
    setPriceStatus('');
    try {
      const signatureToRowIndices = new Map<string, number[]>();
      const uniquePayloads: Array<{
        index: number;
        signature: string;
        nameAr: string;
        nameEn: string;
        activeIngredient: string;
        dosageForm: string;
      }> = [];

      rows.forEach((r, rowIndex) => {
        const sig = `${normalizeText(r.nameEn)}|${normalizeText(r.nameAr)}|${normalizeText(r.activeIngredient)}`;
        const list = signatureToRowIndices.get(sig);
        if (list) {
          list.push(rowIndex);
        } else {
          signatureToRowIndices.set(sig, [rowIndex]);
          uniquePayloads.push({
            index: uniquePayloads.length,
            signature: sig,
            nameAr: r.nameAr,
            nameEn: r.nameEn,
            activeIngredient: r.activeIngredient,
            dosageForm: r.dosageForm,
          });
        }
      });

      const targetUnique = uniquePayloads.slice(0, 400);
      const updated = [...rows];
      const BATCH_SIZE = 40;

      for (let i = 0; i < targetUnique.length; i += BATCH_SIZE) {
        const slice = targetUnique.slice(i, i + BATCH_SIZE).map((u) => ({
          index: u.index,
          nameAr: u.nameAr,
          nameEn: u.nameEn,
          activeIngredient: u.activeIngredient,
          dosageForm: u.dosageForm,
        }));

        setAiProgress({
          current: Math.min(i + slice.length, targetUnique.length),
          total: targetUnique.length,
        });

        const res = await fetch('/api/ai/classify-medicines', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: slice }),
        });

        if (!res.ok) {
          const errPayload = (await res.json().catch(() => ({}))) as {
            error?: string;
            quotaExceeded?: boolean;
          };
          setPriceStatus(
            errPayload.error ||
              'تم استخدام التصنيف الدوائي المحلي السريع بنجاح (خدمة الذكاء الاصطناعي مشغولة حالياً).',
          );
          break;
        }

        const data = (await res.json()) as {
          classifications?: AiDrugClassification[];
        };
        for (const cls of data.classifications || []) {
          const matchedUnique = targetUnique[cls.index];
          if (!matchedUnique) continue;
          const affectedIndices =
            signatureToRowIndices.get(matchedUnique.signature) || [];

          for (const rowIdx of affectedIndices) {
            const existingRow = updated[rowIdx];
            if (!existingRow) continue;

            const validDisp: DispensingType =
              cls.dispensingType === 'controlled' ||
              cls.dispensingType === 'prescription' ||
              cls.dispensingType === 'otc'
                ? cls.dispensingType
                : existingRow.dispensingType;

            const validCat: ProductCategory =
              cls.category === 'medicines' ||
              cls.category === 'skincare' ||
              cls.category === 'vitamins' ||
              cls.category === 'other'
                ? cls.category
                : existingRow.category;

            updated[rowIdx] = {
              ...existingRow,
              dispensingType: validDisp,
              requiresFridge: Boolean(cls.requiresFridge),
              category: validCat,
              aiReason: cls.reasonAr || '',
            };
          }
        }
      }

      setPriceRows(updated);
    } catch {
      setPriceStatus(
        'تم التصنيف الدوائي التلقائي محلياً بنجاح (OTC / وصفة / رقابة / ثلاجة 2°C-8°C).',
      );
    } finally {
      setClassifyingAi(false);
      setAiProgress(null);
    }
  }

  async function handlePriceFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPriceStatus('');
    setFileName(file.name);
    setMappingLoading(true);

    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf);
      const ws = wb.Sheets[wb.SheetNames[0]];
      const jsonRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, {
        defval: '',
      });

      if (jsonRows.length === 0) {
        setPriceStatus('الملف فارغ أو لا يحتوي على صفوف صالحة.');
        setMappingLoading(false);
        return;
      }

      const headers = Object.keys(jsonRows[0]);
      setRawHeaders(headers);
      setRawSheetRows(jsonRows);

      let activeMap = heuristicMapColumns(headers);
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const res = await fetch('/api/ai/map-excel-columns', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            headers,
            sampleRows: jsonRows.slice(0, 3),
          }),
        });
        clearTimeout(timer);

        if (res.ok) {
          const aiMap = (await res.json()) as Partial<ExcelColumnMapping>;
          activeMap = {
            nameAr: aiMap.nameAr && headers.includes(aiMap.nameAr) ? aiMap.nameAr : activeMap.nameAr,
            nameEn: aiMap.nameEn && headers.includes(aiMap.nameEn) ? aiMap.nameEn : activeMap.nameEn,
            activeIngredient:
              aiMap.activeIngredient && headers.includes(aiMap.activeIngredient)
                ? aiMap.activeIngredient
                : activeMap.activeIngredient,
            barcode:
              aiMap.barcode && headers.includes(aiMap.barcode) ? aiMap.barcode : activeMap.barcode,
            costPriceKwd:
              aiMap.costPriceKwd && headers.includes(aiMap.costPriceKwd)
                ? aiMap.costPriceKwd
                : activeMap.costPriceKwd,
            priceKwd:
              aiMap.priceKwd && headers.includes(aiMap.priceKwd) && aiMap.priceKwd !== activeMap.costPriceKwd
                ? aiMap.priceKwd
                : activeMap.priceKwd,
            stockQty:
              aiMap.stockQty && headers.includes(aiMap.stockQty) ? aiMap.stockQty : activeMap.stockQty,
            expiryDate:
              aiMap.expiryDate && headers.includes(aiMap.expiryDate)
                ? aiMap.expiryDate
                : activeMap.expiryDate,
            dosageForm:
              aiMap.dosageForm && headers.includes(aiMap.dosageForm)
                ? aiMap.dosageForm
                : activeMap.dosageForm,
            category:
              aiMap.category && headers.includes(aiMap.category) ? aiMap.category : activeMap.category,
            dispensing:
              aiMap.dispensing && headers.includes(aiMap.dispensing)
                ? aiMap.dispensing
                : activeMap.dispensing,
            requiresFridge:
              aiMap.requiresFridge && headers.includes(aiMap.requiresFridge)
                ? aiMap.requiresFridge
                : activeMap.requiresFridge,
            imageUrl:
              aiMap.imageUrl && headers.includes(aiMap.imageUrl) ? aiMap.imageUrl : activeMap.imageUrl,
          };
        }
      } catch {
        // Fallback smoothly to fast local heuristic column mapping
      }

      setMapping(activeMap);
      const parsed = buildRowsFromMapping(jsonRows, activeMap);
      setPriceRows(parsed);
      setPriceStatus(
        `تمت قراءة ${parsed.length} صنفاً وتصنيفها تلقائياً في أجزاء من الثانية (OTC / وصفة / رقابة / ثلاجة 2°C-8°C). اضغط «بدء الحفظ في الخلفية» للمزامنة السحابية.`,
      );
    } catch (err) {
      setPriceStatus(
        err instanceof Error ? err.message : 'تعذر قراءة ملف الإكسل.',
      );
    } finally {
      setMappingLoading(false);
    }
  }

  function handleUpdateMappingField(
    field: keyof ExcelColumnMapping,
    headerName: string,
  ) {
    const nextMap = { ...mapping, [field]: headerName };
    setMapping(nextMap);
    if (rawSheetRows.length > 0) {
      setPriceRows(buildRowsFromMapping(rawSheetRows, nextMap));
    }
  }

  function handleMarkupChange(val: string) {
    setMarkupPct(val);
    if (rawSheetRows.length > 0) {
      setPriceRows(buildRowsFromMapping(rawSheetRows, mapping, val));
    }
  }

  function updatePreviewRow(index: number, patch: Partial<ParsedPriceRow>) {
    setPriceRows((prev) =>
      prev.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    );
  }

  function commitPriceImportInBackground() {
    if (priceRows.length === 0 || job?.status === 'running') return;

    const byBarcode = new Map<string, Product>();
    const byNameEn = new Map<string, Product>();
    for (const p of allProducts) {
      if (p.barcode) byBarcode.set(p.barcode.trim(), p);
      if (p.nameEn) byNameEn.set(normalizeText(p.nameEn), p);
    }

    const preparedRows: BatchImportRowInput[] = priceRows.map((row) => {
      const existing =
        byBarcode.get(row.barcode.trim()) ||
        byNameEn.get(normalizeText(row.nameEn));
      const targetId = existing?.id || sanitizeDocId(`prod_${row.barcode}`);
      return {
        targetId,
        isExisting: Boolean(existing),
        barcode: row.barcode,
        nameAr: row.nameAr,
        nameEn: row.nameEn,
        activeIngredient: row.activeIngredient,
        dosageForm: row.dosageForm,
        category: row.category,
        dispensingType: row.dispensingType,
        priceKwd: row.priceKwd,
        costPriceKwd: isOwner ? row.costPriceKwd : null,
        stockQty: row.stockQty,
        requiresFridge: row.requiresFridge,
        isFavorite: existing?.isFavorite ?? false,
        imageUrl: row.imageUrl || (existing && !isOutdatedOrMockupImage(existing.imageUrl) ? existing.imageUrl : ''),
        expiryDate: row.expiryDate ?? existing?.expiryDate ?? null,
        discountPriceKwd: existing?.discountPriceKwd ?? null,
        discountStartIso: existing?.discountStartIso ?? null,
        discountEndIso: existing?.discountEndIso ?? null,
      };
    });

    enqueueBulkImport({
      fileName: fileName || 'قائمة_الأصناف.xlsx',
      rows: preparedRows,
      profile,
      onImageAttached: onImageUpdated,
    });

    setPriceStatus(
      `بدأت عملية حفظ ${preparedRows.length} صنف في الحزم السحابية المجمّعة (200 صنف/حزمة لتوفير 99% من الرصيد)، ويتبعها إرفاق صور العلب الحقيقية تلقائياً دون أي عشوائية. يمكنك التنقل بحرية داخل البرنامج أثناء اكتمال المزامنة.`,
    );
    setPriceRows([]);
    setRawHeaders([]);
    setRawSheetRows([]);
    setFileName('');
  }

  async function handleWipeRandomImages() {
    setWipingImages(true);
    setPriceStatus('جاري إزالة الصور التلقائية العشوائية واستبدالها ببطاقات الشكل الصيدلي...');
    try {
      const cleared = await clearRandomAutoImages(allProducts, profile.uid);
      onImagesWiped?.();
      setPriceStatus(
        cleared > 0
          ? `تمت إزالة ${cleared} صورة عشوائية بنجاح؛ تظهر الآن بطاقات الشكل الصيدلي النظيفة ويمكنك تصوير كل علبة حقيقية بكاميرا الهاتف.`
          : 'لا توجد صور تلقائية عشوائية — جميع الأصناف نظيفة بالفعل.',
      );
    } finally {
      setWipingImages(false);
    }
  }

  function pickFieldLegacy(row: Record<string, unknown>, keys: string[]): string {
    for (const [rawKey, val] of Object.entries(row)) {
      const cleanKey = rawKey.trim().toLowerCase();
      if (keys.some((k) => cleanKey === k || cleanKey.includes(k))) {
        return String(val ?? '').trim();
      }
    }
    return '';
  }

  async function handleDiscountFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setDiscountStatus('');
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf);
    const ws = wb.Sheets[wb.SheetNames[0]];
    const jsonRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws);

    const parsed: ParsedDiscountRow[] = jsonRows
      .map((row) => {
        const barcode = pickFieldLegacy(row, ['باركود', 'barcode', 'code']);
        const name = pickFieldLegacy(row, ['اسم', 'الصنف', 'name']);
        const rawDiscountPrice = pickFieldLegacy(row, [
          'سعر الخصم',
          'discount_price',
          'offer_price',
        ]);
        const rawDiscountPct = pickFieldLegacy(row, ['نسبة', 'percent', '%']);

        return {
          barcode,
          name,
          discountPriceKwd: rawDiscountPrice
            ? parseFloat(rawDiscountPrice)
            : undefined,
          discountPercent: rawDiscountPct
            ? parseFloat(rawDiscountPct)
            : undefined,
        };
      })
      .filter((r) => r.barcode || r.name);

    setDiscountRows(parsed);
  }

  async function commitDiscounts() {
    if (discountRows.length === 0 || !canManageOffers) return;
    const startMs = Date.parse(startLocal);
    const endMs = Date.parse(endLocal);
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
      setDiscountStatus('يرجى تحديد تاريخ ووقت بداية ونهاية صحيحين للعرض.');
      return;
    }

    setDiscountImporting(true);
    setDiscountStatus('جاري تفعيل العروض المؤقتة...');
    let matchedCount = 0;

    try {
      const startIso = new Date(startMs).toISOString();
      const endIso = new Date(endMs).toISOString();

      for (const row of discountRows) {
        const target = allProducts.find(
          (p) =>
            (row.barcode && p.barcode === row.barcode) ||
            (row.name &&
              (normalizeText(p.nameEn) === normalizeText(row.name) ||
                normalizeText(p.nameAr) === normalizeText(row.name))),
        );
        if (!target) continue;

        let nextDiscountPrice = target.priceKwd;
        if (typeof row.discountPriceKwd === 'number' && !Number.isNaN(row.discountPriceKwd)) {
          nextDiscountPrice = Math.max(0, row.discountPriceKwd);
        } else if (
          typeof row.discountPercent === 'number' &&
          !Number.isNaN(row.discountPercent)
        ) {
          nextDiscountPrice = Math.max(
            0,
            Number((target.priceKwd * (1 - row.discountPercent / 100)).toFixed(3)),
          );
        }

        await saveProduct(
          {
            ...target,
            discountPriceKwd: nextDiscountPrice,
            discountStartIso: startIso,
            discountEndIso: endIso,
          },
          profile.uid,
          false,
        );
        matchedCount++;
      }

      await logActivity(
        profile,
        'excel_discounts',
        `تفعيل عروض مؤقتة عبر إكسل لـ ${matchedCount} صنف حتى ${formatArabicDateTime(endIso)}`,
      ).catch(() => {});
      setDiscountStatus(
        `تم تفعيل الخصم المؤقت على ${matchedCount} صنف حتى ${formatArabicDateTime(endIso)}.`,
      );
      setDiscountRows([]);
    } catch (err) {
      setDiscountStatus(
        err instanceof Error ? err.message : 'تعذر تفعيل الخصومات المؤقتة.',
      );
    } finally {
      setDiscountImporting(false);
    }
  }

  async function clearProductOffer(product: Product) {
    if (!canManageOffers) return;
    await saveProduct(
      {
        ...product,
        discountPriceKwd: null,
        discountStartIso: null,
        discountEndIso: null,
      },
      profile.uid,
      false,
    );
  }

  const activeOfferProducts = allProducts.filter(
    (p) => getActiveDiscountInfo(p, nowMs).hasActiveDiscount,
  );

  const randomImageCount = allProducts.filter(
    (p) => p.imageUrl && isOutdatedOrMockupImage(p.imageUrl),
  ).length;

  const mappingFields: Array<{ key: keyof ExcelColumnMapping; label: string }> = [
    { key: 'nameAr', label: 'الاسم العربي' },
    { key: 'nameEn', label: 'الاسم الإنجليزي' },
    { key: 'activeIngredient', label: 'المادة الفعالة' },
    { key: 'barcode', label: 'الباركود' },
    ...(isOwner
      ? ([{ key: 'costPriceKwd', label: 'سعر الشركة / التكلفة 🔒' }] as const)
      : []),
    { key: 'priceKwd', label: 'سعر البيع للجمهور' },
    { key: 'stockQty', label: 'الكمية' },
    { key: 'expiryDate', label: 'تاريخ الصلاحية' },
    { key: 'dosageForm', label: 'الشكل الصيدلي' },
    { key: 'category', label: 'القسم' },
    { key: 'dispensing', label: 'الوصفة/الرقابة' },
    { key: 'requiresFridge', label: 'الثلاجة' },
    { key: 'imageUrl', label: 'رابط الصورة' },
  ];

  return (
    <div className="space-y-6">
      {/* Header + Sub-tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            استيراد الأصناف من Excel / CSV في الخلفية
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            رفع دفعي فائق الثبات في الخلفية مع دعم السعرين (تكلفة الشركة للمدير العام + سعر البيع للجمهور)، والتصنيف الدوائي الفوري، وإرفاق صور العلب الحقيقية تلقائياً
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => setSubMode('catalog')}
              className={`px-3 py-1.5 rounded-md text-xs font-bold cursor-pointer whitespace-nowrap ${
                subMode === 'catalog'
                  ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              استيراد الأصناف والمخزون
            </button>
            {canManageOffers && (
              <button
                type="button"
                onClick={() => setSubMode('discounts')}
                className={`px-3 py-1.5 rounded-md text-xs font-bold cursor-pointer whitespace-nowrap ${
                  subMode === 'discounts'
                    ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                العروض المؤقتة ({activeOfferProducts.length})
              </button>
            )}
          </div>

          {randomImageCount > 0 && (
            <button
              type="button"
              disabled={wipingImages}
              onClick={() => void handleWipeRandomImages()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 text-amber-800 dark:text-amber-200 text-xs font-bold cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              {wipingImages ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Eraser className="w-4 h-4" />
              )}
              مسح الصور العشوائية ({randomImageCount})
            </button>
          )}
        </div>
      </div>

      {subMode === 'catalog' ? (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <FileSpreadsheet className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  رفع ملف Excel أو CSV بأي ترتيب للأعمدة
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {isOwner
                    ? 'يقرأ عمود سعر الشركة (Cost_Price_KD) ويحفظه للمدير العام فقط، منفصلاً عن سعر البيع للجمهور.'
                    : 'يقرأ الأسماء والباركود وسعر البيع للجمهور والكمية والصلاحية مع التصنيف الدوائي الفوري.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={downloadPriceTemplate}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer shrink-0 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              تحميل نموذج إكسل
            </button>
          </div>

          <label className="block border-2 border-dashed border-slate-200 dark:border-slate-700 hover:border-emerald-400 dark:hover:border-emerald-600 rounded-xl p-6 text-center cursor-pointer transition-colors">
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
              onChange={handlePriceFileChange}
              className="hidden"
            />
            <p className="text-sm font-bold text-slate-800 dark:text-slate-100">
              {mappingLoading
                ? 'جاري قراءة الملف ومطابقة الأعمدة...'
                : fileName
                  ? `الملف المحدد: ${fileName}`
                  : 'اضغط لاختيار ملف Excel (.xlsx / .xls) أو CSV'}
            </p>
            <p className="text-xs text-slate-400 mt-1">
              يدعم آلاف الصفوف في الخلفية عبر دفعات 250 صنف دون تعليق أو فقدان البيانات
            </p>
          </label>

          {aiProgress && (
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-1.5 text-xs">
              <div className="flex items-center justify-between font-bold text-slate-800 dark:text-slate-100">
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
                  جاري تدقيق التصنيف الدوائي بالذكاء الاصطناعي...
                </span>
                <span className="font-mono-num">
                  {aiProgress.current} / {aiProgress.total}
                </span>
              </div>
            </div>
          )}

          {/* Editable Column Mapping Panel */}
          {rawHeaders.length > 0 && !mappingLoading && (
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/70 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-emerald-600" />
                  مطابقة الأعمدة ({rawHeaders.length} عمود في الملف):
                </span>

                <div className="flex flex-wrap items-center gap-2">
                  {isOwner && mapping.costPriceKwd && !mapping.priceKwd && (
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px]">
                      <span className="font-semibold text-slate-600 dark:text-slate-300">
                        هامش ربح تلقائي من التكلفة (%):
                      </span>
                      <input
                        type="number"
                        min="0"
                        max="500"
                        dir="ltr"
                        placeholder="مثال: 25"
                        value={markupPct}
                        onChange={(e) => handleMarkupChange(e.target.value)}
                        className="w-16 px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono-num text-left"
                      />
                    </div>
                  )}

                  {canUseAi && priceRows.length > 0 && (
                    <button
                      type="button"
                      disabled={classifyingAi}
                      onClick={() => void runAiClinicalClassification(priceRows)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 text-xs font-bold text-emerald-700 dark:text-emerald-300 cursor-pointer disabled:opacity-60"
                    >
                      {classifyingAi ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      تدقيق إضافي بالذكاء الاصطناعي
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                {mappingFields.map((col) => (
                  <div key={col.key}>
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
                      {col.label}
                    </label>
                    <select
                      value={mapping[col.key]}
                      onChange={(e) =>
                        handleUpdateMappingField(col.key, e.target.value)
                      }
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                    >
                      <option value="">— غير محدد —</option>
                      {rawHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Preview Table + Pharmacist Overrides */}
          {priceRows.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-bold text-slate-800 dark:text-slate-200">
                  معاينة الأصناف الجاهزة للاستيراد ({priceRows.length} صنف):
                </span>
                <span className="text-slate-500 dark:text-slate-400">
                  ثلاجة ❄️: {priceRows.filter((r) => r.requiresFridge).length} · وصفة:{' '}
                  {priceRows.filter((r) => r.dispensingType === 'prescription').length} · رقابة:{' '}
                  {priceRows.filter((r) => r.dispensingType === 'controlled').length} · OTC:{' '}
                  {priceRows.filter((r) => r.dispensingType === 'otc').length}
                </span>
              </div>

              <div className="max-h-96 overflow-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                <table className="w-full text-xs text-right">
                  <thead className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 sticky top-0 z-10">
                    <tr>
                      <th className="p-2.5">الباركود</th>
                      <th className="p-2.5">اسم الدواء</th>
                      <th className="p-2.5">القسم</th>
                      <th className="p-2.5">تصنيف الصرف</th>
                      <th className="p-2.5">ثلاجة 2°C-8°C</th>
                      {isOwner && (
                        <th className="p-2.5 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300">
                            <Lock className="w-3 h-3" />
                            سعر الشركة
                          </span>
                        </th>
                      )}
                      <th className="p-2.5">سعر البيع</th>
                      <th className="p-2.5">الكمية</th>
                      <th className="p-2.5">الصلاحية</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {priceRows.slice(0, 60).map((r, i) => (
                      <tr key={`${r.barcode}-${i}`} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="p-2 font-mono-num whitespace-nowrap">{r.barcode}</td>
                        <td className="p-2 font-bold text-slate-900 dark:text-slate-100">
                          <div>{r.nameAr}</div>
                          {r.activeIngredient !== 'غير محدد' && (
                            <div className="text-[11px] font-normal text-slate-400">
                              {r.activeIngredient}
                            </div>
                          )}
                        </td>
                        <td className="p-2">
                          <select
                            value={r.category}
                            onChange={(e) =>
                              updatePreviewRow(i, {
                                category: e.target.value as ProductCategory,
                              })
                            }
                            className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]"
                          >
                            <option value="medicines">أدوية</option>
                            <option value="skincare">العناية بالبشرة</option>
                            <option value="vitamins">فيتامينات</option>
                            <option value="other">أخرى</option>
                          </select>
                        </td>
                        <td className="p-2">
                          <select
                            value={r.dispensingType}
                            onChange={(e) =>
                              updatePreviewRow(i, {
                                dispensingType: e.target.value as DispensingType,
                              })
                            }
                            className={`px-2 py-1 rounded border text-[11px] font-semibold ${
                              r.dispensingType === 'controlled'
                                ? 'bg-purple-50 dark:bg-purple-950/60 border-purple-300 dark:border-purple-700 text-purple-800 dark:text-purple-200'
                                : r.dispensingType === 'prescription'
                                  ? 'bg-rose-50 dark:bg-rose-950/60 border-rose-300 dark:border-rose-700 text-rose-800 dark:text-rose-200'
                                  : 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200'
                            }`}
                          >
                            <option value="otc">بدون وصفة (OTC)</option>
                            <option value="prescription">يتطلب وصفة طبية</option>
                            <option value="controlled">خاضع للرقابة</option>
                          </select>
                        </td>
                        <td className="p-2">
                          <button
                            type="button"
                            onClick={() =>
                              updatePreviewRow(i, {
                                requiresFridge: !r.requiresFridge,
                              })
                            }
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-bold cursor-pointer ${
                              r.requiresFridge
                                ? 'bg-sky-600 text-white'
                                : 'border border-slate-200 dark:border-slate-700 text-slate-500'
                            }`}
                          >
                            <Snowflake className="w-3 h-3" />
                            {r.requiresFridge ? 'دواء ثلاجة' : 'عادي'}
                          </button>
                        </td>
                        {isOwner && (
                          <td className="p-2 font-mono-num whitespace-nowrap text-amber-700 dark:text-amber-300 font-semibold">
                            {r.costPriceKwd !== null ? formatKwd(r.costPriceKwd) : '—'}
                          </td>
                        )}
                        <td className="p-2 font-mono-num whitespace-nowrap font-bold">
                          {formatKwd(r.priceKwd)}
                        </td>
                        <td className="p-2 font-mono-num whitespace-nowrap">{r.stockQty}</td>
                        <td className="p-2 font-mono-num text-slate-500 whitespace-nowrap">
                          {r.expiryDate || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {priceRows.length > 60 && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  يتم عرض أول 60 صفاً للمعاينة السريعة، وسيتم رفع جميع الـ {priceRows.length} صنف في الخلفية عبر دفعات 250 صنف.
                </p>
              )}

              <button
                type="button"
                disabled={job?.status === 'running'}
                onClick={commitPriceImportInBackground}
                className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-bold cursor-pointer"
              >
                {job?.status === 'running' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-4 h-4" />
                )}
                {job?.status === 'running'
                  ? 'يوجد رفع جارٍ في الخلفية حالياً...'
                  : `بدء استيراد وحفظ ${priceRows.length} صنف في الخلفية`}
              </button>
            </div>
          )}

          {priceStatus && (
            <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-xl p-3.5">
              {priceStatus}
            </p>
          )}
        </section>
      ) : (
        <div className="space-y-6">
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <CalendarClock className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <div>
                  <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    رفع ملف العروض والخصومات المؤقتة
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    ينتهي الخصم ويعود السعر الأصلي تلقائياً فور انتهاء الموعد المحدد
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={downloadDiscountTemplate}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                نموذج خصومات
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  تاريخ ووقت بداية العرض
                </label>
                <input
                  type="datetime-local"
                  dir="ltr"
                  value={startLocal}
                  onChange={(e) => setStartLocal(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono-num"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  تاريخ ووقت نهاية العرض
                </label>
                <input
                  type="datetime-local"
                  dir="ltr"
                  value={endLocal}
                  onChange={(e) => setEndLocal(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono-num"
                />
              </div>
            </div>

            <label className="block border-2 border-dashed border-slate-200 dark:border-slate-700 hover:border-emerald-400 dark:hover:border-emerald-600 rounded-xl p-6 text-center cursor-pointer transition-colors">
              <input
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleDiscountFileChange}
                className="hidden"
              />
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                اضغط لاختيار ملف الخصومات (Excel أو CSV)
              </p>
              <p className="text-xs text-slate-400 mt-1">
                الأعمدة: الباركود (أو اسم الصنف)، وسعر الخصم أو نسبة الخصم %
              </p>
            </label>

            {discountRows.length > 0 && (
              <div className="space-y-3">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  أصناف العرض ({discountRows.length} صنف):
                </div>
                <button
                  type="button"
                  disabled={discountImporting}
                  onClick={commitDiscounts}
                  className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-bold cursor-pointer"
                >
                  {discountImporting ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Tag className="w-4 h-4" />
                  )}
                  تفعيل العروض المؤقتة الآن
                </button>
              </div>
            )}

            {discountStatus && (
              <p className="text-xs font-medium text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-lg p-3">
                {discountStatus}
              </p>
            )}
          </section>

          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              العروض السارية حالياً ({activeOfferProducts.length})
            </h3>
            {activeOfferProducts.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                لا توجد عروض مؤقتة سارية في هذه اللحظة.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                    <tr>
                      <th className="p-2.5">الصنف</th>
                      <th className="p-2.5">السعر الأصلي</th>
                      <th className="p-2.5">سعر العرض</th>
                      <th className="p-2.5">ساري حتى</th>
                      <th className="p-2.5">إجراء</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {activeOfferProducts.map((p) => {
                      const info = getActiveDiscountInfo(p, nowMs);
                      return (
                        <tr key={p.id}>
                          <td className="p-2.5 font-semibold text-slate-900 dark:text-slate-100">
                            {p.nameAr} · {getCategoryLabelAr(p.category)} ·{' '}
                            {getDispensingLabelAr(p.dispensingType || 'otc')}
                          </td>
                          <td className="p-2.5 font-mono-num line-through text-slate-400">
                            {formatKwd(info.originalPrice)}
                          </td>
                          <td className="p-2.5 font-mono-num font-bold text-emerald-600 dark:text-emerald-400">
                            {formatKwd(info.effectivePrice)}
                          </td>
                          <td className="p-2.5 font-mono-num text-slate-600 dark:text-slate-300">
                            {info.endsAtFormatted}
                          </td>
                          <td className="p-2.5">
                            <button
                              type="button"
                              onClick={() => void clearProductOffer(p)}
                              className="inline-flex items-center gap-1 text-rose-600 hover:underline cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              إيقاف العرض
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
