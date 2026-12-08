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
  updateDoc,
  where,
  writeBatch,
  Unsubscribe,
} from 'firebase/firestore';
import {
  auth,
  db,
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
  getActiveDiscountInfo,
  normalizeText,
  resolveDispensingType,
  sanitizeDocId,
} from './formatters';
import { INITIAL_PHARMACY_CATALOG } from '../data/seedCatalog';

const mediaMemoryCache = new Map<string, string>();
const mediaVersionCache = new Map<string, string>();

export function isOutdatedOrMockupImage(imageUrl: string): boolean {
  const trimmed = (imageUrl || '').trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('/src/assets/images/')) return true;
  if (trimmed.startsWith('media:')) {
    return !trimmed.includes('?v=2_') && !trimmed.includes('?v=upload_');
  }
  return false;
}

export function subscribeProducts(
  onData: (products: Product[]) => void,
): Unsubscribe {
  const path = 'products';
  const q = query(collection(db, path), orderBy('nameAr'), limit(3500));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: Product[] = snapshot.docs.map((d) => {
        const raw = d.data() as Omit<Product, 'id'>;
        return {
          ...raw,
          id: d.id,
          dispensingType: resolveDispensingType(raw),
        };
      });
      onData(list);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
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
    // Targeted chunked documentId queries load exact docs even past 800+ products
    const CHUNK = 30;
    for (let i = 0; i < toFetch.length; i += CHUNK) {
      const chunk = toFetch.slice(i, i + CHUNK);
      const q = query(
        collection(db, path),
        where(documentId(), 'in', chunk),
      );
      const snap = await getDocs(q);
      for (const d of snap.docs) {
        const data = d.data() as ProductMedia;
        if (data.dataUrl) {
          mediaMemoryCache.set(d.id, data.dataUrl);
          mediaVersionCache.set(d.id, refById.get(d.id) || `media:${d.id}`);
          result[d.id] = data.dataUrl;
        }
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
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
  const safeDataUrl = dataUrl.slice(0, 150000);
  const path = `product_media/${cleanId}`;
  try {
    await setDoc(doc(db, 'product_media', cleanId), {
      productId: cleanId,
      dataUrl: safeDataUrl,
      mimeType: mimeType.slice(0, 40),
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
    if (data.found && data.dataUrl && data.dataUrl.length <= 149000) {
      const imageRef = `media:${cleanId}?v=2_${Date.now()}`;
      await saveProductMedia(
        cleanId,
        data.dataUrl,
        data.mimeType || 'image/jpeg',
        'auto',
        uid,
        imageRef,
      );
      await updateDoc(doc(db, 'products', productId), {
        imageUrl: imageRef,
        updatedBy: uid,
        updatedAt: serverTimestamp(),
      });
      return { imageRef, dataUrl: data.dataUrl };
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
  autoFetchImageIfEmpty = true,
): Promise<string> {
  const cleanId = sanitizeDocId(
    payload.id || `prod_${payload.barcode}_${Date.now()}`,
  );
  const path = `products/${cleanId}`;
  const docRef = doc(db, 'products', cleanId);

  let finalImageUrl = (payload.imageUrl || '').slice(0, 500);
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

  try {
    const existingSnap = await getDoc(docRef);
    const baseFields = {
      barcode: payload.barcode.trim().slice(0, 64),
      nameAr: payload.nameAr.trim().slice(0, 160),
      nameEn: payload.nameEn.trim().slice(0, 160),
      activeIngredient: payload.activeIngredient.trim().slice(0, 160),
      dosageForm: payload.dosageForm.trim().slice(0, 80),
      category: payload.category,
      dispensingType,
      priceKwd: Math.max(0, Number(payload.priceKwd) || 0),
      stockQty: Math.max(0, Math.round(Number(payload.stockQty) || 0)),
      requiresPrescription: dispensingType !== 'otc',
      requiresFridge: Boolean(payload.requiresFridge),
      isFavorite: Boolean(payload.isFavorite),
      imageUrl: finalImageUrl,
      expiryDate: payload.expiryDate ? payload.expiryDate.trim().slice(0, 40) : null,
      discountPriceKwd:
        typeof payload.discountPriceKwd === 'number'
          ? Math.max(0, payload.discountPriceKwd)
          : null,
      discountStartIso: payload.discountStartIso || null,
      discountEndIso: payload.discountEndIso || null,
      updatedBy: uid,
      updatedAt: serverTimestamp(),
    };

    if (existingSnap.exists()) {
      await updateDoc(docRef, baseFields);
    } else {
      await setDoc(docRef, {
        id: cleanId,
        ...baseFields,
        createdAt: serverTimestamp(),
      });
    }

    if (
      autoFetchImageIfEmpty &&
      !payload.removeImage &&
      !payload.customImageData &&
      isOutdatedOrMockupImage(finalImageUrl)
    ) {
      void lookupAndAttachAutoImage(
        cleanId,
        baseFields.nameEn,
        baseFields.nameAr,
        baseFields.activeIngredient,
        uid,
        { barcode: baseFields.barcode },
      );
    }

    return cleanId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

/**
 * High-speed Firestore writeBatch importer for thousands of Excel/CSV items
 * without freezing the browser thread.
 */
export async function batchImportProducts(
  rows: Array<{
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
    stockQty: number;
    requiresFridge: boolean;
    isFavorite: boolean;
    imageUrl: string;
    expiryDate: string | null;
    discountPriceKwd?: number | null;
    discountStartIso?: string | null;
    discountEndIso?: string | null;
  }>,
  uid: string,
  onProgress?: (imported: number, total: number) => void,
): Promise<number> {
  const CHUNK_SIZE = 300;
  let imported = 0;

  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const chunk = rows.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);

    for (const row of chunk) {
      const cleanId = sanitizeDocId(row.targetId);
      const ref = doc(db, 'products', cleanId);
      const baseData = {
        barcode: row.barcode.trim().slice(0, 64),
        nameAr: row.nameAr.trim().slice(0, 160),
        nameEn: row.nameEn.trim().slice(0, 160),
        activeIngredient: (row.activeIngredient || 'غير محدد').trim().slice(0, 160),
        dosageForm: (row.dosageForm || 'أقراص').trim().slice(0, 80),
        category: row.category,
        dispensingType: row.dispensingType,
        priceKwd: Math.max(0, Number(row.priceKwd) || 0),
        stockQty: Math.max(0, Math.round(Number(row.stockQty) || 0)),
        requiresPrescription: row.dispensingType !== 'otc',
        requiresFridge: Boolean(row.requiresFridge),
        isFavorite: Boolean(row.isFavorite),
        imageUrl: (row.imageUrl || '').slice(0, 500),
        expiryDate: row.expiryDate ? row.expiryDate.trim().slice(0, 40) : null,
        discountPriceKwd: row.discountPriceKwd ?? null,
        discountStartIso: row.discountStartIso ?? null,
        discountEndIso: row.discountEndIso ?? null,
        updatedBy: uid,
        updatedAt: serverTimestamp(),
      };

      if (row.isExisting) {
        batch.update(ref, baseData);
      } else {
        batch.set(ref, {
          id: cleanId,
          ...baseData,
          createdAt: serverTimestamp(),
        });
      }
    }

    try {
      await batch.commit();
      imported += chunk.length;
      onProgress?.(imported, rows.length);
      // Yield back to browser paint thread between large batches
      await new Promise((resolve) => setTimeout(resolve, 16));
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'products');
    }
  }

  return imported;
}

export async function adjustProductStock(
  productId: string,
  nextStockQty: number,
  uid: string,
): Promise<void> {
  const path = `products/${productId}`;
  try {
    await updateDoc(doc(db, 'products', productId), {
      stockQty: Math.max(0, Math.round(nextStockQty)),
      updatedBy: uid,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function toggleProductFavorite(
  productId: string,
  nextFavorite: boolean,
  uid: string,
): Promise<void> {
  const path = `products/${productId}`;
  try {
    await updateDoc(doc(db, 'products', productId), {
      isFavorite: nextFavorite,
      updatedBy: uid,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function removeProduct(productId: string): Promise<void> {
  const path = `products/${productId}`;
  try {
    await deleteDoc(doc(db, 'products', productId));
    await deleteProductMedia(productId).catch(() => {});
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function seedInitialCatalog(uid: string): Promise<number> {
  const batch = writeBatch(db);
  for (const item of INITIAL_PHARMACY_CATALOG) {
    const cleanId = sanitizeDocId(item.id);
    const ref = doc(db, 'products', cleanId);
    batch.set(ref, {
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
      imageUrl: item.imageUrl,
      expiryDate: null,
      discountPriceKwd: item.discountPriceKwd ?? null,
      discountStartIso: item.discountStartIso ?? null,
      discountEndIso: item.discountEndIso ?? null,
      updatedBy: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }
  try {
    await batch.commit();
    return INITIAL_PHARMACY_CATALOG.length;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'products');
  }
}

// In-App Orders & Prescription Reviews (zero external WhatsApp)
export function subscribeOrders(
  onData: (orders: PharmacyOrder[]) => void,
): Unsubscribe {
  const path = 'orders';
  const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(150));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: PharmacyOrder[] = snapshot.docs.map((d) => ({
        ...(d.data() as Omit<PharmacyOrder, 'id'>),
        id: d.id,
      }));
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
