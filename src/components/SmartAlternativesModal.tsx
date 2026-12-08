import {
  AlertTriangle,
  CheckCircle2,
  FileWarning,
  Layers,
  Plus,
  ShieldAlert,
  Snowflake,
  X,
} from 'lucide-react';
import { Product } from '../types/pharmacy';
import {
  formatKwd,
  getActiveDiscountInfo,
  getDispensingLabelAr,
  resolveDispensingType,
} from '../lib/formatters';
import { ProductImageBox } from './ProductImageBox';

interface SmartAlternativesModalProps {
  targetProduct: Product | null;
  alternatives: Product[];
  mediaMap: Record<string, string>;
  nowMs: number;
  onClose: () => void;
  onAddToBasket: (product: Product) => void;
}

export function SmartAlternativesModal({
  targetProduct,
  alternatives,
  mediaMap,
  nowMs,
  onClose,
  onAddToBasket,
}: SmartAlternativesModalProps) {
  if (!targetProduct) return null;

  const targetPricing = getActiveDiscountInfo(targetProduct, nowMs);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl max-w-2xl w-full max-h-[88vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <Layers className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              البدائل الذكية المتوفرة في المخزون
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/70 flex items-center justify-between gap-3">
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                الصنف الأساسي المطلوب
              </p>
              <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                {targetProduct.nameAr}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                المادة الفعالة: {targetProduct.activeIngredient} · الشكل:{' '}
                {targetProduct.dosageForm}
              </p>
            </div>
            <span className="text-sm font-bold font-mono-num text-slate-900 dark:text-slate-100 shrink-0">
              {formatKwd(targetPricing.effectivePrice)}
            </span>
          </div>

          {alternatives.length === 0 ? (
            <div className="py-10 text-center space-y-2 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
              <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                لا توجد بدائل متوفرة حالياً في المخزون بنفس المادة الفعالة والشكل
                الصيدلي.
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                يرجى استشارة الصيدلي المناوب لاقتراح بديل علاجي مناسب.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {alternatives.map((alt) => {
                const altPricing = getActiveDiscountInfo(alt, nowMs);
                const diff = altPricing.effectivePrice - targetPricing.effectivePrice;
                const disp = resolveDispensingType(alt);
                return (
                  <div
                    key={alt.id}
                    className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-slate-900"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <ProductImageBox
                        imageUrl={alt.imageUrl}
                        resolvedMediaUrl={mediaMap[alt.id]}
                        nameAr={alt.nameAr}
                        nameEn={alt.nameEn}
                        category={alt.category}
                        className="w-16 h-14 shrink-0"
                      />
                      <div className="min-w-0 space-y-1">
                        <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                          {alt.nameAr}
                        </h4>
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                          {alt.nameEn}
                        </p>
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300 font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            متوفر ({alt.stockQty})
                          </span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={`font-semibold ${
                              diff < 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : diff > 0
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-slate-500'
                            }`}
                          >
                            {diff < 0
                              ? `أوفر بمقدار ${formatKwd(Math.abs(diff))}`
                              : diff > 0
                                ? `أعلى بمقدار ${formatKwd(diff)}`
                                : 'نفس السعر'}
                          </span>
                          {disp === 'controlled' ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-purple-700 text-white">
                              <ShieldAlert className="w-3 h-3" />
                              {getDispensingLabelAr('controlled')}
                            </span>
                          ) : disp === 'prescription' ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-600 text-white">
                              <FileWarning className="w-3 h-3" />
                              وصفة طبية
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                              OTC
                            </span>
                          )}
                          {alt.requiresFridge && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-sky-600 text-white">
                              <Snowflake className="w-3 h-3" />
                              ❄️ ثلاجة
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                      <span className="text-base font-extrabold font-mono-num text-emerald-700 dark:text-emerald-300">
                        {formatKwd(altPricing.effectivePrice)}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          onAddToBasket(alt);
                          onClose();
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        إضافة البديل
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="px-5 py-3 bg-amber-50 dark:bg-amber-950/40 border-t border-amber-200 dark:border-amber-900/60 flex items-center gap-2 text-xs font-medium text-amber-900 dark:text-amber-200">
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>
            تنبيه هام: هذه النتائج للاستعلام والمساعدة في الكول سنتر فقط — يجب مراجعة
            الصيدلي المناوب قبل صرف أي دواء أو اعتماد البديل
          </span>
        </div>
      </div>
    </div>
  );
}
