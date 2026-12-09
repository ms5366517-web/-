import {
  collection,
  deleteDoc,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  Unsubscribe,
} from 'firebase/firestore';
import {
  auth,
  db,
  getFirestoreRestConfig,
  handleFirestoreError,
  OperationType,
} from './firebase';
import {
  ActivityActionType,
  ActivityLog,
  AppNotification,
  DEFAULT_PHARMACY_SETTINGS,
  DEFAULT_STAFF_PERMISSIONS,
  DispensingType,
  OrderLineItem,
  OrderStatus,
  PharmacyOrder,
  PharmacySettings,
  Product,
  ProductCategory,
  ProductMedia,
  StaffInvite,
  StaffPermissions,
  UserProfile,
  UserRole,
} from '../types/pharmacy';
import {
  compressImageFile,
  getActiveDiscountInfo,
  normalizeText,
  resolveDispensingType,
  sanitizeDocId,
  withTimeout,
} from './formatters';
import { INITIAL_PHARMACY_CATALOG } from '../data/seedCatalog';

export const CATALOG_CHUNK_CAPACITY = 200;
export const COST_CHUNK_CAPACITY = 1500;

interface CompactChunkProduct {
  id: string;
  barcode: string;
  nameAr: string;
  nameEn: string;
  activeIngredient: string;
  dosageForm: string;
  category: ProductCategory;
  dispensingType: DispensingType;
  priceKwd: number;
  stockQty: number;
  requiresPrescription: boolean;
  requiresFridge: boolean;
  isFavorite: boolean;
  imageUrl: string;
  expiryDate: string | null;
  discountPriceKwd: number | null;
  discountStartIso: string | null;
  discountEndIso: string | null;
  updatedBy: string;
  createdAtMs: number;
  updatedAtMs: number;
}

const mediaMemoryCache = new Map<string, string>();
const mediaVersionCache = new Map<string, string>();

// Module-level bundled cloud & legacy registries for O(1) lookup and 99% quota savings
const catalogChunkDocs = new Map<
  string,
  { chunkId: string; items: Record<string, CompactChunkProduct> }
>();
const productToChunkId = new Map<string, string>();
const legacyProductDocs = new Map<string, Product>();
const legacyProductIdSet = new Set<string>();
const cachedMergedProducts = new Map<string, Product>();

const costChunkDocs = new Map<
  string,
  { chunkId: string; costs: Record<string, number> }
>();
const costToChunkId = new Map<string, string>();
const legacyCostDocs = new Map<string, number>();
const legacyCostIdSet = new Set<string>();

let catalogRegistryHydrated = false;
let costRegistryHydrated = false;
let chunkIdSeq = 0;

function nextChunkDocId(prefix: 'chunk' | 'cost'): string {
  chunkIdSeq = (chunkIdSeq + 1) % 10000;
  return sanitizeDocId(`${prefix}_${Date.now()}_${chunkIdSeq}`);
}

function compactToProduct(raw: CompactChunkProduct): Product {
  const dispensing = resolveDispensingType({
    dispensingType: raw.dispensingType,
    requiresPrescription: raw.requiresPrescription,
  });
  const now = Date.now();
  return {
    id: raw.id,
    barcode: raw.barcode || raw.id,
    nameAr: raw.nameAr || raw.nameEn || 'صنف صيدلاني',
    nameEn: raw.nameEn || raw.nameAr || 'Pharmacy Item',
    activeIngredient: raw.activeIngredient || 'غير محدد',
    dosageForm: raw.dosageForm || 'أقراص',
    category: raw.category || 'medicines',
    dispensingType: dispensing,
    priceKwd: Number(raw.priceKwd) || 0,
    stockQty: Math.max(0, Math.round(Number(raw.stockQty) || 0)),
    requiresPrescription: dispensing !== 'otc',
    requiresFridge: Boolean(raw.requiresFridge),
    isFavorite: Boolean(raw.isFavorite),
    imageUrl: raw.imageUrl || '',
    expiryDate: raw.expiryDate ?? null,
    discountPriceKwd:
      typeof raw.discountPriceKwd === 'number' && Number.isFinite(raw.discountPriceKwd)
        ? raw.discountPriceKwd
        : null,
    discountStartIso: raw.discountStartIso ?? null,
    discountEndIso: raw.discountEndIso ?? null,
    updatedBy: raw.updatedBy || '',
    createdAt: Timestamp.fromMillis(
      typeof raw.createdAtMs === 'number' && raw.createdAtMs > 0 ? raw.createdAtMs : now,
    ),
    updatedAt: Timestamp.fromMillis(
      typeof raw.updatedAtMs === 'number' && raw.updatedAtMs > 0 ? raw.updatedAtMs : now,
    ),
  };
}

function productToCompact(p: Product, uid: string): CompactChunkProduct {
  const cleanId = sanitizeDocId(p.id);
  const dispensing = resolveDispensingType(p);
  const now = Date.now();
  const createdMs = p.createdAt?.toMillis?.() || now;
  const updatedMs = now;
  return {
    id: cleanId,
    barcode: (p.barcode || cleanId).trim().slice(0, 64) || cleanId.slice(0, 64),
    nameAr: (p.nameAr || p.nameEn || 'صنف صيدلاني').trim().slice(0, 160) || 'صنف صيدلاني',
    nameEn: (p.nameEn || p.nameAr || 'Pharmacy Item').trim().slice(0, 160) || 'Pharmacy Item',
    activeIngredient: (p.activeIngredient || 'غير محدد').trim().slice(0, 160) || 'غير محدد',
    dosageForm: (p.dosageForm || 'أقراص').trim().slice(0, 80) || 'أقراص',
    category: p.category || 'medicines',
    dispensingType: dispensing,
    priceKwd: Math.min(100000, Math.max(0, Number(p.priceKwd) || 0)),
    stockQty: Math.min(1000000, Math.max(0, Math.round(Number(p.stockQty) || 0))),
    requiresPrescription: dispensing !== 'otc',
    requiresFridge: Boolean(p.requiresFridge),
    isFavorite: Boolean(p.isFavorite),
    imageUrl:
      p.imageUrl && !isOutdatedOrMockupImage(p.imageUrl)
        ? p.imageUrl.trim().slice(0, 500)
        : '',
    expiryDate: p.expiryDate ? String(p.expiryDate).trim().slice(0, 40) : null,
    discountPriceKwd:
      typeof p.discountPriceKwd === 'number' && Number.isFinite(p.discountPriceKwd)
        ? Math.min(100000, Math.max(0, p.discountPriceKwd))
        : null,
    discountStartIso: p.discountStartIso ?? null,
    discountEndIso: p.discountEndIso ?? null,
    updatedBy: uid || p.updatedBy || '',
    createdAtMs: createdMs,
    updatedAtMs: updatedMs,
  };
}

function getChunkIdForProduct(productId: string): string | undefined {
  return productToChunkId.get(productId) || productToChunkId.get(sanitizeDocId(productId));
}

export function isProductInBundledChunk(productId: string): boolean {
  return Boolean(getChunkIdForProduct(productId));
}

function rebuildProductToChunkIndex(): void {
  productToChunkId.clear();
  for (const [chunkId, chunk] of catalogChunkDocs.entries()) {
    for (const itemId of Object.keys(chunk.items)) {
      productToChunkId.set(itemId, chunkId);
    }
  }
}

function rebuildCostToChunkIndex(): void {
  costToChunkId.clear();
  for (const [chunkId, chunk] of costChunkDocs.entries()) {
    for (const itemId of Object.keys(chunk.costs)) {
      costToChunkId.set(itemId, chunkId);
    }
  }
}

function buildMergedProductList(): Product[] {
  const merged = new Map<string, Product>();
  for (const [id, prod] of legacyProductDocs.entries()) {
    merged.set(id, prod);
  }
  for (const chunk of catalogChunkDocs.values()) {
    for (const [itemId, compact] of Object.entries(chunk.items)) {
      const prod = compactToProduct({ ...compact, id: compact.id || itemId });
      merged.set(prod.id, prod);
    }
  }
  cachedMergedProducts.clear();
  for (const [id, p] of merged.entries()) {
    cachedMergedProducts.set(id, p);
  }
  const arr = Array.from(merged.values());
  arr.sort((a, b) => (a.nameAr < b.nameAr ? -1 : a.nameAr > b.nameAr ? 1 : 0));
  return arr;
}

function buildMergedCostMap(): Record<string, number> {
  const next: Record<string, number> = {};
  for (const [id, val] of legacyCostDocs.entries()) {
    next[id] = val;
  }
  for (const chunk of costChunkDocs.values()) {
    for (const [id, val] of Object.entries(chunk.costs)) {
      if (typeof val === 'number' && Number.isFinite(val)) {
        next[id] = val;
      }
    }
  }
  return next;
}

async function hydrateCatalogRegistryIfNeeded(): Promise<void> {
  if (catalogRegistryHydrated) return;
  const snap = await withTimeout(
    getDocs(query(collection(db, 'catalog_chunks'), limit(150))),
    10000,
  );
  catalogChunkDocs.clear();
  for (const d of snap.docs) {
    const data = d.data() as { chunkId?: string; items?: Record<string, CompactChunkProduct> };
    catalogChunkDocs.set(d.id, {
      chunkId: data.chunkId || d.id,
      items: data.items ? { ...data.items } : {},
    });
  }
  rebuildProductToChunkIndex();
  catalogRegistryHydrated = true;
}

async function hydrateCostRegistryIfNeeded(): Promise<void> {
  if (costRegistryHydrated) return;
  const snap = await withTimeout(
    getDocs(query(collection(db, 'cost_chunks'), limit(30))),
    10000,
  );
  costChunkDocs.clear();
  for (const d of snap.docs) {
    const data = d.data() as { chunkId?: string; costs?: Record<string, number> };
    costChunkDocs.set(d.id, {
      chunkId: data.chunkId || d.id,
      costs: data.costs ? { ...data.costs } : {},
    });
  }
  rebuildCostToChunkIndex();
  costRegistryHydrated = true;
}

async function upsertIntoCatalogChunks(
  items: CompactChunkProduct[],
  uid: string,
  onChunkProgress?: (processed: number, total: number) => void,
): Promise<void> {
  if (items.length === 0) return;
  await hydrateCatalogRegistryIfNeeded();

  // Deduplicate incoming items by cleanId
  const deduped = new Map<string, CompactChunkProduct>();
  for (const raw of items) {
    const cleanId = sanitizeDocId(raw.id);
    deduped.set(cleanId, { ...raw, id: cleanId });
  }
  const uniqueItems = Array.from(deduped.values());

  const existingChunkIds = new Set<string>(catalogChunkDocs.keys());
  const workingChunks = new Map<string, Record<string, CompactChunkProduct>>();
  for (const [cid, cdata] of catalogChunkDocs.entries()) {
    workingChunks.set(cid, { ...cdata.items });
  }
  const localIndex = new Map<string, string>(productToChunkId);
  const dirtyChunkIds = new Set<string>();
  const chunkItemDelta = new Map<string, number>();

  for (const item of uniqueItems) {
    let targetChunkId = localIndex.get(item.id);
    if (!targetChunkId || !workingChunks.has(targetChunkId)) {
      // Look for an existing non-full chunk
      targetChunkId = undefined;
      for (const [cid, cmap] of workingChunks.entries()) {
        if (Object.keys(cmap).length < CATALOG_CHUNK_CAPACITY) {
          targetChunkId = cid;
          break;
        }
      }
      if (!targetChunkId) {
        targetChunkId = nextChunkDocId('chunk');
        workingChunks.set(targetChunkId, {});
      }
    }

    const chunkMap = workingChunks.get(targetChunkId)!;
    const prevItem = chunkMap[item.id];
    chunkMap[item.id] = {
      ...item,
      createdAtMs: prevItem?.createdAtMs || item.createdAtMs || Date.now(),
      updatedAtMs: Date.now(),
      updatedBy: uid,
    };
    localIndex.set(item.id, targetChunkId);
    dirtyChunkIds.add(targetChunkId);
    chunkItemDelta.set(targetChunkId, (chunkItemDelta.get(targetChunkId) || 0) + 1);
  }

  const dirtyList = Array.from(dirtyChunkIds);
  const DOCS_PER_BATCH = 8;
  let processedItems = 0;

  for (let i = 0; i < dirtyList.length; i += DOCS_PER_BATCH) {
    const slice = dirtyList.slice(i, i + DOCS_PER_BATCH);
    const buildChunkBatch = () => {
      const batch = writeBatch(db);
      for (const chunkId of slice) {
        const itemsMap = workingChunks.get(chunkId)!;
        const count = Object.keys(itemsMap).length;
        const ref = doc(db, 'catalog_chunks', chunkId);
        if (existingChunkIds.has(chunkId)) {
          batch.update(ref, {
            items: itemsMap,
            itemCount: count,
            updatedBy: uid,
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.set(ref, {
            chunkId,
            items: itemsMap,
            itemCount: count,
            updatedBy: uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }
      return batch;
    };

    try {
      await withTimeout(
        buildChunkBatch().commit(),
        20000,
        'انتهت مهلة حفظ حزمة الأصناف السحابية (أو تم بلوغ الحد اليومي لعمليات الكتابة في Firebase).',
      );
    } catch (firstErr) {
      const msg = firstErr instanceof Error ? firstErr.message : '';
      if (msg.includes('انتهت مهلة') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429')) {
        throw firstErr;
      }
      await new Promise((r) => setTimeout(r, 450));
      await withTimeout(
        buildChunkBatch().commit(),
        20000,
        'انتهت مهلة حفظ حزمة الأصناف السحابية، يرجى المحاولة مرة أخرى.',
      );
    }

    // Persist committed chunk state into local registries
    for (const chunkId of slice) {
      catalogChunkDocs.set(chunkId, {
        chunkId,
        items: workingChunks.get(chunkId)!,
      });
      existingChunkIds.add(chunkId);
      processedItems += chunkItemDelta.get(chunkId) || 0;
    }
    rebuildProductToChunkIndex();
    onChunkProgress?.(Math.min(processedItems, uniqueItems.length), uniqueItems.length);
  }
}

async function upsertIntoCostChunks(
  entries: Array<{ id: string; costPriceKwd: number }>,
  uid: string,
): Promise<void> {
  if (entries.length === 0) return;
  await hydrateCostRegistryIfNeeded();

  const deduped = new Map<string, number>();
  for (const e of entries) {
    const cleanId = sanitizeDocId(e.id);
    if (typeof e.costPriceKwd === 'number' && Number.isFinite(e.costPriceKwd) && e.costPriceKwd >= 0) {
      deduped.set(cleanId, Math.min(100000, Math.max(0, e.costPriceKwd)));
    }
  }
  if (deduped.size === 0) return;

  const existingChunkIds = new Set<string>(costChunkDocs.keys());
  const workingChunks = new Map<string, Record<string, number>>();
  for (const [cid, cdata] of costChunkDocs.entries()) {
    workingChunks.set(cid, { ...cdata.costs });
  }
  const localIndex = new Map<string, string>(costToChunkId);
  const dirtyChunkIds = new Set<string>();

  for (const [cleanId, costVal] of deduped.entries()) {
    let targetChunkId = localIndex.get(cleanId);
    if (!targetChunkId || !workingChunks.has(targetChunkId)) {
      targetChunkId = undefined;
      for (const [cid, cmap] of workingChunks.entries()) {
        if (Object.keys(cmap).length < COST_CHUNK_CAPACITY) {
          targetChunkId = cid;
          break;
        }
      }
      if (!targetChunkId) {
        targetChunkId = nextChunkDocId('cost');
        workingChunks.set(targetChunkId, {});
      }
    }

    workingChunks.get(targetChunkId)![cleanId] = costVal;
    localIndex.set(cleanId, targetChunkId);
    dirtyChunkIds.add(targetChunkId);
  }

  const dirtyList = Array.from(dirtyChunkIds);
  const DOCS_PER_BATCH = 8;
  for (let i = 0; i < dirtyList.length; i += DOCS_PER_BATCH) {
    const slice = dirtyList.slice(i, i + DOCS_PER_BATCH);
    const batch = writeBatch(db);
    for (const chunkId of slice) {
      const costsMap = workingChunks.get(chunkId)!;
      const count = Object.keys(costsMap).length;
      const ref = doc(db, 'cost_chunks', chunkId);
      if (existingChunkIds.has(chunkId)) {
        batch.update(ref, {
          costs: costsMap,
          itemCount: count,
          updatedBy: uid,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(ref, {
          chunkId,
          costs: costsMap,
          itemCount: count,
          updatedBy: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }
    await withTimeout(
      batch.commit(),
      25000,
      'انتهت مهلة حفظ حزمة أسعار التكلفة في السحابة.',
    );

    for (const chunkId of slice) {
      costChunkDocs.set(chunkId, {
        chunkId,
        costs: workingChunks.get(chunkId)!,
      });
      existingChunkIds.add(chunkId);
    }
    rebuildCostToChunkIndex();
  }
}

export function isValidRealBoxImage(imageUrl: string): boolean {
  const trimmed = (imageUrl || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/src/assets/')) return false;
  if (
    trimmed.startsWith('data:image/jpeg') ||
    trimmed.startsWith('data:image/jpg') ||
    trimmed.startsWith('data:image/png') ||
    trimmed.startsWith('data:image/webp')
  ) {
    return true;
  }
  if (trimmed.startsWith('media:')) {
    return trimmed.includes('?v=upload_') || trimmed.includes('?v=box_');
  }
  return trimmed.startsWith('https://') || trimmed.startsWith('http://');
}

export function isOutdatedOrMockupImage(imageUrl: string): boolean {
  return !isValidRealBoxImage(imageUrl);
}

export function clearLocalMediaCache(): void {
  mediaMemoryCache.clear();
  mediaVersionCache.clear();
}

export function subscribeProducts(
  onData: (products: Product[]) => void,
): Unsubscribe {
  let chunksReady = false;
  let legacyReady = false;

  const emitIfReady = () => {
    if (!chunksReady || !legacyReady) return;
    onData(buildMergedProductList());
  };

  const chunksQuery = query(collection(db, 'catalog_chunks'), limit(150));
  const unsubChunks = onSnapshot(
    chunksQuery,
    (snapshot) => {
      catalogChunkDocs.clear();
      for (const d of snapshot.docs) {
        const data = d.data() as {
          chunkId?: string;
          items?: Record<string, CompactChunkProduct>;
        };
        catalogChunkDocs.set(d.id, {
          chunkId: data.chunkId || d.id,
          items: data.items ? { ...data.items } : {},
        });
      }
      rebuildProductToChunkIndex();
      catalogRegistryHydrated = true;
      chunksReady = true;
      emitIfReady();
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'catalog_chunks');
    },
  );

  const legacyQuery = query(
    collection(db, 'products'),
    orderBy('nameAr'),
    limit(8000),
  );
  const unsubLegacy = onSnapshot(
    legacyQuery,
    (snapshot) => {
      legacyProductDocs.clear();
      legacyProductIdSet.clear();
      for (const d of snapshot.docs) {
        const raw = d.data() as Omit<Product, 'id'>;
        legacyProductIdSet.add(d.id);
        legacyProductDocs.set(d.id, {
          ...raw,
          id: d.id,
          dispensingType: resolveDispensingType(raw),
        });
      }
      legacyReady = true;
      emitIfReady();
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'products');
    },
  );

  return () => {
    unsubChunks();
    unsubLegacy();
  };
}

export function subscribeProductCosts(
  onData: (costMap: Record<string, number>) => void,
): Unsubscribe {
  let chunksReady = false;
  let legacyReady = false;

  const emitIfReady = () => {
    if (!chunksReady || !legacyReady) return;
    onData(buildMergedCostMap());
  };

  const chunksQuery = query(collection(db, 'cost_chunks'), limit(30));
  const unsubChunks = onSnapshot(
    chunksQuery,
    (snapshot) => {
      costChunkDocs.clear();
      for (const d of snapshot.docs) {
        const data = d.data() as { chunkId?: string; costs?: Record<string, number> };
        costChunkDocs.set(d.id, {
          chunkId: data.chunkId || d.id,
          costs: data.costs ? { ...data.costs } : {},
        });
      }
      rebuildCostToChunkIndex();
      costRegistryHydrated = true;
      chunksReady = true;
      emitIfReady();
    },
    () => {
      chunksReady = true;
      emitIfReady();
    },
  );

  const legacyQuery = query(collection(db, 'product_costs'), limit(3500));
  const unsubLegacy = onSnapshot(
    legacyQuery,
    (snapshot) => {
      legacyCostDocs.clear();
      legacyCostIdSet.clear();
      for (const d of snapshot.docs) {
        const data = d.data() as { costPriceKwd?: number };
        legacyCostIdSet.add(d.id);
        if (typeof data.costPriceKwd === 'number' && Number.isFinite(data.costPriceKwd)) {
          legacyCostDocs.set(d.id, data.costPriceKwd);
        }
      }
      legacyReady = true;
      emitIfReady();
    },
    () => {
      legacyReady = true;
      emitIfReady();
    },
  );

  return () => {
    unsubChunks();
    unsubLegacy();
  };
}

export async function saveProductCost(
  productId: string,
  costPriceKwd: number,
  uid: string,
): Promise<void> {
  const cleanId = sanitizeDocId(productId);
  const path = `cost_chunks/${cleanId}`;
  const safeCost = Math.min(100000, Math.max(0, Number(costPriceKwd) || 0));
  try {
    await upsertIntoCostChunks([{ id: cleanId, costPriceKwd: safeCost }], uid);
    if (legacyCostIdSet.has(cleanId)) {
      await firestoreRestCommitDeletes([`product_costs/${cleanId}`]).catch(() => {});
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function loadProductMediaMap(
  mediaItems: Array<string | { id: string; ref: string }>,
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const toFetchSet = new Set<string>();
  const refById = new Map<string, string>();

  for (const item of mediaItems) {
    const id = typeof item === 'string' ? item : item.id;
    const ref = typeof item === 'string' ? `media:${item}` : item.ref;
    if (!ref || isOutdatedOrMockupImage(ref)) continue;

    const mediaDocId = ref.startsWith('media:')
      ? ref.slice('media:'.length).split('?')[0] || id
      : id;

    refById.set(mediaDocId, ref);
    const cached = mediaMemoryCache.get(mediaDocId);
    const cachedVer = mediaVersionCache.get(mediaDocId);
    if (cached && cachedVer === ref) {
      result[id] = cached;
    } else {
      toFetchSet.add(mediaDocId);
    }
  }

  const toFetch = Array.from(toFetchSet);
  if (toFetch.length === 0) return result;

  const path = 'product_media';
  try {
    const CHUNK = 30;
    for (let i = 0; i < toFetch.length; i += CHUNK) {
      const chunk = toFetch.slice(i, i + CHUNK);
      const q = query(
        collection(db, path),
        where(documentId(), 'in', chunk),
      );
      const snap = await withTimeout(getDocs(q), 8000);
      for (const d of snap.docs) {
        const data = d.data() as ProductMedia;
        if (data.dataUrl) {
          mediaMemoryCache.set(d.id, data.dataUrl);
          mediaVersionCache.set(d.id, refById.get(d.id) || `media:${d.id}`);
          result[d.id] = data.dataUrl;
        }
      }
    }
  } catch {
    // Non-fatal: missing image falls back cleanly to dosage-form card
  }
  return result;
}

export async function saveProductMedia(
  productId: string,
  dataUrl: string,
  mimeType: string,
  source: 'upload' | 'auto' | 'asset',
  uid: string,
  versionRef?: string,
): Promise<void> {
  const cleanId = sanitizeDocId(productId);
  let safeDataUrl = dataUrl;
  let safeMime = mimeType;

  if (safeDataUrl.length > 148_000) {
    try {
      const blob = await (await fetch(safeDataUrl)).blob();
      const compressed = await compressImageFile(blob, 360, 0.72);
      safeDataUrl = compressed.dataUrl;
      safeMime = compressed.mimeType;
    } catch {
      // Fallback handled below
    }
  }
  if (safeDataUrl.length > 150_000) {
    throw new Error('حجم الصورة كبير جداً، يرجى اختيار صورة أصغر.');
  }

  const path = `product_media/${cleanId}`;
  try {
    await setDoc(doc(db, 'product_media', cleanId), {
      productId: cleanId,
      dataUrl: safeDataUrl,
      mimeType: safeMime.slice(0, 40),
      source,
      updatedBy: uid,
      updatedAt: serverTimestamp(),
    });
    mediaMemoryCache.set(cleanId, safeDataUrl);
    if (versionRef) {
      mediaVersionCache.set(cleanId, versionRef);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteProductMedia(productId: string): Promise<void> {
  const cleanId = sanitizeDocId(productId);
  mediaMemoryCache.delete(cleanId);
  mediaVersionCache.delete(cleanId);
  const path = `product_media/${cleanId}`;
  try {
    await deleteDoc(doc(db, 'product_media', cleanId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

async function updateSingleFieldInChunkOrLegacy(
  productId: string,
  patch: Partial<CompactChunkProduct>,
  uid: string,
): Promise<void> {
  const cleanId = sanitizeDocId(productId);
  const chunkId = getChunkIdForProduct(productId);

  if (chunkId && catalogChunkDocs.has(chunkId)) {
    const chunk = catalogChunkDocs.get(chunkId)!;
    const itemKey = chunk.items[productId] ? productId : cleanId;
    const existingItem = chunk.items[itemKey];
    if (existingItem) {
      const nextItems: Record<string, CompactChunkProduct> = {
        ...chunk.items,
        [itemKey]: {
          ...existingItem,
          ...patch,
          updatedBy: uid,
          updatedAtMs: Date.now(),
        },
      };
      await withTimeout(
        updateDoc(doc(db, 'catalog_chunks', chunkId), {
          items: nextItems,
          itemCount: Object.keys(nextItems).length,
          updatedBy: uid,
          updatedAt: serverTimestamp(),
        }),
        15000,
      );
      catalogChunkDocs.set(chunkId, { chunkId, items: nextItems });
      return;
    }
  }

  await withTimeout(
    updateDoc(doc(db, 'products', productId), {
      ...patch,
      updatedBy: uid,
      updatedAt: serverTimestamp(),
    }),
    15000,
  );
}

export async function saveProductQuickPhoto(
  productId: string,
  file: File | Blob,
  uid: string,
): Promise<{ imageUrl: string; dataUrl: string }> {
  const cleanId = sanitizeDocId(productId);
  const compressed = await compressImageFile(file, 360, 0.78);
  const imageUrl = `media:${cleanId}?v=upload_${Date.now()}`;
  await saveProductMedia(
    cleanId,
    compressed.dataUrl,
    compressed.mimeType,
    'upload',
    uid,
    imageUrl,
  );
  await updateSingleFieldInChunkOrLegacy(productId, { imageUrl }, uid);
  return { imageUrl, dataUrl: compressed.dataUrl };
}

export async function lookupAndAttachAutoImage(
  productId: string,
  nameEn: string,
  nameAr: string,
  activeIngredient: string,
  uid: string,
  options?: { barcode?: string; forceRefresh?: boolean },
): Promise<{ imageRef: string; dataUrl: string } | null> {
  try {
    const cleanId = sanitizeDocId(productId);
    const res = await fetch('/api/medicine-image/lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nameEn,
        nameAr,
        activeIngredient,
        barcode: options?.barcode,
        forceRefresh: Boolean(options?.forceRefresh),
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      found?: boolean;
      dataUrl?: string;
      mimeType?: string;
    };
    if (data.found && data.dataUrl) {
      let finalDataUrl = data.dataUrl;
      let finalMime = data.mimeType || 'image/jpeg';
      if (finalDataUrl.length > 148_000) {
        const blob = await (await fetch(finalDataUrl)).blob();
        const compressed = await compressImageFile(blob, 360, 0.76);
        finalDataUrl = compressed.dataUrl;
        finalMime = compressed.mimeType;
      }
      if (finalDataUrl.length > 149_000) return null;

      const imageRef = `media:${cleanId}?v=box_${Date.now()}`;
      await saveProductMedia(
        cleanId,
        finalDataUrl,
        finalMime,
        'auto',
        uid,
        imageRef,
      );
      await updateSingleFieldInChunkOrLegacy(productId, { imageUrl: imageRef }, uid);
      return { imageRef, dataUrl: finalDataUrl };
    }
    return null;
  } catch {
    return null;
  }
}

export interface UpsertProductPayload {
  id?: string;
  barcode: string;
  nameAr: string;
  nameEn: string;
  activeIngredient: string;
  dosageForm: string;
  category: ProductCategory;
  dispensingType?: DispensingType;
  priceKwd: number;
  costPriceKwd?: number | null;
  stockQty: number;
  requiresPrescription: boolean;
  requiresFridge: boolean;
  isFavorite?: boolean;
  imageUrl?: string;
  expiryDate?: string | null;
  customImageData?: { dataUrl: string; mimeType: string } | null;
  removeImage?: boolean;
  discountPriceKwd?: number | null;
  discountStartIso?: string | null;
  discountEndIso?: string | null;
}

export async function saveProduct(
  payload: UpsertProductPayload,
  uid: string,
  autoFetchImageIfEmpty = false,
  saveCostForOwner = false,
  onImageAttached?: (productId: string, imageRef: string, dataUrl: string) => void,
): Promise<string> {
  const rawId = payload.id || `prod_${payload.barcode}_${Date.now()}`;
  const cleanId = sanitizeDocId(rawId);
  const path = `catalog_chunks/${cleanId}`;

  let finalImageUrl = (payload.imageUrl || '').slice(0, 500);
  if (
    finalImageUrl &&
    (finalImageUrl.startsWith('data:') || isOutdatedOrMockupImage(finalImageUrl))
  ) {
    finalImageUrl = '';
  }

  if (payload.removeImage) {
    finalImageUrl = '';
    await deleteProductMedia(cleanId).catch(() => {});
  } else if (payload.customImageData) {
    finalImageUrl = `media:${cleanId}?v=upload_${Date.now()}`;
    await saveProductMedia(
      cleanId,
      payload.customImageData.dataUrl,
      payload.customImageData.mimeType,
      'upload',
      uid,
      finalImageUrl,
    );
  }

  const dispensingType: DispensingType =
    payload.dispensingType ||
    (payload.requiresPrescription ? 'prescription' : 'otc');

  const safeBarcode = (payload.barcode || cleanId).trim().slice(0, 64) || cleanId.slice(0, 64);
  const safeNameAr = (payload.nameAr || payload.nameEn || 'صنف صيدلاني').trim().slice(0, 160);
  const safeNameEn = (payload.nameEn || payload.nameAr || 'Pharmacy Item').trim().slice(0, 160);
  const safeIng = (payload.activeIngredient || 'غير محدد').trim().slice(0, 160) || 'غير محدد';
  const safeForm = (payload.dosageForm || 'أقراص').trim().slice(0, 80) || 'أقراص';
  const prevProd = cachedMergedProducts.get(rawId) || cachedMergedProducts.get(cleanId);
  const now = Date.now();

  const compactItem: CompactChunkProduct = {
    id: cleanId,
    barcode: safeBarcode,
    nameAr: safeNameAr,
    nameEn: safeNameEn,
    activeIngredient: safeIng,
    dosageForm: safeForm,
    category: payload.category,
    dispensingType,
    priceKwd: Math.min(100000, Math.max(0, Number(payload.priceKwd) || 0)),
    stockQty: Math.min(1000000, Math.max(0, Math.round(Number(payload.stockQty) || 0))),
    requiresPrescription: dispensingType !== 'otc',
    requiresFridge: Boolean(payload.requiresFridge),
    isFavorite: Boolean(payload.isFavorite),
    imageUrl: finalImageUrl,
    expiryDate: payload.expiryDate ? payload.expiryDate.trim().slice(0, 40) : null,
    discountPriceKwd:
      typeof payload.discountPriceKwd === 'number' && Number.isFinite(payload.discountPriceKwd)
        ? Math.min(100000, Math.max(0, payload.discountPriceKwd))
        : null,
    discountStartIso: payload.discountStartIso || null,
    discountEndIso: payload.discountEndIso || null,
    updatedBy: uid,
    createdAtMs: prevProd?.createdAt?.toMillis?.() || now,
    updatedAtMs: now,
  };

  try {
    await hydrateCatalogRegistryIfNeeded();
    const hasOpenChunkOrIsBundled =
      isProductInBundledChunk(cleanId) ||
      Array.from(catalogChunkDocs.values()).some(
        (c) => Object.keys(c.items).length < CATALOG_CHUNK_CAPACITY,
      );

    // If updating a legacy item and no bundled chunk exists yet, update legacy doc safely (so price-only staff succeed without chunk create perm)
    if (!hasOpenChunkOrIsBundled && legacyProductIdSet.has(rawId)) {
      await withTimeout(
        updateDoc(doc(db, 'products', rawId), {
          barcode: compactItem.barcode,
          nameAr: compactItem.nameAr,
          nameEn: compactItem.nameEn,
          activeIngredient: compactItem.activeIngredient,
          dosageForm: compactItem.dosageForm,
          category: compactItem.category,
          dispensingType: compactItem.dispensingType,
          priceKwd: compactItem.priceKwd,
          stockQty: compactItem.stockQty,
          requiresPrescription: compactItem.requiresPrescription,
          requiresFridge: compactItem.requiresFridge,
          isFavorite: compactItem.isFavorite,
          imageUrl: compactItem.imageUrl,
          expiryDate: compactItem.expiryDate,
          discountPriceKwd: compactItem.discountPriceKwd,
          discountStartIso: compactItem.discountStartIso,
          discountEndIso: compactItem.discountEndIso,
          updatedBy: uid,
          updatedAt: serverTimestamp(),
        }),
        12000,
      );
    } else {
      await upsertIntoCatalogChunks([compactItem], uid);
      if (legacyProductIdSet.has(rawId)) {
        await firestoreRestCommitDeletes([`products/${rawId}`]).catch(() => {});
      }
    }

    if (
      saveCostForOwner &&
      typeof payload.costPriceKwd === 'number' &&
      Number.isFinite(payload.costPriceKwd)
    ) {
      await saveProductCost(cleanId, payload.costPriceKwd, uid);
    }

    if (
      autoFetchImageIfEmpty &&
      !payload.removeImage &&
      !payload.customImageData &&
      isOutdatedOrMockupImage(finalImageUrl)
    ) {
      void lookupAndAttachAutoImage(
        cleanId,
        compactItem.nameEn,
        compactItem.nameAr,
        compactItem.activeIngredient,
        uid,
        { barcode: compactItem.barcode },
      ).then((res) => {
        if (res) {
          onImageAttached?.(cleanId, res.imageRef, res.dataUrl);
        }
      });
    }

    return cleanId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export interface BatchImportRowInput {
  targetId: string;
  isExisting: boolean;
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
  requiresFridge: boolean;
  isFavorite: boolean;
  imageUrl: string;
  expiryDate: string | null;
  discountPriceKwd?: number | null;
  discountStartIso?: string | null;
  discountEndIso?: string | null;
}

/**
 * Bundled Cloud Importer: Packs 200 items per catalog_chunks doc & 1500 costs per cost_chunks doc,
 * reducing 2,270-item Excel imports from ~4,540 writes down to ~14 Firestore writes!
 */
export async function batchImportProducts(
  rows: BatchImportRowInput[],
  uid: string,
  isOwner: boolean,
  onProgress?: (imported: number, total: number) => void,
): Promise<number> {
  const dedupedMap = new Map<string, BatchImportRowInput>();
  for (const row of rows) {
    const cleanId = sanitizeDocId(row.targetId);
    dedupedMap.set(cleanId, { ...row, targetId: cleanId });
  }
  const uniqueRows = Array.from(dedupedMap.values());
  if (uniqueRows.length === 0) return 0;

  const now = Date.now();
  const compactItems: CompactChunkProduct[] = [];
  const costEntries: Array<{ id: string; costPriceKwd: number }> = [];
  const legacyCleanupPaths: string[] = [];
  const legacyCostCleanupPaths: string[] = [];

  for (const row of uniqueRows) {
    const cleanId = row.targetId;
    const prev = cachedMergedProducts.get(cleanId);
    const safeNameAr =
      (row.nameAr || row.nameEn || 'صنف صيدلاني').trim().slice(0, 160) || 'صنف صيدلاني';
    const safeNameEn =
      (row.nameEn || row.nameAr || 'Pharmacy Item').trim().slice(0, 160) || 'Pharmacy Item';
    const safeBarcode =
      (row.barcode || cleanId).trim().slice(0, 64) || cleanId.slice(0, 64);
    const safeIng =
      (row.activeIngredient || 'غير محدد').trim().slice(0, 160) || 'غير محدد';
    const safeForm =
      (row.dosageForm || 'أقراص').trim().slice(0, 80) || 'أقراص';
    const safeImg = isOutdatedOrMockupImage(row.imageUrl)
      ? ''
      : row.imageUrl.trim().slice(0, 500);

    compactItems.push({
      id: cleanId,
      barcode: safeBarcode,
      nameAr: safeNameAr,
      nameEn: safeNameEn,
      activeIngredient: safeIng,
      dosageForm: safeForm,
      category: row.category,
      dispensingType: row.dispensingType,
      priceKwd: Math.min(100000, Math.max(0, Number(row.priceKwd) || 0)),
      stockQty: Math.min(1000000, Math.max(0, Math.round(Number(row.stockQty) || 0))),
      requiresPrescription: row.dispensingType !== 'otc',
      requiresFridge: Boolean(row.requiresFridge),
      isFavorite: Boolean(row.isFavorite),
      imageUrl: safeImg,
      expiryDate: row.expiryDate ? row.expiryDate.trim().slice(0, 40) : null,
      discountPriceKwd:
        typeof row.discountPriceKwd === 'number' && Number.isFinite(row.discountPriceKwd)
          ? Math.min(100000, Math.max(0, row.discountPriceKwd))
          : null,
      discountStartIso: row.discountStartIso ?? null,
      discountEndIso: row.discountEndIso ?? null,
      updatedBy: uid,
      createdAtMs: prev?.createdAt?.toMillis?.() || now,
      updatedAtMs: now,
    });

    if (legacyProductIdSet.has(cleanId) && !cleanId.includes('/')) {
      legacyCleanupPaths.push(`products/${cleanId}`);
    }

    if (
      isOwner &&
      typeof row.costPriceKwd === 'number' &&
      Number.isFinite(row.costPriceKwd) &&
      row.costPriceKwd >= 0
    ) {
      costEntries.push({
        id: cleanId,
        costPriceKwd: Math.min(100000, Math.max(0, row.costPriceKwd)),
      });
      if (legacyCostIdSet.has(cleanId)) {
        legacyCostCleanupPaths.push(`product_costs/${cleanId}`);
      }
    }
  }

  try {
    await upsertIntoCatalogChunks(compactItems, uid, onProgress);
    if (isOwner && costEntries.length > 0) {
      await upsertIntoCostChunks(costEntries, uid);
    }
    onProgress?.(uniqueRows.length, uniqueRows.length);

    // Best-effort cleanup of replaced legacy single docs in small slices
    for (let i = 0; i < legacyCleanupPaths.length; i += 50) {
      await firestoreRestCommitDeletes(legacyCleanupPaths.slice(i, i + 50)).catch(() => {});
    }
    if (isOwner) {
      for (let i = 0; i < legacyCostCleanupPaths.length; i += 50) {
        await firestoreRestCommitDeletes(legacyCostCleanupPaths.slice(i, i + 50)).catch(() => {});
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'catalog_chunks');
  }

  return uniqueRows.length;
}

export interface BatchDeleteItemInput {
  id: string;
  imageUrl?: string;
  hasCost?: boolean;
}

async function firestoreRestCommitDeletes(docPaths: string[]): Promise<void> {
  if (docPaths.length === 0) return;
  const user = auth.currentUser;
  if (!user) {
    throw new Error('UNAUTHENTICATED: يرجى تسجيل الدخول أولاً.');
  }

  const { projectId, databaseId } = getFirestoreRestConfig();
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents:commit`;
  const body = JSON.stringify({
    writes: docPaths.map((p) => ({
      delete: `projects/${projectId}/databases/${databaseId}/documents/${p}`,
    })),
  });

  const executeRequest = async (forceRefresh: boolean) => {
    const token = await user.getIdToken(forceRefresh);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14000);
    try {
      return await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  let res = await executeRequest(false);
  if (res.status === 401) {
    res = await executeRequest(true);
  }
  if (!res.ok) {
    let status = `HTTP_${res.status}`;
    let message = res.statusText || 'Firestore delete failed';
    try {
      const parsed = (await res.json()) as {
        error?: { status?: string; message?: string };
      };
      if (parsed?.error?.status) status = parsed.error.status;
      if (parsed?.error?.message) message = parsed.error.message;
    } catch {
      // ignore JSON parse error
    }
    throw new Error(`${status}: ${message}`);
  }
}

async function deleteCostsForProductIds(
  productIds: string[],
  isOwner: boolean,
): Promise<void> {
  if (!isOwner || productIds.length === 0) return;
  const uid = auth.currentUser?.uid || '';

  await hydrateCostRegistryIfNeeded().catch(() => {});

  const byCostChunk = new Map<string, string[]>();
  const legacyCostPaths: string[] = [];

  for (const rawId of productIds) {
    const cleanId = sanitizeDocId(rawId);
    const costChunkId = costToChunkId.get(cleanId) || costToChunkId.get(rawId);
    if (costChunkId && costChunkDocs.has(costChunkId)) {
      const list = byCostChunk.get(costChunkId) || [];
      list.push(cleanId);
      byCostChunk.set(costChunkId, list);
    }
    if (legacyCostIdSet.has(cleanId)) {
      legacyCostPaths.push(`product_costs/${cleanId}`);
    } else if (legacyCostIdSet.has(rawId) && !rawId.includes('/')) {
      legacyCostPaths.push(`product_costs/${rawId}`);
    }
  }

  const emptyCostChunkPaths: string[] = [];
  for (const [costChunkId, idsToRemove] of byCostChunk.entries()) {
    const chunk = costChunkDocs.get(costChunkId);
    if (!chunk) continue;
    const nextCosts = { ...chunk.costs };
    for (const id of idsToRemove) {
      delete nextCosts[id];
    }
    const remainingCount = Object.keys(nextCosts).length;
    if (remainingCount === 0) {
      emptyCostChunkPaths.push(`cost_chunks/${costChunkId}`);
      costChunkDocs.delete(costChunkId);
    } else {
      await withTimeout(
        updateDoc(doc(db, 'cost_chunks', costChunkId), {
          costs: nextCosts,
          itemCount: remainingCount,
          updatedBy: uid,
          updatedAt: serverTimestamp(),
        }),
        15000,
      );
      costChunkDocs.set(costChunkId, { chunkId: costChunkId, costs: nextCosts });
    }
  }
  rebuildCostToChunkIndex();

  for (let i = 0; i < emptyCostChunkPaths.length; i += 50) {
    await firestoreRestCommitDeletes(emptyCostChunkPaths.slice(i, i + 50));
  }
  for (let i = 0; i < legacyCostPaths.length; i += 50) {
    await firestoreRestCommitDeletes(legacyCostPaths.slice(i, i + 50)).catch(() => {});
  }
}

export async function batchDeleteProducts(
  items: Array<string | BatchDeleteItemInput>,
  isOwner: boolean,
  onProgress?: (deleted: number, total: number, chunkDeletedIds: string[]) => void,
  abortRef?: { current: boolean },
): Promise<number> {
  const uniqueMap = new Map<string, BatchDeleteItemInput>();
  for (const item of items) {
    if (typeof item === 'string') {
      if (item) uniqueMap.set(item, { id: item });
    } else if (item?.id) {
      uniqueMap.set(item.id, item);
    }
  }
  const uniqueItems = Array.from(uniqueMap.values());
  if (uniqueItems.length === 0) return 0;

  await hydrateCatalogRegistryIfNeeded().catch(() => {});
  const uid = auth.currentUser?.uid || '';
  if (!uid) {
    throw new Error('UNAUTHENTICATED: يرجى تسجيل الدخول أولاً.');
  }

  let deleted = 0;
  const bundledGroups = new Map<string, BatchDeleteItemInput[]>();
  const legacyOnlyItems: BatchDeleteItemInput[] = [];
  const alsoLegacyIdsForBundled: string[] = [];

  for (const it of uniqueItems) {
    const cleanId = sanitizeDocId(it.id);
    mediaMemoryCache.delete(cleanId);
    mediaVersionCache.delete(cleanId);

    const chunkId = getChunkIdForProduct(it.id);
    if (chunkId && catalogChunkDocs.has(chunkId)) {
      const list = bundledGroups.get(chunkId) || [];
      list.push(it);
      bundledGroups.set(chunkId, list);
      if (legacyProductIdSet.has(it.id) || legacyProductIdSet.has(cleanId)) {
        alsoLegacyIdsForBundled.push(it.id);
      }
    } else {
      legacyOnlyItems.push(it);
    }
  }

  // 1. Delete bundled items (1 write or 1 chunk delete per 200 items -> 99% quota savings)
  for (const [chunkId, groupItems] of bundledGroups.entries()) {
    if (abortRef?.current) break;

    const chunk = catalogChunkDocs.get(chunkId);
    if (!chunk) continue;

    const nextItems = { ...chunk.items };
    const chunkDeletedIds: string[] = [];
    const mediaPaths: string[] = [];

    for (const it of groupItems) {
      const cleanId = sanitizeDocId(it.id);
      delete nextItems[it.id];
      delete nextItems[cleanId];
      chunkDeletedIds.push(it.id);
      if (it.imageUrl && it.imageUrl.startsWith('media:')) {
        mediaPaths.push(`product_media/${cleanId}`);
      }
    }

    const remainingCount = Object.keys(nextItems).length;
    try {
      if (remainingCount === 0) {
        await firestoreRestCommitDeletes([`catalog_chunks/${chunkId}`]);
        catalogChunkDocs.delete(chunkId);
      } else {
        await withTimeout(
          updateDoc(doc(db, 'catalog_chunks', chunkId), {
            items: nextItems,
            itemCount: remainingCount,
            updatedBy: uid,
            updatedAt: serverTimestamp(),
          }),
          15000,
        );
        catalogChunkDocs.set(chunkId, { chunkId, items: nextItems });
      }
      rebuildProductToChunkIndex();

      if (mediaPaths.length > 0) {
        for (let i = 0; i < mediaPaths.length; i += 50) {
          await firestoreRestCommitDeletes(mediaPaths.slice(i, i + 50)).catch(() => {});
        }
      }
      await deleteCostsForProductIds(chunkDeletedIds, isOwner).catch(() => {});

      deleted += groupItems.length;
      onProgress?.(deleted, uniqueItems.length, chunkDeletedIds);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `catalog_chunks/${chunkId}`);
    }
  }

  // Best-effort remove duplicate legacy docs if bundled items also had old legacy copies
  if (alsoLegacyIdsForBundled.length > 0 && !abortRef?.current) {
    const dupPaths = alsoLegacyIdsForBundled
      .filter((id) => !id.includes('/'))
      .map((id) => `products/${id}`);
    for (let i = 0; i < dupPaths.length; i += 50) {
      await firestoreRestCommitDeletes(dupPaths.slice(i, i + 50)).catch(() => {});
    }
  }

  // 2. Delete legacy single-doc products in fast 50-item REST batches
  const LEGACY_CHUNK = 50;
  for (let i = 0; i < legacyOnlyItems.length; i += LEGACY_CHUNK) {
    if (abortRef?.current) break;

    const chunk = legacyOnlyItems.slice(i, i + LEGACY_CHUNK);
    const chunkIds = chunk.map((it) => it.id);

    try {
      const prodPaths = chunk
        .filter((it) => !it.id.includes('/'))
        .map((it) => `products/${it.id}`);

      if (prodPaths.length === chunk.length) {
        await firestoreRestCommitDeletes(prodPaths);
      } else {
        const b = writeBatch(db);
        for (const it of chunk) {
          b.delete(doc(db, 'products', it.id));
        }
        await withTimeout(b.commit(), 20000);
      }

      const companionMediaPaths: string[] = [];
      for (const it of chunk) {
        const cleanId = sanitizeDocId(it.id);
        if (it.imageUrl && it.imageUrl.startsWith('media:')) {
          companionMediaPaths.push(`product_media/${cleanId}`);
        }
      }
      if (companionMediaPaths.length > 0) {
        await firestoreRestCommitDeletes(companionMediaPaths).catch(() => {});
      }
      await deleteCostsForProductIds(chunkIds, isOwner).catch(() => {});

      deleted += chunk.length;
      onProgress?.(deleted, uniqueItems.length, chunkIds);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, 'products');
    }
  }

  return deleted;
}

/**
 * Migrates legacy single-doc /products and /product_costs items into Bundled Cloud Chunks
 * (200 products/doc and 1500 costs/doc), then removes the old legacy docs so future loads,
 * imports, and deletes consume ~99% less daily Firestore quota.
 */
export async function migrateLegacyToBundledChunks(
  products: Product[],
  costMap: Record<string, number>,
  uid: string,
  isOwner: boolean,
  onProgress?: (info: {
    phase: 'packing' | 'cleanup';
    done: number;
    total: number;
  }) => void,
  abortRef?: { current: boolean },
): Promise<{ migrated: number; cleanedLegacy: number }> {
  await hydrateCatalogRegistryIfNeeded();
  if (isOwner) {
    await hydrateCostRegistryIfNeeded().catch(() => {});
  }

  const legacyProducts = products.filter((p) => !isProductInBundledChunk(p.id));
  const legacyCostEntries: Array<{ id: string; costPriceKwd: number }> = [];
  if (isOwner) {
    for (const [id, costVal] of Object.entries(costMap)) {
      const cleanId = sanitizeDocId(id);
      if (
        !costToChunkId.has(cleanId) &&
        typeof costVal === 'number' &&
        Number.isFinite(costVal)
      ) {
        legacyCostEntries.push({ id: cleanId, costPriceKwd: costVal });
      }
    }
  }

  if (legacyProducts.length === 0 && legacyCostEntries.length === 0) {
    return { migrated: 0, cleanedLegacy: 0 };
  }

  // Stage 1: Pack legacy items into bundled catalog_chunks & cost_chunks
  const compactItems = legacyProducts.map((p) => productToCompact(p, uid));
  const totalStage1 = Math.max(1, compactItems.length);
  onProgress?.({ phase: 'packing', done: 0, total: totalStage1 });

  try {
    if (compactItems.length > 0) {
      await upsertIntoCatalogChunks(compactItems, uid, (done, total) => {
        onProgress?.({ phase: 'packing', done, total });
      });
    }
    if (isOwner && legacyCostEntries.length > 0) {
      await upsertIntoCostChunks(legacyCostEntries, uid);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'catalog_chunks');
  }

  // Stage 2: Remove old per-item legacy docs in 50-doc REST batches (zero loss because chunks now hold them)
  const legacyDocPaths: string[] = [];
  for (const p of legacyProducts) {
    if (legacyProductIdSet.has(p.id) && !p.id.includes('/')) {
      legacyDocPaths.push(`products/${p.id}`);
    }
  }
  if (isOwner) {
    for (const c of legacyCostEntries) {
      if (legacyCostIdSet.has(c.id)) {
        legacyDocPaths.push(`product_costs/${c.id}`);
      }
    }
  }

  let cleanedLegacy = 0;
  const totalCleanup = legacyDocPaths.length;
  onProgress?.({ phase: 'cleanup', done: 0, total: totalCleanup });

  for (let i = 0; i < legacyDocPaths.length; i += 50) {
    if (abortRef?.current) break;
    const slice = legacyDocPaths.slice(i, i + 50);
    try {
      await firestoreRestCommitDeletes(slice);
      cleanedLegacy += slice.length;
      onProgress?.({ phase: 'cleanup', done: cleanedLegacy, total: totalCleanup });
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, 'products');
    }
  }

  return { migrated: legacyProducts.length, cleanedLegacy };
}

export async function clearRandomAutoImages(
  products: Product[],
  uid: string,
): Promise<number> {
  const targets = products.filter(
    (p) =>
      p.imageUrl &&
      (p.imageUrl.startsWith('/src/assets/') ||
        (p.imageUrl.startsWith('media:') &&
          !p.imageUrl.includes('?v=upload_') &&
          !p.imageUrl.includes('?v=box_'))),
  );

  clearLocalMediaCache();
  if (targets.length === 0) return 0;

  let cleared = 0;
  const chunkUpdates = new Map<string, string[]>();
  const legacyTargets: Product[] = [];
  const allMediaPaths: string[] = [];

  for (const p of targets) {
    const cleanId = sanitizeDocId(p.id);
    if (p.imageUrl.startsWith('media:')) {
      allMediaPaths.push(`product_media/${cleanId}`);
    }
    const chunkId = getChunkIdForProduct(p.id);
    if (chunkId && catalogChunkDocs.has(chunkId)) {
      const list = chunkUpdates.get(chunkId) || [];
      list.push(p.id);
      chunkUpdates.set(chunkId, list);
    } else {
      legacyTargets.push(p);
    }
  }

  for (const [chunkId, ids] of chunkUpdates.entries()) {
    const chunk = catalogChunkDocs.get(chunkId);
    if (!chunk) continue;
    const nextItems = { ...chunk.items };
    const now = Date.now();
    for (const rawId of ids) {
      const key = nextItems[rawId] ? rawId : sanitizeDocId(rawId);
      if (nextItems[key]) {
        nextItems[key] = {
          ...nextItems[key],
          imageUrl: '',
          updatedBy: uid,
          updatedAtMs: now,
        };
      }
    }
    await withTimeout(
      updateDoc(doc(db, 'catalog_chunks', chunkId), {
        items: nextItems,
        itemCount: Object.keys(nextItems).length,
        updatedBy: uid,
        updatedAt: serverTimestamp(),
      }),
      15000,
    );
    catalogChunkDocs.set(chunkId, { chunkId, items: nextItems });
    cleared += ids.length;
  }

  const CHUNK_SIZE = 200;
  for (let i = 0; i < legacyTargets.length; i += CHUNK_SIZE) {
    const slice = legacyTargets.slice(i, i + CHUNK_SIZE);
    const prodBatch = writeBatch(db);
    for (const p of slice) {
      prodBatch.update(doc(db, 'products', p.id), {
        imageUrl: '',
        updatedBy: uid,
        updatedAt: serverTimestamp(),
      });
    }
    await withTimeout(prodBatch.commit(), 15000);
    cleared += slice.length;
  }

  for (let i = 0; i < allMediaPaths.length; i += 50) {
    await firestoreRestCommitDeletes(allMediaPaths.slice(i, i + 50)).catch(() => {});
  }

  return cleared;
}

export async function adjustProductStock(
  productId: string,
  nextStockQty: number,
  uid: string,
): Promise<void> {
  const path = `catalog_chunks/${productId}`;
  try {
    await updateSingleFieldInChunkOrLegacy(
      productId,
      { stockQty: Math.max(0, Math.round(nextStockQty)) },
      uid,
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function toggleProductFavorite(
  productId: string,
  nextFavorite: boolean,
  uid: string,
): Promise<void> {
  const path = `catalog_chunks/${productId}`;
  try {
    await updateSingleFieldInChunkOrLegacy(
      productId,
      { isFavorite: nextFavorite },
      uid,
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function removeProduct(
  productId: string,
  isOwner = false,
  options?: { imageUrl?: string; hasCost?: boolean },
): Promise<void> {
  await batchDeleteProducts(
    [
      {
        id: productId,
        imageUrl: options?.imageUrl,
        hasCost: options?.hasCost,
      },
    ],
    isOwner,
  );
}

export async function seedInitialCatalog(uid: string): Promise<number> {
  const now = Date.now();
  const compactItems: CompactChunkProduct[] = INITIAL_PHARMACY_CATALOG.map((item) => {
    const cleanId = sanitizeDocId(item.id);
    return {
      id: cleanId,
      barcode: item.barcode,
      nameAr: item.nameAr,
      nameEn: item.nameEn,
      activeIngredient: item.activeIngredient,
      dosageForm: item.dosageForm,
      category: item.category,
      dispensingType: item.requiresPrescription ? 'prescription' : 'otc',
      priceKwd: item.priceKwd,
      stockQty: item.stockQty,
      requiresPrescription: item.requiresPrescription,
      requiresFridge: item.requiresFridge,
      isFavorite: item.isFavorite,
      imageUrl: '',
      expiryDate: null,
      discountPriceKwd: item.discountPriceKwd ?? null,
      discountStartIso: item.discountStartIso ?? null,
      discountEndIso: item.discountEndIso ?? null,
      updatedBy: uid,
      createdAtMs: now,
      updatedAtMs: now,
    };
  });

  try {
    await upsertIntoCatalogChunks(compactItems, uid);
    return compactItems.length;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'catalog_chunks');
  }
}

// In-App Orders & Prescription Reviews (zero external WhatsApp)
export function subscribeOrders(
  options: { uid: string; canViewAll: boolean },
  onData: (orders: PharmacyOrder[]) => void,
): Unsubscribe {
  const path = 'orders';
  const q = options.canViewAll
    ? query(collection(db, path), orderBy('createdAt', 'desc'), limit(150))
    : query(
        collection(db, path),
        where('createdByUid', '==', options.uid),
        limit(100),
      );
  return onSnapshot(
    q,
    (snapshot) => {
      const list: PharmacyOrder[] = snapshot.docs.map((d) => ({
        ...(d.data() as Omit<PharmacyOrder, 'id'>),
        id: d.id,
      }));
      if (!options.canViewAll) {
        list.sort((a, b) => {
          const ta = a.createdAt?.toMillis?.() || 0;
          const tb = b.createdAt?.toMillis?.() || 0;
          return tb - ta;
        });
      }
      onData(list);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export async function createInAppOrder(params: {
  customerName: string;
  customerPhone: string;
  deliveryAddress: string;
  notes: string;
  items: OrderLineItem[];
  totalKwd: number;
  prescriptionRef: string;
  userProfile: UserProfile;
}): Promise<string> {
  const orderId = sanitizeDocId(`ord_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  const orderNumber = `PH-${String(Date.now()).slice(-6)}`;
  const hasPrescription = params.items.some((i) => i.dispensingType === 'prescription');
  const hasControlled = params.items.some((i) => i.dispensingType === 'controlled');
  const hasFridge = params.items.some((i) => i.requiresFridge);
  const initialStatus: OrderStatus =
    hasPrescription || hasControlled ? 'pending_rx_review' : 'preparing';

  const path = `orders/${orderId}`;
  try {
    await setDoc(doc(db, 'orders', orderId), {
      orderNumber,
      customerName: params.customerName.trim().slice(0, 120) || 'عميل كول سنتر',
      customerPhone: params.customerPhone.trim().slice(0, 40),
      deliveryAddress: params.deliveryAddress.trim().slice(0, 240),
      notes: params.notes.trim().slice(0, 400),
      items: params.items.slice(0, 60),
      totalKwd: Math.max(0, Number(params.totalKwd) || 0),
      hasPrescription,
      hasControlled,
      hasFridge,
      prescriptionRef: params.prescriptionRef.trim().slice(0, 120),
      status: initialStatus,
      reviewNote: '',
      createdByUid: params.userProfile.uid,
      createdByName: params.userProfile.displayName.slice(0, 100),
      reviewedByName: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await createAppNotification({
      title:
        hasPrescription || hasControlled
          ? `طلب يحتاج مراجعة وصفة (${orderNumber})`
          : `طلب عميل جديد (${orderNumber})`,
      body: `${params.customerName || 'عميل'} · ${params.items.length} أصناف · ${params.totalKwd.toFixed(3)} د.ك${hasFridge ? ' · يحتوي دواء ثلاجة ❄️' : ''}`,
      kind: hasPrescription || hasControlled ? 'rx_review' : 'order',
      orderId,
      createdByUid: params.userProfile.uid,
    }).catch(() => {});

    return orderId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateInAppOrderStatus(params: {
  orderId: string;
  orderNumber: string;
  nextStatus: OrderStatus;
  reviewNote: string;
  reviewerProfile: UserProfile;
}): Promise<void> {
  const path = `orders/${params.orderId}`;
  try {
    await updateDoc(doc(db, 'orders', params.orderId), {
      status: params.nextStatus,
      reviewNote: params.reviewNote.trim().slice(0, 300),
      reviewedByName: params.reviewerProfile.displayName.slice(0, 100),
      updatedAt: serverTimestamp(),
    });

    await createAppNotification({
      title: `تحديث حالة الطلب ${params.orderNumber}`,
      body: `الحالة الجديدة: ${params.nextStatus === 'approved' ? 'تم اعتماد الصرف' : params.nextStatus === 'preparing' ? 'جاري التجهيز' : params.nextStatus === 'completed' ? 'مكتمل' : 'مراجعة صيدلي'} — بواسطة ${params.reviewerProfile.displayName}`,
      kind: 'order',
      orderId: params.orderId,
      createdByUid: params.reviewerProfile.uid,
    }).catch(() => {});
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export function subscribeAppNotifications(
  onData: (items: AppNotification[]) => void,
): Unsubscribe {
  const path = 'app_notifications';
  const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(60));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: AppNotification[] = snapshot.docs.map((d) => ({
        ...(d.data() as Omit<AppNotification, 'id'>),
        id: d.id,
      }));
      onData(list);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export async function createAppNotification(params: {
  title: string;
  body: string;
  kind: AppNotification['kind'];
  orderId?: string;
  createdByUid: string;
}): Promise<void> {
  const id = sanitizeDocId(`ntf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  const path = `app_notifications/${id}`;
  try {
    await setDoc(doc(db, 'app_notifications', id), {
      title: params.title.slice(0, 120),
      body: params.body.slice(0, 400),
      kind: params.kind,
      orderId: params.orderId ? params.orderId.slice(0, 128) : null,
      isRead: false,
      createdByUid: params.createdByUid,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function markNotificationRead(notificationId: string): Promise<void> {
  const path = `app_notifications/${notificationId}`;
  try {
    await updateDoc(doc(db, 'app_notifications', notificationId), {
      isRead: true,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function markAllNotificationsRead(notifications: AppNotification[]): Promise<void> {
  const unread = notifications.filter((n) => !n.isRead);
  if (unread.length === 0) return;
  const batch = writeBatch(db);
  for (const n of unread.slice(0, 100)) {
    batch.update(doc(db, 'app_notifications', n.id), { isRead: true });
  }
  await batch.commit();
}

export async function logActivity(
  userProfile: UserProfile,
  actionType: ActivityActionType,
  summary: string,
): Promise<void> {
  const logId = sanitizeDocId(`log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  const path = `activity_logs/${logId}`;
  try {
    await setDoc(doc(db, 'activity_logs', logId), {
      userId: userProfile.uid,
      userName: userProfile.displayName.slice(0, 100),
      userRole: userProfile.role,
      actionType,
      summary: summary.slice(0, 400),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeActivityLogs(
  onData: (logs: ActivityLog[]) => void,
): Unsubscribe {
  const path = 'activity_logs';
  const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(120));
  return onSnapshot(
    q,
    (snapshot) => {
      const logs: ActivityLog[] = snapshot.docs.map((d) => ({
        ...(d.data() as Omit<ActivityLog, 'id'>),
        id: d.id,
      }));
      onData(logs);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export function subscribeStaffUsers(
  onData: (users: UserProfile[]) => void,
): Unsubscribe {
  const path = 'users';
  const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(100));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: UserProfile[] = snapshot.docs.map((d) => d.data() as UserProfile);
      onData(list);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export function subscribeStaffInvites(
  onData: (invites: StaffInvite[]) => void,
): Unsubscribe {
  const path = 'staff_invites';
  const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(100));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: StaffInvite[] = snapshot.docs.map((d) => ({
        ...(d.data() as Omit<StaffInvite, 'id'>),
        id: d.id,
      }));
      onData(list);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export function subscribePharmacySettings(
  onData: (settings: PharmacySettings) => void,
): Unsubscribe {
  const ref = doc(db, 'settings', 'pharmacy_config');
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onData(DEFAULT_PHARMACY_SETTINGS);
        return;
      }
      onData({
        ...DEFAULT_PHARMACY_SETTINGS,
        ...(snap.data() as Partial<PharmacySettings>),
      });
    },
    () => {
      onData(DEFAULT_PHARMACY_SETTINGS);
    },
  );
}

export async function savePharmacySettings(
  settings: Pick<
    PharmacySettings,
    'appName' | 'subtitle' | 'themeAccent' | 'cardDensity'
  >,
  ownerUid: string,
): Promise<void> {
  const path = 'settings/pharmacy_config';
  try {
    await setDoc(doc(db, 'settings', 'pharmacy_config'), {
      appName: settings.appName.trim().slice(0, 100) || DEFAULT_PHARMACY_SETTINGS.appName,
      subtitle: settings.subtitle.trim().slice(0, 160),
      themeAccent: settings.themeAccent,
      cardDensity: settings.cardDensity,
      updatedBy: ownerUid,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function createOrUpdateUserByOwner(params: {
  uid: string;
  displayName: string;
  username: string;
  email: string;
  role: UserRole;
  active: boolean;
  permissions?: StaffPermissions;
}): Promise<void> {
  const path = `users/${params.uid}`;
  try {
    await setDoc(doc(db, 'users', params.uid), {
      uid: params.uid,
      displayName: params.displayName.trim().slice(0, 100),
      username: params.username.trim().slice(0, 60),
      email: params.email.trim().toLowerCase().slice(0, 150),
      role: params.role,
      active: params.active,
      permissions: params.permissions || DEFAULT_STAFF_PERMISSIONS,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateUserRoleOrStatus(
  targetUid: string,
  updates: Partial<
    Pick<
      UserProfile,
      'role' | 'active' | 'displayName' | 'username' | 'permissions'
    >
  >,
): Promise<void> {
  const path = `users/${targetUid}`;
  try {
    await updateDoc(doc(db, 'users', targetUid), {
      ...updates,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function createStaffInvite(
  invite: {
    email: string;
    username: string;
    displayName: string;
    role: UserRole;
    active: boolean;
    permissions?: StaffPermissions;
  },
  ownerUid: string,
): Promise<string> {
  const inviteId = sanitizeDocId(`inv_${invite.email.toLowerCase()}`);
  const path = `staff_invites/${inviteId}`;
  try {
    await setDoc(doc(db, 'staff_invites', inviteId), {
      email: invite.email.trim().toLowerCase().slice(0, 150),
      username: invite.username.trim().slice(0, 60),
      displayName: invite.displayName.trim().slice(0, 100),
      role: invite.role,
      active: invite.active,
      permissions: invite.permissions || DEFAULT_STAFF_PERMISSIONS,
      createdBy: ownerUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return inviteId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function backfillMissingProductImages(
  products: Product[],
  uid: string,
  onProgress?: (done: number, total: number, found: number) => void,
  options?: {
    forceAll?: boolean;
    onImageAttached?: (productId: string, imageRef: string, dataUrl: string) => void;
  },
): Promise<number> {
  const forceAll = Boolean(options?.forceAll);
  const targets = forceAll
    ? products.filter((p) => !p.imageUrl.includes('?v=upload_'))
    : products.filter((p) => isOutdatedOrMockupImage(p.imageUrl));

  if (targets.length === 0) return 0;

  let done = 0;
  let found = 0;
  const concurrency = 2;

  for (let i = 0; i < targets.length; i += concurrency) {
    const batch = targets.slice(i, i + concurrency);
    const results = await Promise.all(
      batch.map(async (p) => {
        const res = await lookupAndAttachAutoImage(
          p.id,
          p.nameEn,
          p.nameAr,
          p.activeIngredient,
          uid,
          { barcode: p.barcode, forceRefresh: forceAll },
        );
        if (res) {
          options?.onImageAttached?.(p.id, res.imageRef, res.dataUrl);
        }
        return res;
      }),
    );
    for (const r of results) {
      done++;
      if (r) found++;
    }
    onProgress?.(done, targets.length, found);
  }
  return found;
}

export async function updateStaffInviteStatus(
  inviteId: string,
  active: boolean,
): Promise<void> {
  const path = `staff_invites/${inviteId}`;
  try {
    await updateDoc(doc(db, 'staff_invites', inviteId), {
      active,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteStaffInvite(inviteId: string): Promise<void> {
  const path = `staff_invites/${inviteId}`;
  try {
    await deleteDoc(doc(db, 'staff_invites', inviteId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function findInviteByEmail(email: string): Promise<StaffInvite | null> {
  if (!auth.currentUser) return null;
  const cleanEmail = email.trim().toLowerCase();
  const inviteId = sanitizeDocId(`inv_${cleanEmail}`);
  try {
    const snap = await getDoc(doc(db, 'staff_invites', inviteId));
    if (!snap.exists()) return null;
    return { ...(snap.data() as Omit<StaffInvite, 'id'>), id: snap.id };
  } catch {
    return null;
  }
}

export function findSmartAlternatives(
  target: Product,
  allProducts: Product[],
  nowMs: number = Date.now(),
): Product[] {
  const targetIng = normalizeText(target.activeIngredient);
  const targetForm = normalizeText(target.dosageForm);
  if (!targetIng) return [];

  return allProducts
    .filter((p) => {
      if (p.id === target.id) return false;
      if (p.stockQty <= 0) return false;
      return (
        normalizeText(p.activeIngredient) === targetIng &&
        normalizeText(p.dosageForm) === targetForm
      );
    })
    .sort((a, b) => {
      const pa = getActiveDiscountInfo(a, nowMs).effectivePrice;
      const pb = getActiveDiscountInfo(b, nowMs).effectivePrice;
      return pa - pb;
    });
}

export function matchProductToQuery(
  params: {
    barcode?: string;
    nameEn?: string;
    nameAr?: string;
    activeIngredient?: string;
  },
  allProducts: Product[],
): Product[] {
  const cleanBarcode = (params.barcode || '').replace(/\s+/g, '').trim();
  if (cleanBarcode) {
    const exactBarcode = allProducts.filter(
      (p) => p.barcode.replace(/\s+/g, '').trim() === cleanBarcode,
    );
    if (exactBarcode.length > 0) return exactBarcode;
  }

  const needles = [
    normalizeText(params.nameEn || ''),
    normalizeText(params.nameAr || ''),
    normalizeText(params.activeIngredient || ''),
  ].filter((n) => n.length >= 2);

  if (needles.length === 0) return [];

  const scored: Array<{ product: Product; score: number }> = [];
  for (const product of allProducts) {
    const hayEn = normalizeText(product.nameEn);
    const hayAr = normalizeText(product.nameAr);
    const hayIng = normalizeText(product.activeIngredient);
    let score = 0;

    for (const needle of needles) {
      if (hayEn === needle || hayAr === needle) score += 100;
      else if (hayEn.includes(needle) || hayAr.includes(needle)) score += 60;
      else if (hayIng.includes(needle)) score += 45;
      else {
        const tokens = needle.split(' ').filter((t) => t.length >= 3);
        for (const tok of tokens) {
          if (hayEn.includes(tok) || hayAr.includes(tok)) score += 20;
          if (hayIng.includes(tok)) score += 15;
        }
      }
    }

    if (score >= 20) {
      scored.push({ product, score });
    }
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((item) => item.product);
}
