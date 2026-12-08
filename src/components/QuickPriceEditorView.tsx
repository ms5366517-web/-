import { useDeferredValue, useMemo, useState } from 'react';
import {
  Check,
  Edit3,
  ImagePlus,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Snowflake,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  DispensingType,
  Product,
  ProductCategory,
  StaffPermissions,
  UserProfile,
} from '../types/pharmacy';
import {
  formatKwd,
  getActiveDiscountInfo,
  getCategoryLabelAr,
  getDispensingLabelAr,
  normalizeText,
  resolveDispensingType,
} from '../lib/formatters';
import {
  backfillMissingProductImages,
  isOutdatedOrMockupImage,
  logActivity,
  saveProduct,
} from '../lib/pharmacyService';
import { ProductImageBox } from './ProductImageBox';

interface QuickPriceEditorViewProps {
  profile: UserProfile;
  effectivePermissions: StaffPermissions;
  products: Product[];
  mediaMap: Record<string, string>;
  nowMs: number;
  onImageUpdated?: (productId: string, dataUrl: string) => void;
  onAddNew: () => void;
  onEditFull: (product: Product) => void;
  onDeleteProduct: (product: Product) => Promise<void>;
}

interface RowDraft {
  priceKwd: string;
  discountPriceKwd: string;
  discountEndIso: string;
  stockQty: string;
  category: ProductCategory;
  dispensingType: DispensingType;
  requiresFridge: boolean;
}

export function QuickPriceEditorView({
  profile,
  effectivePermissions,
  products,
  mediaMap,
  nowMs,
  onImageUpdated,
  onAddNew,
  onEditFull,
  onDeleteProduct,
}: QuickPriceEditorViewProps) {
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [catFilter, setCatFilter] = useState<'all' | ProductCategory>('all');
  const [visibleLimit, setVisibleLimit] = useState(50);
  const [drafts, setDrafts] = useState<Record<string, RowDraft>>({});
  const [savingId, setSavingId] = useState('');
  const [savedId, setSavedId] = useState('');
  const [backfilling, setBackfilling] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  const canEdit =
    profile.role === 'owner' ||
    effectivePermissions.canEditPrices ||
    effectivePermissions.canAddProducts ||
    effectivePermissions.canManageExcel;
  const canAddOrDelete =
    profile.role === 'owner' || effectivePermissions.canAddProducts;

  const filtered = useMemo(() => {
    const qNorm = normalizeText(deferredQuery);
    return products.filter((p) => {
      if (catFilter !== 'all' && p.category !== catFilter) return false;
      if (!qNorm) return true;
      return normalizeText(
        `${p.nameAr} ${p.nameEn} ${p.activeIngredient} ${p.barcode}`,
      ).includes(qNorm);
    });
  }, [products, catFilter, deferredQuery]);

  if (!canEdit) return null;

  function getDraft(p: Product): RowDraft {
    if (drafts[p.id]) return drafts[p.id];
    const endLocal = p.discountEndIso
      ? (() => {
          const d = new Date(p.discountEndIso);
          if (Number.isNaN(d.getTime())) return '';
          d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
          return d.toISOString().slice(0, 16);
        })()
      : '';
    return {
      priceKwd: String(p.priceKwd),
      discountPriceKwd:
        typeof p.discountPriceKwd === 'number'
          ? String(p.discountPriceKwd)
          : '',
      discountEndIso: endLocal,
      stockQty: String(p.stockQty),
      category: p.category,
      dispensingType: resolveDispensingType(p),
      requiresFridge: p.requiresFridge,
    };
  }

  function updateDraft(p: Product, patch: Partial<RowDraft>) {
    setDrafts((prev) => ({
      ...prev,
      [p.id]: {
        ...getDraft(p),
        ...patch,
      },
    }));
  }

  async function saveRow(p: Product) {
    const d = getDraft(p);
    const nextPrice = Math.max(0, parseFloat(d.priceKwd) || 0);
    const nextStock = Math.max(0, Math.round(parseFloat(d.stockQty) || 0));
    const hasDiscount = d.discountPriceKwd.trim() !== '';
    const nextDiscount = hasDiscount
      ? Math.max(0, parseFloat(d.discountPriceKwd) || 0)
      : null;

    let startIso: string | null = p.discountStartIso ?? null;
    let endIso: string | null = null;
    if (nextDiscount !== null && nextDiscount < nextPrice) {
      if (!startIso) startIso = new Date().toISOString();
      if (d.discountEndIso) {
        const parsedEnd = Date.parse(d.discountEndIso);
        endIso = Number.isNaN(parsedEnd)
          ? new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString()
          : new Date(parsedEnd).toISOString();
      } else {
        endIso = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
      }
    } else {
      startIso = null;
      endIso = null;
    }

    setSavingId(p.id);
    setStatusMsg('');
    try {
      await saveProduct(
        {
          id: p.id,
          barcode: p.barcode,
          nameAr: p.nameAr,
          nameEn: p.nameEn,
          activeIngredient: p.activeIngredient,
          dosageForm: p.dosageForm,
          category: d.category,
          dispensingType: d.dispensingType,
          priceKwd: nextPrice,
          stockQty: nextStock,
          requiresPrescription: d.dispensingType !== 'otc',
          requiresFridge: d.requiresFridge,
          isFavorite: p.isFavorite,
          imageUrl: p.imageUrl,
          expiryDate: p.expiryDate ?? null,
          discountPriceKwd: nextDiscount,
          discountStartIso: startIso,
          discountEndIso: endIso,
        },
        profile.uid,
        false,
      );

      await logActivity(
        profile,
        'product_edit',
        `تعديل سريع للصنف ${p.nameAr}: السعر ${formatKwd(nextPrice)} · المخزون ${nextStock} · ${getDispensingLabelAr(d.dispensingType)} · ${getCategoryLabelAr(d.category)}`,
      ).catch(() => {});

      setSavedId(p.id);
      setTimeout(() => {
        setSavedId((prev) => (prev === p.id ? '' : prev));
      }, 2000);
    } catch (err) {
      setStatusMsg(
        err instanceof Error ? err.message : 'تعذر حفظ تعديل الصنف.',
      );
    } finally {
      setSavingId('');
    }
  }

  async function handleBackfillImages(forceAll = false) {
    const targets = forceAll
      ? products.filter((p) => !p.imageUrl.includes('?v=upload_'))
      : products.filter((p) => isOutdatedOrMockupImage(p.imageUrl));
    if (targets.length === 0) {
      setStatusMsg('جميع الأصناف تحتوي على صور حقيقية محدثة بالفعل.');
      return;
    }
    setBackfilling(true);
    setStatusMsg(
      forceAll
        ? `جاري إعادة تحديث ${targets.length} صنف بالصور الحقيقية من مصادر الأدوية المعتمدة...`
        : `جاري جلب الصور الحقيقية لـ ${targets.length} صنف...`,
    );
    try {
      const found = await backfillMissingProductImages(
        products,
        profile.uid,
        (done, total, foundSoFar) => {
          setStatusMsg(
            `تم فحص ${done} من ${total} صنف — تم تحديث ${foundSoFar} صورة حقيقية...`,
          );
        },
        {
          forceAll,
          onImageAttached: (id, _ref, dataUrl) => {
            onImageUpdated?.(id, dataUrl);
          },
        },
      );
      setStatusMsg(`تم جلب وتحديث ${found} صورة حقيقية ومزامنتها فوراً مع الفريق.`);
    } finally {
      setBackfilling(false);
    }
  }

  const outdatedImageCount = products.filter((p) =>
    isOutdatedOrMockupImage(p.imageUrl),
  ).length;

  const visibleRows = filtered.slice(0, visibleLimit);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            قسم التعديل السريع للأسعار والأصناف
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            عدّل أي سعر أو عرض مؤقت أو كمية أو تصنيف صرف أو تبريد ثلاجة وسيظهر التحديث فوراً عند جميع الموظفين
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {outdatedImageCount > 0 && (
            <button
              type="button"
              disabled={backfilling}
              onClick={() => void handleBackfillImages(false)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-60"
            >
              {backfilling ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ImagePlus className="w-4 h-4 text-emerald-600" />
              )}
              تحديث الصور الناقصة/المؤقتة ({outdatedImageCount})
            </button>
          )}

          <button
            type="button"
            disabled={backfilling || products.length === 0}
            onClick={() => void handleBackfillImages(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-950 text-xs font-bold text-emerald-700 dark:text-emerald-300 cursor-pointer disabled:opacity-60"
          >
            {backfilling ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <RefreshCw className="w-4 h-4" />
            )}
            تحديث جميع الصور للصور الحقيقية
          </button>

          {canAddOrDelete && (
            <button
              type="button"
              onClick={onAddNew}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              إضافة صنف جديد
            </button>
          )}
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setVisibleLimit(50);
            }}
            placeholder="ابحث بالاسم أو الباركود أو المادة الفعالة لتعديل السعر فوراً..."
            className="w-full pr-9 pl-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
          {(
            [
              { key: 'all', label: 'الكل' },
              { key: 'medicines', label: 'أدوية' },
              { key: 'skincare', label: 'العناية بالبشرة' },
              { key: 'vitamins', label: 'فيتامينات' },
              { key: 'other', label: 'أخرى' },
            ] as const
          ).map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => {
                setCatFilter(c.key);
                setVisibleLimit(50);
              }}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer whitespace-nowrap ${
                catFilter === c.key
                  ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      {statusMsg && (
        <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-xs font-semibold text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
          <Sparkles className="w-4 h-4 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}

      {/* Editable Items List */}
      <div className="space-y-3">
        {filtered.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center text-sm text-slate-500">
            لا توجد أصناف مطابقة للبحث الحالي.
          </div>
        ) : (
          <>
            {visibleRows.map((p) => {
              const d = getDraft(p);
              const activeDiscount = getActiveDiscountInfo(p, nowMs);
              const isSaving = savingId === p.id;
              const isSaved = savedId === p.id;

              return (
                <div
                  key={p.id}
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-col xl:flex-row gap-4 items-stretch xl:items-center justify-between"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <ProductImageBox
                      imageUrl={p.imageUrl}
                      resolvedMediaUrl={mediaMap[p.id]}
                      nameAr={p.nameAr}
                      nameEn={p.nameEn}
                      category={p.category}
                      className="w-16 h-16 shrink-0"
                    />
                    <div className="min-w-0">
                      <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                        {p.nameAr}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {p.nameEn} · <span className="font-mono-num">{p.barcode}</span>
                        {p.expiryDate ? ` · الصلاحية: ${p.expiryDate}` : ''}
                      </p>
                      {activeDiscount.hasActiveDiscount && (
                        <p className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 mt-0.5">
                          عرض نشط: {formatKwd(activeDiscount.effectivePrice)} حتى{' '}
                          {activeDiscount.endsAtFormatted}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 items-end">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                        السعر (د.ك)
                      </label>
                      <input
                        type="number"
                        step="0.001"
                        min="0"
                        dir="ltr"
                        value={d.priceKwd}
                        onChange={(e) =>
                          updateDraft(p, { priceKwd: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono-num text-left"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                        سعر العرض
                      </label>
                      <input
                        type="number"
                        step="0.001"
                        min="0"
                        dir="ltr"
                        placeholder="اختياري"
                        value={d.discountPriceKwd}
                        onChange={(e) =>
                          updateDraft(p, { discountPriceKwd: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono-num text-left"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                        انتهاء العرض
                      </label>
                      <input
                        type="datetime-local"
                        dir="ltr"
                        value={d.discountEndIso}
                        onChange={(e) =>
                          updateDraft(p, { discountEndIso: e.target.value })
                        }
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[11px] font-mono-num"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                        الكمية
                      </label>
                      <input
                        type="number"
                        min="0"
                        dir="ltr"
                        value={d.stockQty}
                        onChange={(e) =>
                          updateDraft(p, { stockQty: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono-num text-left"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                        القسم
                      </label>
                      <select
                        value={d.category}
                        onChange={(e) =>
                          updateDraft(p, {
                            category: e.target.value as ProductCategory,
                          })
                        }
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                      >
                        <option value="medicines">أدوية</option>
                        <option value="skincare">العناية بالبشرة</option>
                        <option value="vitamins">فيتامينات</option>
                        <option value="other">أخرى</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                        تصنيف الصرف
                      </label>
                      <select
                        value={d.dispensingType}
                        onChange={(e) =>
                          updateDraft(p, {
                            dispensingType: e.target.value as DispensingType,
                          })
                        }
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                      >
                        <option value="otc">بدون وصفة (OTC)</option>
                        <option value="prescription">يتطلب وصفة</option>
                        <option value="controlled">خاضع للرقابة</option>
                      </select>
                    </div>

                    <div>
                      <button
                        type="button"
                        onClick={() =>
                          updateDraft(p, { requiresFridge: !d.requiresFridge })
                        }
                        className={`w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border text-[11px] font-bold cursor-pointer ${
                          d.requiresFridge
                            ? 'bg-sky-600 border-sky-600 text-white'
                            : 'border-slate-200 dark:border-slate-700 text-slate-500 bg-slate-50 dark:bg-slate-800'
                        }`}
                      >
                        <Snowflake className="w-3.5 h-3.5" />
                        {d.requiresFridge ? 'ثلاجة' : 'عادي'}
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={isSaving}
                      onClick={() => void saveRow(p)}
                      className={`inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                        isSaved
                          ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300'
                          : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                      }`}
                    >
                      {isSaving ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Check className="w-3.5 h-3.5" />
                      )}
                      {isSaved ? 'تم الحفظ' : 'حفظ'}
                    </button>

                    {canAddOrDelete && (
                      <>
                        <button
                          type="button"
                          onClick={() => onEditFull(p)}
                          title="تعديل التفاصيل والصورة"
                          className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>

                        <button
                          type="button"
                          onClick={() => void onDeleteProduct(p)}
                          title="حذف الصنف"
                          className="p-2 rounded-lg border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}

            {filtered.length > visibleLimit && (
              <div className="pt-2 text-center">
                <button
                  type="button"
                  onClick={() => setVisibleLimit((prev) => prev + 50)}
                  className="px-6 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  عرض 50 صنفاً إضافياً ({filtered.length - visibleLimit} متبقي)
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
