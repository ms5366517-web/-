import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Edit3,
  FileWarning,
  Heart,
  Layers,
  Loader2,
  Plus,
  ShieldAlert,
  Snowflake,
  Trash2,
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

interface ProductCardProps {
  product: Product;
  resolvedMediaUrl?: string;
  costPriceKwd?: number;
  isOwner?: boolean;
  nowMs: number;
  canEdit: boolean;
  canDelete: boolean;
  density?: 'comfortable' | 'compact';
  primaryBtnClass?: string;
  alternativesCount: number;
  onAddToBasket: (product: Product) => void;
  onOpenAlternatives: (product: Product) => void;
  onOpenDetail: (product: Product) => void;
  onToggleFavorite: (product: Product) => void;
  onQuickPhoto?: (product: Product, file: File) => void | Promise<void>;
  onEdit?: (product: Product) => void;
  onDelete?: (product: Product) => void | Promise<void>;
}

export function ProductCard({
  product,
  resolvedMediaUrl,
  costPriceKwd,
  isOwner = false,
  nowMs,
  canEdit,
  canDelete,
  density = 'comfortable',
  primaryBtnClass = 'bg-emerald-600 hover:bg-emerald-700 text-white',
  alternativesCount,
  onAddToBasket,
  onOpenAlternatives,
  onOpenDetail,
  onToggleFavorite,
  onQuickPhoto,
  onEdit,
  onDelete,
}: ProductCardProps) {
  const [deleting, setDeleting] = useState(false);
  const stock = getStockBadge(product.stockQty);
  const discount = getActiveDiscountInfo(product, nowMs);
  const dispensing = resolveDispensingType(product);

  return (
    <article
      className={`bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl transition-colors hover:border-emerald-300 dark:hover:border-emerald-700/70 ${
        density === 'compact' ? 'p-3' : 'p-4'
      }`}
    >
      <div className="flex flex-col sm:flex-row gap-4">
        <div
          role="button"
          tabIndex={0}
          onClick={() => onOpenDetail(product)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onOpenDetail(product);
            }
          }}
          aria-label={`عرض تفاصيل ${product.nameAr}`}
          className="cursor-pointer text-right shrink-0 focus:outline-none"
        >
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
            className="w-full sm:w-28 h-28 sm:h-24"
          />
        </div>

        <div className="flex-1 min-w-0 space-y-2">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <button
                type="button"
                onClick={() => onOpenDetail(product)}
                className="text-right block cursor-pointer group focus:outline-none"
              >
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100 group-hover:text-emerald-700 dark:group-hover:text-emerald-400 leading-snug transition-colors">
                  {product.nameAr}
                </h3>
                <p
                  dir="ltr"
                  className="text-xs font-medium text-slate-500 dark:text-slate-400 text-right truncate mt-0.5"
                >
                  {product.nameEn}
                </p>
              </button>
            </div>

            <div className="shrink-0 text-left">
              {discount.hasActiveDiscount ? (
                <div className="flex flex-col items-end">
                  <span className="text-xs text-slate-400 line-through font-mono-num">
                    {formatKwd(discount.originalPrice)}
                  </span>
                  <span className="text-base font-extrabold text-emerald-600 dark:text-emerald-400 font-mono-num">
                    {formatKwd(discount.effectivePrice)}
                  </span>
                </div>
              ) : (
                <span className="text-base font-extrabold text-slate-900 dark:text-slate-100 font-mono-num">
                  {formatKwd(discount.effectivePrice)}
                </span>
              )}
              {isOwner && typeof costPriceKwd === 'number' && (
                <span className="block text-[11px] font-bold text-amber-700 dark:text-amber-300 font-mono-num mt-0.5">
                  التكلفة: {formatKwd(costPriceKwd)}
                </span>
              )}
            </div>
          </div>

          {/* Unboxed clean metadata row */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
            <span className="font-medium text-slate-800 dark:text-slate-200">
              المادة الفعالة: {product.activeIngredient}
            </span>
            <span aria-hidden="true">·</span>
            <span>{product.dosageForm}</span>
            <span aria-hidden="true">·</span>
            <span>{getCategoryLabelAr(product.category)}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-num">باركود: {product.barcode}</span>
            {product.expiryDate && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono-num">الصلاحية: {product.expiryDate}</span>
              </>
            )}
          </div>

          {discount.hasActiveDiscount && (
            <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              عرض ساري حتى {discount.endsAtFormatted}
            </p>
          )}

          {/* Stock, Dispensing Classification & Cold-Chain Badges */}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <span
              className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2 py-0.5 rounded-md ${
                stock.tone === 'available'
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                  : stock.tone === 'limited'
                    ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                    : 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
              }`}
            >
              {stock.tone === 'available' && <CheckCircle2 className="w-3.5 h-3.5" />}
              {stock.tone === 'limited' && <AlertCircle className="w-3.5 h-3.5" />}
              {stock.tone === 'out' && <XCircle className="w-3.5 h-3.5" />}
              <span>{stock.label}</span>
              <span className="font-mono-num">({product.stockQty})</span>
            </span>

            {dispensing === 'controlled' ? (
              <span className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-md bg-purple-700 text-white">
                <ShieldAlert className="w-3.5 h-3.5" />
                {getDispensingLabelAr('controlled')}
              </span>
            ) : dispensing === 'prescription' ? (
              <span className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-md bg-rose-600 text-white">
                <FileWarning className="w-3.5 h-3.5" />
                يصرف بوصفة طبية
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                بدون وصفة (OTC)
              </span>
            )}

            {product.requiresFridge && (
              <span className="inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-md bg-sky-600 text-white">
                <Snowflake className="w-3.5 h-3.5" />
                ❄️ دواء ثلاجة (2°C-8°C)
              </span>
            )}
          </div>

          {/* Actions Row */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800/80">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onAddToBasket(product)}
                disabled={product.stockQty <= 0}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-400 text-xs font-semibold transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap shrink-0 ${primaryBtnClass}`}
              >
                <Plus className="w-3.5 h-3.5" />
                إضافة للطلب
              </button>

              <button
                type="button"
                onClick={() => onOpenAlternatives(product)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 hover:border-emerald-300 dark:hover:border-emerald-700 text-slate-700 dark:text-slate-200 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Layers className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                البدائل الذكية
                {alternativesCount > 0 && (
                  <span className="font-mono-num text-emerald-700 dark:text-emerald-300">
                    ({alternativesCount})
                  </span>
                )}
              </button>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onToggleFavorite(product)}
                title={product.isFavorite ? 'إزالة من المفضلة' : 'إضافة للمفضلة طلباً'}
                className={`p-2 rounded-lg border transition-colors cursor-pointer ${
                  product.isFavorite
                    ? 'border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400'
                    : 'border-transparent text-slate-400 hover:text-rose-500 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Heart
                  className="w-4 h-4"
                  fill={product.isFavorite ? 'currentColor' : 'none'}
                />
              </button>

              {canEdit && onEdit && (
                <button
                  type="button"
                  onClick={() => onEdit(product)}
                  title="تعديل الصنف وإدارة الصورة"
                  className="p-2 rounded-lg text-slate-500 hover:text-emerald-600 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  <Edit3 className="w-4 h-4" />
                </button>
              )}

              {canDelete && onDelete && (
                <button
                  type="button"
                  disabled={deleting}
                  onClick={async () => {
                    if (deleting) return;
                    setDeleting(true);
                    try {
                      await onDelete(product);
                    } catch {
                      // Error handled via parent notice
                    } finally {
                      setDeleting(false);
                    }
                  }}
                  title="حذف الصنف"
                  className="p-2 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer disabled:opacity-50"
                >
                  {deleting ? (
                    <Loader2 className="w-4 h-4 animate-spin text-rose-600" />
                  ) : (
                    <Trash2 className="w-4 h-4" />
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </article>
  );
}
