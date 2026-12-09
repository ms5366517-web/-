import { useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Edit3,
  FileWarning,
  Heart,
  Layers,
  Minus,
  Plus,
  ShieldAlert,
  Snowflake,
  XCircle,
} from 'lucide-react';
import { Product } from '../types/pharmacy';
import {
  formatKwd,
  getActiveDiscountInfo,
  getCategoryLabelAr,
  getDispensingLabelAr,
  getStockBadge,
  resolveDispensingType,
} from '../lib/formatters';
import { ProductImageBox } from './ProductImageBox';

interface ProductDetailViewProps {
  product: Product;
  resolvedMediaUrl?: string;
  costPriceKwd?: number;
  isOwner?: boolean;
  alternatives: Product[];
  mediaMap: Record<string, string>;
  nowMs: number;
  canEdit: boolean;
  primaryBtnClass?: string;
  onBack: () => void;
  onAddToBasket: (product: Product, quantity: number) => void;
  onSelectProduct: (product: Product) => void;
  onToggleFavorite: (product: Product) => void;
  onQuickPhoto?: (product: Product, file: File) => void | Promise<void>;
  onEdit?: (product: Product) => void;
}

export function ProductDetailView({
  product,
  resolvedMediaUrl,
  costPriceKwd,
  isOwner = false,
  alternatives,
  mediaMap,
  nowMs,
  canEdit,
  primaryBtnClass = 'bg-emerald-600 hover:bg-emerald-700 text-white',
  onBack,
  onAddToBasket,
  onSelectProduct,
  onToggleFavorite,
  onQuickPhoto,
  onEdit,
}: ProductDetailViewProps) {
  const [qty, setQty] = useState(1);
  const [addedFeedback, setAddedFeedback] = useState(false);

  const stock = getStockBadge(product.stockQty);
  const discount = getActiveDiscountInfo(product, nowMs);
  const dispensing = resolveDispensingType(product);

  function handleAdd() {
    if (product.stockQty <= 0) return;
    onAddToBasket(product, qty);
    setAddedFeedback(true);
    setTimeout(() => setAddedFeedback(false), 1800);
  }

  return (
    <div className="space-y-6">
      {/* Top Detail Navigation Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-bold text-slate-800 dark:text-slate-100 cursor-pointer"
        >
          <ArrowRight className="w-4 h-4" />
          رجوع للقائمة السابقة
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onToggleFavorite(product)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-semibold cursor-pointer ${
              product.isFavorite
                ? 'border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-300'
                : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
            }`}
          >
            <Heart
              className="w-4 h-4"
              fill={product.isFavorite ? 'currentColor' : 'none'}
            />
            {product.isFavorite ? 'في المفضلة' : 'حفظ بالمفضلة'}
          </button>

          {canEdit && onEdit && (
            <button
              type="button"
              onClick={() => onEdit(product)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              <Edit3 className="w-4 h-4" />
              تعديل الصنف
            </button>
          )}
        </div>
      </div>

      {/* Main Contiguous Storefront Purchase Module */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Product Image */}
          <div className="lg:col-span-4">
            <ProductImageBox
              imageUrl={product.imageUrl}
              resolvedMediaUrl={resolvedMediaUrl}
              nameAr={product.nameAr}
              nameEn={product.nameEn}
              category={product.category}
              dosageForm={product.dosageForm}
              onQuickPhoto={
                canEdit && onQuickPhoto
                  ? (file) => onQuickPhoto(product, file)
                  : undefined
              }
              className="w-full h-64 sm:h-72 rounded-xl"
            />
          </div>

          {/* Product Details & Contiguous Purchase Module */}
          <div className="lg:col-span-8 space-y-5">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>{getCategoryLabelAr(product.category)}</span>
                <span aria-hidden="true">·</span>
                <span>{product.dosageForm}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono-num">باركود: {product.barcode}</span>
                {product.expiryDate && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1 font-mono-num text-slate-700 dark:text-slate-300">
                      <CalendarClock className="w-3.5 h-3.5" />
                      الصلاحية: {product.expiryDate}
                    </span>
                  </>
                )}
              </div>

              <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-slate-100 leading-snug">
                {product.nameAr}
              </h1>
              <p
                dir="ltr"
                className="text-sm font-medium text-slate-500 dark:text-slate-400 text-right"
              >
                {product.nameEn}
              </p>
            </div>

            {/* Active Ingredient & Clinical Specs */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/60">
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  المادة الفعالة
                </p>
                <p className="text-xs font-bold text-slate-900 dark:text-slate-100 mt-1">
                  {product.activeIngredient}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/60">
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  حالة المخزون المتوفر
                </p>
                <p
                  className={`text-xs font-bold mt-1 inline-flex items-center gap-1 ${
                    stock.tone === 'available'
                      ? 'text-emerald-700 dark:text-emerald-300'
                      : stock.tone === 'limited'
                        ? 'text-amber-700 dark:text-amber-300'
                        : 'text-rose-700 dark:text-rose-300'
                  }`}
                >
                  {stock.tone === 'available' && <CheckCircle2 className="w-3.5 h-3.5" />}
                  {stock.tone === 'limited' && <AlertCircle className="w-3.5 h-3.5" />}
                  {stock.tone === 'out' && <XCircle className="w-3.5 h-3.5" />}
                  {stock.label} ({product.stockQty} عبوة)
                </p>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700/60">
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  التصنيف الدوائي للصرف
                </p>
                <p className="text-xs font-bold text-slate-900 dark:text-slate-100 mt-1">
                  {getDispensingLabelAr(dispensing)}
                </p>
              </div>
            </div>

            {/* Clinical Alerts: Dispensing & Cold-Chain */}
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg ${
                  dispensing === 'controlled'
                    ? 'bg-purple-700 text-white'
                    : dispensing === 'prescription'
                      ? 'bg-rose-600 text-white'
                      : 'bg-emerald-600 text-white'
                }`}
              >
                {dispensing === 'controlled' ? (
                  <ShieldAlert className="w-4 h-4" />
                ) : (
                  <FileWarning className="w-4 h-4" />
                )}
                {getDispensingLabelAr(dispensing)}
              </span>

              {product.requiresFridge && (
                <span className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg bg-sky-600 text-white">
                  <Snowflake className="w-4 h-4" />
                  ❄️ دواء ثلاجة (يحفظ 2°C - 8°C)
                </span>
              )}
            </div>

            {/* Price & Purchase Stepper */}
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
              <div>
                {discount.hasActiveDiscount ? (
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="text-2xl font-extrabold font-mono-num text-emerald-600 dark:text-emerald-400">
                        {formatKwd(discount.effectivePrice)}
                      </span>
                      <span className="text-sm line-through text-slate-400 font-mono-num">
                        {formatKwd(discount.originalPrice)}
                      </span>
                    </div>
                    <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                      عرض خاص ساري حتى {discount.endsAtFormatted}
                    </p>
                  </div>
                ) : (
                  <span className="text-2xl font-extrabold font-mono-num text-slate-900 dark:text-slate-100">
                    {formatKwd(discount.effectivePrice)}
                  </span>
                )}
                {isOwner && typeof costPriceKwd === 'number' && (
                  <p className="text-xs font-bold text-amber-700 dark:text-amber-300 font-mono-num mt-1">
                    سعر الشركة / التكلفة (للمدير العام): {formatKwd(costPriceKwd)} · هامش:{' '}
                    {formatKwd(Math.max(0, discount.effectivePrice - costPriceKwd))}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="inline-flex items-center border border-slate-200 dark:border-slate-700 rounded-xl bg-slate-50 dark:bg-slate-800">
                  <button
                    type="button"
                    onClick={() => setQty((q) => Math.max(1, q - 1))}
                    aria-label="إنقاص الكمية"
                    className="p-2.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-r-xl cursor-pointer"
                  >
                    <Minus className="w-4 h-4" />
                  </button>
                  <span className="px-4 text-sm font-bold font-mono-num">
                    {qty}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setQty((q) => Math.min(Math.max(1, product.stockQty), q + 1))
                    }
                    aria-label="زيادة الكمية"
                    className="p-2.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-l-xl cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>

                <button
                  type="button"
                  disabled={product.stockQty <= 0}
                  onClick={handleAdd}
                  className={`inline-flex items-center gap-2 px-6 py-3 rounded-xl text-xs font-bold disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed ${primaryBtnClass}`}
                >
                  {addedFeedback ? (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      تمت الإضافة لطلب العميل
                    </>
                  ) : (
                    <>
                      <Plus className="w-4 h-4" />
                      إضافة ({qty}) لطلب العميل
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Smart Alternatives Comparison Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              البدائل الذكية المتوفرة بنفس المادة الفعالة ({alternatives.length})
            </h2>
          </div>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            مرتبة من الأقل سعراً بالدينار الكويتي
          </span>
        </div>

        {alternatives.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 py-4 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
            لا توجد بدائل متوفرة في المخزون حالياً بنفس المادة الفعالة والشكل الصيدلي.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {alternatives.map((alt) => {
              const altPricing = getActiveDiscountInfo(alt, nowMs);
              return (
                <div
                  key={alt.id}
                  className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <ProductImageBox
                      imageUrl={alt.imageUrl}
                      resolvedMediaUrl={mediaMap[alt.id]}
                      nameAr={alt.nameAr}
                      nameEn={alt.nameEn}
                      category={alt.category}
                      dosageForm={alt.dosageForm}
                      className="w-12 h-12 shrink-0"
                    />
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => onSelectProduct(alt)}
                        className="text-xs font-bold text-slate-900 dark:text-slate-100 hover:text-emerald-700 dark:hover:text-emerald-400 truncate block text-right cursor-pointer"
                      >
                        {alt.nameAr}
                      </button>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        متوفر: <span className="font-mono-num">{alt.stockQty}</span> ·{' '}
                        {alt.dosageForm}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-xs font-extrabold font-mono-num text-emerald-700 dark:text-emerald-300">
                      {formatKwd(altPricing.effectivePrice)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onAddToBasket(alt, 1)}
                      className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
                    >
                      + للسلة
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
