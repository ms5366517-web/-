import React, { useRef, useState } from 'react';
import { ImagePlus, Loader2, Search, Sparkles, Trash2, X } from 'lucide-react';
import {
  AiDrugClassification,
  DispensingType,
  Product,
  ProductCategory,
} from '../types/pharmacy';
import {
  classifyMedicineRuleBased,
  compressImageFile,
  resolveDispensingType,
} from '../lib/formatters';
import { ProductImageBox } from './ProductImageBox';

interface ProductFormModalProps {
  open: boolean;
  editingProduct: Product | null;
  resolvedMediaUrl?: string;
  isOwner?: boolean;
  initialCostPriceKwd?: number | null;
  onClose: () => void;
  onSubmit: (payload: {
    id?: string;
    barcode: string;
    nameAr: string;
    nameEn: string;
    activeIngredient: string;
    dosageForm: string;
    category: ProductCategory;
    dispensingType: DispensingType;
    priceKwd: number;
    costPriceKwd?: number | null;
    stockQty: number;
    requiresPrescription: boolean;
    requiresFridge: boolean;
    isFavorite: boolean;
    imageUrl: string;
    expiryDate: string | null;
    customImageData: { dataUrl: string; mimeType: string } | null;
    removeImage: boolean;
    discountPriceKwd?: number | null;
    discountStartIso?: string | null;
    discountEndIso?: string | null;
  }) => Promise<void>;
}

export function ProductFormModal({
  open,
  editingProduct,
  resolvedMediaUrl,
  isOwner = false,
  initialCostPriceKwd = null,
  onClose,
  onSubmit,
}: ProductFormModalProps) {
  const fileRef = useRef<HTMLInputElement>(null);

  const [barcode, setBarcode] = useState(editingProduct?.barcode || '');
  const [nameAr, setNameAr] = useState(editingProduct?.nameAr || '');
  const [nameEn, setNameEn] = useState(editingProduct?.nameEn || '');
  const [activeIngredient, setActiveIngredient] = useState(
    editingProduct?.activeIngredient || '',
  );
  const [dosageForm, setDosageForm] = useState(
    editingProduct?.dosageForm || 'أقراص',
  );
  const [category, setCategory] = useState<ProductCategory>(
    editingProduct?.category || 'medicines',
  );
  const [dispensingType, setDispensingType] = useState<DispensingType>(
    editingProduct ? resolveDispensingType(editingProduct) : 'otc',
  );
  const [requiresFridge, setRequiresFridge] = useState(
    editingProduct?.requiresFridge || false,
  );
  const [manualOverride, setManualOverride] = useState(Boolean(editingProduct));
  const [expiryDate, setExpiryDate] = useState(editingProduct?.expiryDate || '');

  const [priceKwd, setPriceKwd] = useState(
    editingProduct ? String(editingProduct.priceKwd) : '',
  );
  const [costPriceKwd, setCostPriceKwd] = useState(
    typeof initialCostPriceKwd === 'number' ? String(initialCostPriceKwd) : '',
  );
  const [stockQty, setStockQty] = useState(
    editingProduct ? String(editingProduct.stockQty) : '10',
  );
  const [isFavorite, setIsFavorite] = useState(
    editingProduct?.isFavorite || false,
  );

  const [imageUrl, setImageUrl] = useState(editingProduct?.imageUrl || '');
  const [customImageData, setCustomImageData] = useState<{
    dataUrl: string;
    mimeType: string;
  } | null>(null);
  const [removeImage, setRemoveImage] = useState(false);
  const [lookingUpImage, setLookingUpImage] = useState(false);
  const [classifyingAi, setClassifyingAi] = useState(false);
  const [aiNote, setAiNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  if (!open) return null;

  function syncRuleBasedClassification(next: {
    nameAr?: string;
    nameEn?: string;
    activeIngredient?: string;
    dosageForm?: string;
  }) {
    if (manualOverride) return;
    const res = classifyMedicineRuleBased({
      nameAr: next.nameAr ?? nameAr,
      nameEn: next.nameEn ?? nameEn,
      activeIngredient: next.activeIngredient ?? activeIngredient,
      dosageForm: next.dosageForm ?? dosageForm,
    });
    setCategory(res.category);
    setDispensingType(res.dispensingType);
    setRequiresFridge(res.requiresFridge);
  }

  async function handleAiClassifyClick() {
    if (!nameEn.trim() && !nameAr.trim() && !activeIngredient.trim()) {
      setErrorMsg('يرجى إدخال اسم الدواء أو المادة الفعالة أولاً للتصنيف الدوائي الذكي.');
      return;
    }
    setClassifyingAi(true);
    setErrorMsg('');
    setAiNote('');
    try {
      const res = await fetch('/api/ai/classify-medicines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [
            {
              index: 0,
              nameAr: nameAr.trim(),
              nameEn: nameEn.trim(),
              activeIngredient: activeIngredient.trim(),
              dosageForm: dosageForm.trim(),
            },
          ],
        }),
      });
      const data = (await res.json()) as {
        classifications?: AiDrugClassification[];
        error?: string;
      };
      if (!res.ok) {
        setErrorMsg(data.error || 'تعذر الاتصال بخدمة التصنيف الذكي حالياً.');
        return;
      }
      const cls = data.classifications?.[0];
      if (cls) {
        if (
          cls.dispensingType === 'otc' ||
          cls.dispensingType === 'prescription' ||
          cls.dispensingType === 'controlled'
        ) {
          setDispensingType(cls.dispensingType);
        }
        setRequiresFridge(Boolean(cls.requiresFridge));
        if (
          cls.category === 'medicines' ||
          cls.category === 'skincare' ||
          cls.category === 'vitamins' ||
          cls.category === 'other'
        ) {
          setCategory(cls.category);
        }
        setManualOverride(false);
        setAiNote(cls.reasonAr || 'تم التصنيف الدوائي بالذكاء الاصطناعي بنجاح.');
      }
    } catch {
      setErrorMsg('تعذر الاتصال بخدمة التصنيف الذكي.');
    } finally {
      setClassifyingAi(false);
    }
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg('');
    try {
      const compressed = await compressImageFile(file, 360);
      setCustomImageData(compressed);
      setRemoveImage(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تحميل الصورة');
    }
  }

  async function handleAutoLookupImage() {
    if (!nameEn.trim() && !nameAr.trim() && !activeIngredient.trim()) {
      setErrorMsg('يرجى كتابة اسم الصنف أو المادة الفعالة أولاً للبحث عن صورته.');
      return;
    }
    setLookingUpImage(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/medicine-image/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nameEn: nameEn.trim(),
          nameAr: nameAr.trim(),
          activeIngredient: activeIngredient.trim(),
          barcode: barcode.trim(),
          forceRefresh: true,
        }),
      });
      const data = (await res.json()) as {
        found?: boolean;
        dataUrl?: string;
        mimeType?: string;
      };
      if (data.found && data.dataUrl) {
        let finalDataUrl = data.dataUrl;
        let finalMime = data.mimeType || 'image/jpeg';
        if (finalDataUrl.length > 140_000) {
          const blob = await (await fetch(finalDataUrl)).blob();
          const compressed = await compressImageFile(blob, 360, 0.76);
          finalDataUrl = compressed.dataUrl;
          finalMime = compressed.mimeType;
        }
        setCustomImageData({
          dataUrl: finalDataUrl,
          mimeType: finalMime,
        });
        setRemoveImage(false);
      } else {
        setErrorMsg('لم يتم العثور على صورة مطابقة؛ يمكنك إرفاق صورة يدوياً.');
      }
    } catch {
      setErrorMsg('تعذر الاتصال بخدمة جلب الصور حالياً.');
    } finally {
      setLookingUpImage(false);
    }
  }

  async function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg('');
    if (!barcode.trim() || !nameAr.trim() || !nameEn.trim() || !activeIngredient.trim()) {
      setErrorMsg('يرجى إكمال الباركود والاسم العربي والإنجليزي والمادة الفعالة.');
      return;
    }
    setSaving(true);
    try {
      const parsedCost =
        isOwner && costPriceKwd.trim() !== ''
          ? Math.max(0, Number(costPriceKwd) || 0)
          : null;

      await onSubmit({
        id: editingProduct?.id,
        barcode: barcode.trim(),
        nameAr: nameAr.trim(),
        nameEn: nameEn.trim(),
        activeIngredient: activeIngredient.trim(),
        dosageForm: dosageForm.trim() || 'أقراص',
        category,
        dispensingType,
        priceKwd: Number(priceKwd) || 0,
        costPriceKwd: parsedCost,
        stockQty: Math.max(0, Math.round(Number(stockQty) || 0)),
        requiresPrescription: dispensingType !== 'otc',
        requiresFridge,
        isFavorite,
        imageUrl,
        expiryDate: expiryDate.trim() || null,
        customImageData,
        removeImage,
        discountPriceKwd: editingProduct?.discountPriceKwd ?? null,
        discountStartIso: editingProduct?.discountStartIso ?? null,
        discountEndIso: editingProduct?.discountEndIso ?? null,
      });
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر حفظ الصنف');
    } finally {
      setSaving(false);
    }
  }

  const previewUrl = removeImage
    ? ''
    : customImageData?.dataUrl ||
      (imageUrl.startsWith('media:') ? resolvedMediaUrl || '' : imageUrl);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
            {editingProduct ? 'تعديل بيانات الصنف وصورة العلبة' : 'إضافة صنف دوائي جديد'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleFormSubmit} className="p-5 overflow-y-auto space-y-4">
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/70 flex flex-col sm:flex-row items-center gap-4">
            <ProductImageBox
              imageUrl={previewUrl}
              resolvedMediaUrl={previewUrl}
              nameAr={nameAr || 'صنف'}
              nameEn={nameEn || 'Item'}
              category={category}
              dosageForm={dosageForm}
              className="w-28 h-24"
            />
            <div className="flex-1 space-y-2 text-center sm:text-right">
              <p className="text-xs font-bold text-slate-800 dark:text-slate-200">
                صورة علبة الصنف
              </p>
              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-1">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                  {previewUrl ? 'تغيير الصورة' : 'إرفاق صورة'}
                </button>
                <button
                  type="button"
                  disabled={lookingUpImage}
                  onClick={handleAutoLookupImage}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {lookingUpImage ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Search className="w-3.5 h-3.5" />
                  )}
                  جلب صورة العلبة تلقائياً
                </button>
                {(previewUrl || imageUrl) && (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomImageData(null);
                      setImageUrl('');
                      setRemoveImage(true);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-semibold cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    حذف الصورة
                  </button>
                )}
              </div>
            </div>
          </div>

          {errorMsg && (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
              {errorMsg}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                الاسم التجاري (عربي)
              </label>
              <input
                type="text"
                required
                value={nameAr}
                onChange={(e) => {
                  const val = e.target.value;
                  setNameAr(val);
                  syncRuleBasedClassification({ nameAr: val });
                }}
                placeholder="مثال: بنادول إكسترا 500 ملغ"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                الاسم التجاري (إنجليزي)
              </label>
              <input
                type="text"
                required
                dir="ltr"
                value={nameEn}
                onChange={(e) => {
                  const val = e.target.value;
                  setNameEn(val);
                  syncRuleBasedClassification({ nameEn: val });
                }}
                placeholder="Panadol Extra 500mg"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-left"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                المادة الفعالة (الاسم العلمي)
              </label>
              <input
                type="text"
                required
                dir="ltr"
                value={activeIngredient}
                onChange={(e) => {
                  const val = e.target.value;
                  setActiveIngredient(val);
                  syncRuleBasedClassification({ activeIngredient: val });
                }}
                placeholder="Paracetamol + Caffeine"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm text-left"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                رقم الباركود
              </label>
              <input
                type="text"
                required
                dir="ltr"
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                placeholder="6281001001011"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm font-mono-num text-left"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                الشكل الصيدلي
              </label>
              <input
                type="text"
                required
                value={dosageForm}
                onChange={(e) => {
                  const val = e.target.value;
                  setDosageForm(val);
                  syncRuleBasedClassification({ dosageForm: val });
                }}
                placeholder="أقراص / شراب / كريم / كبسولات"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
              />
            </div>

            <div>
              <label className="flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                <span>القسم</span>
                <button
                  type="button"
                  disabled={classifyingAi}
                  onClick={() => void handleAiClassifyClick()}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                >
                  {classifyingAi ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Sparkles className="w-3 h-3" />
                  )}
                  تصنيف دوائي بالذكاء الاصطناعي
                </button>
              </label>
              <select
                value={category}
                onChange={(e) => {
                  setManualOverride(true);
                  setCategory(e.target.value as ProductCategory);
                }}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
              >
                <option value="medicines">أدوية</option>
                <option value="skincare">العناية بالبشرة</option>
                <option value="vitamins">فيتامينات ومكملات</option>
                <option value="other">أصناف أخرى</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                تصنيف الصرف الدوائي
              </label>
              <select
                value={dispensingType}
                onChange={(e) => {
                  setManualOverride(true);
                  setDispensingType(e.target.value as DispensingType);
                }}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
              >
                <option value="otc">بدون وصفة طبية (OTC)</option>
                <option value="prescription">يتطلب وصفة طبية</option>
                <option value="controlled">خاضع للرقابة</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                تاريخ الصلاحية (اختياري)
              </label>
              <input
                type="date"
                dir="ltr"
                value={expiryDate}
                onChange={(e) => setExpiryDate(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm font-mono-num"
              />
            </div>

            {isOwner && (
              <div>
                <label className="block text-xs font-semibold text-amber-700 dark:text-amber-300 mb-1">
                  سعر الشركة / التكلفة (د.ك — للمدير العام فقط)
                </label>
                <input
                  type="number"
                  step="0.001"
                  min="0"
                  dir="ltr"
                  value={costPriceKwd}
                  onChange={(e) => setCostPriceKwd(e.target.value)}
                  placeholder="0.950"
                  className="w-full px-3 py-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50/40 dark:bg-amber-950/20 text-sm font-mono-num text-left"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                سعر البيع للجمهور (د.ك)
              </label>
              <input
                type="number"
                step="0.001"
                min="0"
                required
                dir="ltr"
                value={priceKwd}
                onChange={(e) => setPriceKwd(e.target.value)}
                placeholder="1.450"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm font-mono-num text-left"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                الكمية المتوفرة بالمخزون
              </label>
              <input
                type="number"
                min="0"
                required
                dir="ltr"
                value={stockQty}
                onChange={(e) => setStockQty(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm font-mono-num text-left"
              />
            </div>
          </div>

          {aiNote && (
            <p className="text-xs font-medium text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-lg px-3 py-2">
              {aiNote}
            </p>
          )}

          <div className="flex flex-wrap gap-4 pt-2">
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={requiresFridge}
                onChange={(e) => {
                  setManualOverride(true);
                  setRequiresFridge(e.target.checked);
                }}
                className="rounded border-slate-300 text-sky-600 focus:ring-sky-500"
              />
              ❄️ دواء ثلاجة (يحفظ في 2°C-8°C)
            </label>
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={isFavorite}
                onChange={(e) => setIsFavorite(e.target.checked)}
                className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
              إضافة للمفضلة طلباً
            </label>
          </div>

          <div className="flex items-center justify-end gap-2 pt-4 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {editingProduct ? 'حفظ التعديلات' : 'إضافة الصنف'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
