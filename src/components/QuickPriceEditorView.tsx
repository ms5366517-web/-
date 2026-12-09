import { useDeferredValue, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  CheckSquare,
  Edit3,
  Eraser,
  ImagePlus,
  Layers,
  Loader2,
  Lock,
  Plus,
  Search,
  Snowflake,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  DispensingType,
  Product,
  ProductCategory,
  StaffPermissions,
  UserProfile,
} from '../types/pharmacy';
import {
  extractUserFriendlyError,
  formatKwd,
  getActiveDiscountInfo,
  getCategoryLabelAr,
  getDispensingLabelAr,
  isFirestoreQuotaError,
  normalizeText,
  resolveDispensingType,
} from '../lib/formatters';
import { FIRESTORE_UPGRADE_URL } from '../lib/firebase';
import {
  BatchDeleteItemInput,
  batchDeleteProducts,
  clearRandomAutoImages,
  isOutdatedOrMockupImage,
  isProductInBundledChunk,
  logActivity,
  lookupAndAttachAutoImage,
  migrateLegacyToBundledChunks,
  saveProduct,
  saveProductCost,
} from '../lib/pharmacyService';
import { ProductImageBox } from './ProductImageBox';

interface QuickPriceEditorViewProps {
  profile: UserProfile;
  effectivePermissions: StaffPermissions;
  products: Product[];
  mediaMap: Record<string, string>;
  costMap: Record<string, number>;
  nowMs: number;
  onQuickPhoto?: (product: Product, file: File) => void | Promise<void>;
  onImageAttached?: (productId: string, dataUrl: string) => void;
  onProductsDeleted?: (deletedIds: string[]) => void;
  onImagesWiped?: () => void;
  onAddNew: () => void;
  onEditFull: (product: Product) => void;
  onDeleteProduct: (product: Product) => Promise<void>;
}

interface RowDraft {
  costPriceKwd: string;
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
  costMap,
  nowMs,
  onQuickPhoto,
  onImageAttached,
  onProductsDeleted,
  onImagesWiped,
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
  const [deletingSingleId, setDeletingSingleId] = useState('');
  const [wipingImages, setWipingImages] = useState(false);
  const [syncingImages, setSyncingImages] = useState(false);
  const [imageSyncProgress, setImageSyncProgress] = useState<{
    done: number;
    total: number;
    found: number;
  } | null>(null);
  const syncImagesAbortRef = useRef(false);
  const bulkDeleteAbortRef = useRef(false);
  const migrateAbortRef = useRef(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorBanner, setErrorBanner] = useState('');
  const [quotaBlocked, setQuotaBlocked] = useState(false);

  // Legacy-to-Bundled cloud migration state
  const [migratingLegacy, setMigratingLegacy] = useState(false);
  const [migrateProgress, setMigrateProgress] = useState<{
    phase: 'packing' | 'cleanup';
    done: number;
    total: number;
  } | null>(null);

  // Bulk selection & batch delete states
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [confirmBulkOpen, setConfirmBulkOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);

  const isOwner = profile.role === 'owner';
  const canEditPrices = isOwner || effectivePermissions.canEditPrices;
  const canManageOffers = isOwner || effectivePermissions.canManageOffers;
  const canAddProducts = isOwner || effectivePermissions.canAddProducts;
  const canDeleteProducts = isOwner || effectivePermissions.canDeleteProducts;
  const canAccessView =
    isOwner ||
    canEditPrices ||
    canAddProducts ||
    canDeleteProducts ||
    canManageOffers ||
    effectivePermissions.canManageExcel;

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

  const legacyProductsCount = useMemo(
    () => products.filter((p) => !isProductInBundledChunk(p.id)).length,
    [products],
  );

  if (!canAccessView) return null;

  const visibleRows = filtered.slice(0, visibleLimit);
  const visibleAllSelected =
    visibleRows.length > 0 && visibleRows.every((p) => selectedIds.has(p.id));
  const filteredAllSelected =
    filtered.length > 0 && filtered.every((p) => selectedIds.has(p.id));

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
      costPriceKwd:
        isOwner && typeof costMap[p.id] === 'number'
          ? String(costMap[p.id])
          : '',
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

  function toggleRowSelection(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectVisible() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (visibleAllSelected) {
        for (const p of visibleRows) next.delete(p.id);
      } else {
        for (const p of visibleRows) next.add(p.id);
      }
      return next;
    });
  }

  function toggleSelectAllFiltered() {
    if (filteredAllSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filtered.map((p) => p.id)));
    }
  }

  async function confirmBulkDelete() {
    if (!canDeleteProducts || selectedIds.size === 0) return;
    const productLookup = new Map<string, Product>();
    for (const p of products) productLookup.set(p.id, p);

    const items: BatchDeleteItemInput[] = Array.from(selectedIds).map((id) => {
      const prod = productLookup.get(id);
      return {
        id,
        imageUrl: prod?.imageUrl,
        hasCost: isOwner ? costMap[id] !== undefined : false,
      };
    });

    bulkDeleteAbortRef.current = false;
    setConfirmBulkOpen(false);
    setBulkDeleting(true);
    setErrorBanner('');
    setQuotaBlocked(false);
    setBulkProgress({ done: 0, total: items.length });
    setStatusMsg(`جاري حذف ${items.length} صنفاً على دفعات سريعة (50 صنفاً في كل دفعة)...`);

    try {
      const deletedCount = await batchDeleteProducts(
        items,
        isOwner,
        (done, total, chunkDeletedIds) => {
          setBulkProgress({ done, total });
          setStatusMsg(`جاري الحذف النهائي من السحابة (${done} / ${total})...`);
          onProductsDeleted?.(chunkDeletedIds);
          setSelectedIds((prev) => {
            const next = new Set(prev);
            for (const delId of chunkDeletedIds) {
              next.delete(delId);
            }
            return next;
          });
        },
        bulkDeleteAbortRef,
      );
      if (deletedCount > 0) {
        await logActivity(
          profile,
          'product_delete',
          `حذف جماعي لـ ${deletedCount} صنف من المخزون`,
        ).catch(() => {});
      }
      if (!bulkDeleteAbortRef.current) {
        setSelectedIds(new Set());
        setStatusMsg(`تم حذف ${deletedCount} صنف من قاعدة البيانات السحابية نهائياً.`);
      } else {
        setStatusMsg(`تم إيقاف الحذف مؤقتاً بعد حذف ${deletedCount} صنف.`);
      }
    } catch (err) {
      setStatusMsg('');
      setQuotaBlocked(isFirestoreQuotaError(err));
      setErrorBanner(
        extractUserFriendlyError(
          err,
          'تعذر إكمال حذف باقي الأصناف حالياً — تم حفظ ما تم حذفه بالفعل، ويمكنك متابعة حذف المتبقي.',
        ),
      );
    } finally {
      setBulkDeleting(false);
      setBulkProgress(null);
    }
  }

  async function handleSingleDeleteRow(p: Product) {
    if (!canDeleteProducts || deletingSingleId) return;
    setDeletingSingleId(p.id);
    setErrorBanner('');
    setQuotaBlocked(false);
    try {
      await onDeleteProduct(p);
      setSelectedIds((prev) => {
        if (!prev.has(p.id)) return prev;
        const next = new Set(prev);
        next.delete(p.id);
        return next;
      });
      setStatusMsg(`تم حذف «${p.nameAr}» نهائياً من قاعدة البيانات.`);
    } catch (err) {
      setQuotaBlocked(isFirestoreQuotaError(err));
      setErrorBanner(extractUserFriendlyError(err, 'تعذر حذف الصنف حالياً.'));
    } finally {
      setDeletingSingleId('');
    }
  }

  async function saveRow(p: Product) {
    const d = getDraft(p);
    const nextPrice = canEditPrices
      ? Math.max(0, parseFloat(d.priceKwd) || 0)
      : p.priceKwd;
    const nextStock = Math.max(0, Math.round(parseFloat(d.stockQty) || 0));

    let nextDiscount = p.discountPriceKwd ?? null;
    let startIso: string | null = p.discountStartIso ?? null;
    let endIso: string | null = p.discountEndIso ?? null;

    if (canManageOffers) {
      const hasDiscount = d.discountPriceKwd.trim() !== '';
      nextDiscount = hasDiscount
        ? Math.max(0, parseFloat(d.discountPriceKwd) || 0)
        : null;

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

      if (isOwner && d.costPriceKwd.trim() !== '') {
        const parsedCost = Math.max(0, parseFloat(d.costPriceKwd) || 0);
        await saveProductCost(p.id, parsedCost, profile.uid);
      }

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
      setErrorBanner(
        extractUserFriendlyError(err, 'تعذر حفظ تعديل الصنف.'),
      );
    } finally {
      setSavingId('');
    }
  }

  async function handleWipeRandomImages() {
    setWipingImages(true);
    setStatusMsg('جاري إزالة الصور التلقائية العشوائية واستبدالها ببطاقات الشكل الصيدلي...');
    try {
      const cleared = await clearRandomAutoImages(products, profile.uid);
      onImagesWiped?.();
      setStatusMsg(
        cleared > 0
          ? `تمت إزالة ${cleared} صورة تلقائية عشوائية؛ يمكنك الآن تصوير العلبة الأصلية مباشرة من أي بطاقة.`
          : 'لا توجد صور تلقائية عشوائية حالياً.',
      );
    } finally {
      setWipingImages(false);
    }
  }

  async function handleSyncRealBoxImages() {
    const targets = products.filter(
      (p) => !p.imageUrl || isOutdatedOrMockupImage(p.imageUrl),
    );
    if (targets.length === 0 || syncingImages) return;

    syncImagesAbortRef.current = false;
    setSyncingImages(true);
    setErrorBanner('');
    setStatusMsg('');
    setImageSyncProgress({ done: 0, total: targets.length, found: 0 });

    let done = 0;
    let found = 0;
    const CONCURRENCY = 3;

    try {
      for (let i = 0; i < targets.length; i += CONCURRENCY) {
        if (syncImagesAbortRef.current) break;
        const slice = targets.slice(i, i + CONCURRENCY);
        await Promise.all(
          slice.map(async (p) => {
            if (syncImagesAbortRef.current) return;
            const attached = await lookupAndAttachAutoImage(
              p.id,
              p.nameEn,
              p.nameAr,
              p.activeIngredient,
              profile.uid,
              { barcode: p.barcode },
            );
            done += 1;
            if (attached) {
              found += 1;
              onImageAttached?.(p.id, attached.dataUrl);
            }
          }),
        );
        setImageSyncProgress({ done, total: targets.length, found });
      }

      const stopped = syncImagesAbortRef.current;
      setStatusMsg(
        stopped
          ? `تم إيقاف المزامنة مؤقتاً: تم إرفاق ${found} صورة علبة حقيقية من أصل ${done} صنف مفحوص.`
          : `اكتملت مزامنة الصور: تم إرفاق ${found} صورة علبة تجارية حقيقية للأصناف المطابقة.`,
      );
    } finally {
      setSyncingImages(false);
      setImageSyncProgress(null);
    }
  }

  async function handleMigrateToBundled() {
    if (legacyProductsCount === 0 || migratingLegacy || bulkDeleting) return;
    migrateAbortRef.current = false;
    setMigratingLegacy(true);
    setErrorBanner('');
    setQuotaBlocked(false);
    setStatusMsg('');
    setMigrateProgress({ phase: 'packing', done: 0, total: legacyProductsCount });

    try {
      const res = await migrateLegacyToBundledChunks(
        products,
        costMap,
        profile.uid,
        isOwner,
        (info) => setMigrateProgress(info),
        migrateAbortRef,
      );
      if (migrateAbortRef.current) {
        setStatusMsg(
          `تم إيقاف التنظيف مؤقتاً: تم ضغط ${res.migrated} صنف في الحزم السحابية وتنظيف ${res.cleanedLegacy} سجل قديم.`,
        );
      } else {
        setStatusMsg(
          `تم تفعيل الحزم السحابية المجمّعة لـ ${res.migrated} صنف بنجاح (توفير ~99% من الحصة اليومية عند القراءة والتعديل والحذف).`,
        );
      }
    } catch (err) {
      setQuotaBlocked(isFirestoreQuotaError(err));
      setErrorBanner(
        extractUserFriendlyError(
          err,
          'تعذر إكمال ضغط الأصناف في الحزم السحابية حالياً — لم يُفقد أي صنف وسيُستكمل تلقائياً عند توفر الحصة.',
        ),
      );
    } finally {
      setMigratingLegacy(false);
      setMigrateProgress(null);
    }
  }

  const randomImageCount = products.filter(
    (p) => p.imageUrl && isOutdatedOrMockupImage(p.imageUrl),
  ).length;
  const missingImagesCount = products.filter(
    (p) => !p.imageUrl || isOutdatedOrMockupImage(p.imageUrl),
  ).length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            قسم التعديل السريع وإدارة المخزون
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {isOwner
              ? 'تحكم كامل بالأسعار وسعر التكلفة (للمدير العام فقط) والمخزون والتحديد الجماعي للحذف'
              : 'عدّل الكميات والبيانات المصرح لك بها، واضغط أيقونة الكاميرا على أي صنف لتصوير علبته مباشرة'}
            {legacyProductsCount === 0 && products.length > 0 && (
              <span className="inline-flex items-center gap-1 mr-2 text-emerald-700 dark:text-emerald-400 font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5" />
                نظام الحزم السحابية المجمّعة مفعّل (200 صنف/حزمة)
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {missingImagesCount > 0 && (canAddProducts || canEditPrices) && (
            <button
              type="button"
              disabled={syncingImages || wipingImages || bulkDeleting}
              onClick={() => void handleSyncRealBoxImages()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 text-xs font-bold text-emerald-800 dark:text-emerald-200 cursor-pointer disabled:opacity-60"
            >
              {syncingImages ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ImagePlus className="w-4 h-4" />
              )}
              تحديث صور العلب الحقيقية ({missingImagesCount})
            </button>
          )}

          {randomImageCount > 0 && (
            <button
              type="button"
              disabled={wipingImages || syncingImages}
              onClick={() => void handleWipeRandomImages()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 text-xs font-bold text-amber-800 dark:text-amber-200 cursor-pointer disabled:opacity-60"
            >
              {wipingImages ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Eraser className="w-4 h-4" />
              )}
              مسح الصور العشوائية ({randomImageCount})
            </button>
          )}

          {canAddProducts && (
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
            placeholder="ابحث بالاسم أو الباركود أو المادة الفعالة..."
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

      {/* Bundled Cloud Storage Migration Banner for Legacy Items */}
      {legacyProductsCount > 0 && canAddProducts && canDeleteProducts && (
        <div className="bg-indigo-50/90 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0">
              <Layers className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-xs font-bold text-indigo-950 dark:text-indigo-100">
                ترقية {legacyProductsCount} صنف إلى نظام الحزم السحابية المجمّعة (توفير 99% من الحصة)
              </h2>
              <p className="text-[11px] text-indigo-700 dark:text-indigo-300 mt-0.5 leading-relaxed">
                يجمع هذا النظام كل 200 صنف في حزمة واحدة لتفادي استهلاك الرصيد اليومي في Firebase وتسريع الحذف والاستيراد والبحث.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={migratingLegacy || bulkDeleting || syncingImages}
            onClick={() => void handleMigrateToBundled()}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer shrink-0 disabled:opacity-60"
          >
            {migratingLegacy ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Layers className="w-4 h-4" />
            )}
            ترقية وحفظ بالحزم السحابية ({legacyProductsCount})
          </button>
        </div>
      )}

      {migrateProgress && (
        <div className="p-3.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-indigo-900 dark:text-indigo-200">
            <span className="inline-flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              {migrateProgress.phase === 'packing'
                ? 'جاري ضغط الأصناف في حزم سحابية مجمّعة (200 صنف/حزمة)...'
                : 'جاري تنظيف السجلات القديمة بعد تأمين الحزم...'}
            </span>
            <div className="flex items-center gap-2">
              <span className="font-mono-num">
                {migrateProgress.done} / {migrateProgress.total}
              </span>
              {migrateProgress.phase === 'cleanup' && (
                <button
                  type="button"
                  onClick={() => {
                    migrateAbortRef.current = true;
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 text-[11px] font-bold text-indigo-800 dark:text-indigo-200 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                  إيقاف
                </button>
              )}
            </div>
          </div>
          <div className="h-2 rounded-full bg-indigo-200/70 dark:bg-indigo-900 overflow-hidden">
            <div
              className="h-full bg-indigo-600 transition-all duration-300"
              style={{
                width: `${Math.min(100, Math.round((migrateProgress.done / Math.max(1, migrateProgress.total)) * 100))}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* Bulk Selection & Batch Delete Action Bar */}
      {canDeleteProducts && filtered.length > 0 && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={toggleSelectVisible}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              {visibleAllSelected ? (
                <CheckSquare className="w-4 h-4 text-emerald-600" />
              ) : (
                <Square className="w-4 h-4 text-slate-400" />
              )}
              {visibleAllSelected ? 'إلغاء تحديد المعروض' : `تحديد المعروض (${visibleRows.length})`}
            </button>

            {filtered.length > visibleRows.length && (
              <button
                type="button"
                onClick={toggleSelectAllFiltered}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                {filteredAllSelected ? 'إلغاء تحديد الكل' : `تحديد كل النتائج (${filtered.length})`}
              </button>
            )}

            {selectedIds.size > 0 && (
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 px-2 cursor-pointer"
              >
                مسح التحديد ({selectedIds.size})
              </button>
            )}
          </div>

          {selectedIds.size > 0 && !bulkDeleting && (
            <button
              type="button"
              onClick={() => setConfirmBulkOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
              حذف المحدد ({selectedIds.size})
            </button>
          )}
        </div>
      )}

      {imageSyncProgress && (
        <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-emerald-900 dark:text-emerald-200">
            <span className="inline-flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              جاري جلب صور العلب التجارية الحقيقية ({imageSyncProgress.found} صورة مرفقة)...
            </span>
            <div className="flex items-center gap-2">
              <span className="font-mono-num">
                {imageSyncProgress.done} / {imageSyncProgress.total}
              </span>
              <button
                type="button"
                onClick={() => {
                  syncImagesAbortRef.current = true;
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 text-[11px] font-bold text-emerald-800 dark:text-emerald-200 cursor-pointer"
              >
                <X className="w-3 h-3" />
                إيقاف
              </button>
            </div>
          </div>
          <div className="h-2 rounded-full bg-emerald-200/70 dark:bg-emerald-900 overflow-hidden">
            <div
              className="h-full bg-emerald-600 transition-all duration-300"
              style={{
                width: `${Math.min(100, Math.round((imageSyncProgress.done / Math.max(1, imageSyncProgress.total)) * 100))}%`,
              }}
            />
          </div>
        </div>
      )}

      {bulkProgress && (
        <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-rose-800 dark:text-rose-200">
            <span className="inline-flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              جاري حذف الأصناف المحددة من السحابة...
            </span>
            <div className="flex items-center gap-2">
              <span className="font-mono-num">
                {bulkProgress.done} / {bulkProgress.total}
              </span>
              <button
                type="button"
                onClick={() => {
                  bulkDeleteAbortRef.current = true;
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-900 text-[11px] font-bold text-rose-700 dark:text-rose-300 cursor-pointer"
              >
                <X className="w-3 h-3" />
                إيقاف
              </button>
            </div>
          </div>
          <div className="h-2 rounded-full bg-rose-200/70 dark:bg-rose-900 overflow-hidden">
            <div
              className="h-full bg-rose-600 transition-all duration-300"
              style={{
                width: `${Math.min(100, Math.round((bulkProgress.done / Math.max(1, bulkProgress.total)) * 100))}%`,
              }}
            />
          </div>
        </div>
      )}

      {errorBanner && (
        <div className="p-3.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-700 dark:text-rose-300 space-y-2">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorBanner}</span>
          </div>
          {quotaBlocked && (
            <div className="pr-6">
              <a
                href={FIRESTORE_UPGRADE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold"
              >
                فتح إعدادات ترقية حصة قاعدة البيانات في Firebase
              </a>
            </div>
          )}
        </div>
      )}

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
              const isSelected = selectedIds.has(p.id);

              return (
                <div
                  key={p.id}
                  className={`bg-white dark:bg-slate-900 border rounded-xl p-4 flex flex-col xl:flex-row gap-4 items-stretch xl:items-center justify-between transition-colors ${
                    isSelected
                      ? 'border-rose-400 dark:border-rose-700 bg-rose-50/20 dark:bg-rose-950/10'
                      : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    {canDeleteProducts && (
                      <button
                        type="button"
                        onClick={() => toggleRowSelection(p.id)}
                        aria-label={`تحديد ${p.nameAr}`}
                        className="p-1 text-slate-500 hover:text-emerald-600 cursor-pointer shrink-0"
                      >
                        {isSelected ? (
                          <CheckSquare className="w-5 h-5 text-rose-600" />
                        ) : (
                          <Square className="w-5 h-5 text-slate-400" />
                        )}
                      </button>
                    )}

                    <ProductImageBox
                      imageUrl={p.imageUrl}
                      resolvedMediaUrl={mediaMap[p.id]}
                      nameAr={p.nameAr}
                      nameEn={p.nameEn}
                      category={p.category}
                      dosageForm={p.dosageForm}
                      onQuickPhoto={
                        onQuickPhoto ? (file) => onQuickPhoto(p, file) : undefined
                      }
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

                  <div
                    className={`grid grid-cols-2 sm:grid-cols-4 ${
                      isOwner ? 'lg:grid-cols-8' : 'lg:grid-cols-7'
                    } gap-2 items-end`}
                  >
                    {isOwner && (
                      <div>
                        <label className="flex items-center gap-1 text-[11px] font-semibold text-amber-700 dark:text-amber-300 mb-1 whitespace-nowrap">
                          <Lock className="w-3 h-3 shrink-0" />
                          التكلفة (د.ك)
                        </label>
                        <input
                          type="number"
                          step="0.001"
                          min="0"
                          dir="ltr"
                          placeholder="—"
                          value={d.costPriceKwd}
                          onChange={(e) =>
                            updateDraft(p, { costPriceKwd: e.target.value })
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50/40 dark:bg-amber-950/20 text-xs font-mono-num text-left"
                        />
                      </div>
                    )}

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                        سعر البيع (د.ك)
                      </label>
                      <input
                        type="number"
                        step="0.001"
                        min="0"
                        dir="ltr"
                        disabled={!canEditPrices}
                        value={d.priceKwd}
                        onChange={(e) =>
                          updateDraft(p, { priceKwd: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 disabled:opacity-60 text-xs font-mono-num text-left"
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
                        disabled={!canManageOffers}
                        placeholder={canManageOffers ? 'اختياري' : 'مقفل'}
                        value={d.discountPriceKwd}
                        onChange={(e) =>
                          updateDraft(p, { discountPriceKwd: e.target.value })
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 disabled:opacity-60 text-xs font-mono-num text-left"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                        انتهاء العرض
                      </label>
                      <input
                        type="datetime-local"
                        dir="ltr"
                        disabled={!canManageOffers}
                        value={d.discountEndIso}
                        onChange={(e) =>
                          updateDraft(p, { discountEndIso: e.target.value })
                        }
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 disabled:opacity-60 text-[11px] font-mono-num"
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

                    {(canAddProducts || canEditPrices) && (
                      <button
                        type="button"
                        onClick={() => onEditFull(p)}
                        title="تعديل التفاصيل والصورة"
                        className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                    )}

                    {canDeleteProducts && (
                      <button
                        type="button"
                        disabled={deletingSingleId === p.id || bulkDeleting}
                        onClick={() => void handleSingleDeleteRow(p)}
                        title="حذف الصنف"
                        className="p-2 rounded-lg border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer disabled:opacity-50"
                      >
                        {deletingSingleId === p.id ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Trash2 className="w-4 h-4" />
                        )}
                      </button>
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

      {/* In-App Bulk Delete Confirmation Modal (Zero window.confirm) */}
      {confirmBulkOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[2px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-5 space-y-4 shadow-xl">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-100 dark:bg-rose-950 text-rose-600 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  تأكيد حذف {selectedIds.size} صنف من المخزون
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  سيتم حذف جميع الأصناف المحددة وصورها من قاعدة البيانات السحابية نهائياً ولا يمكن التراجع عن هذا الإجراء.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={bulkDeleting}
                onClick={() => setConfirmBulkOpen(false)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={bulkDeleting}
                onClick={() => void confirmBulkDelete()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-60"
              >
                {bulkDeleting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                تأكيد الحذف النهائي ({selectedIds.size})
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
