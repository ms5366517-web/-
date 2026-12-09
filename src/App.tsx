import React, {
  Suspense,
  lazy,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  Camera,
  CheckCheck,
  ChevronLeft,
  ClipboardList,
  Cross,
  Database,
  FileSpreadsheet,
  FileText,
  Heart,
  Home,
  LogOut,
  Menu,
  Moon,
  Plus,
  ScanBarcode,
  Search,
  Settings,
  Sun,
  Tags,
  X,
} from 'lucide-react';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { ImportQueueProvider } from './contexts/ImportQueueContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthGate } from './components/AuthGate';
import { ProductCard } from './components/ProductCard';
import { CustomerBasket } from './components/CustomerBasket';
import { SwipeDrawer } from './components/SwipeDrawer';
import { PWAInstallButton } from './components/PWAInstallButton';
import { BackgroundImportBar } from './components/BackgroundImportBar';
import type { AiScannerMode } from './components/AiScannerModal';
import {
  AppNotification,
  BasketItem,
  DispensingType,
  PharmacyOrder,
  Product,
  QuickFilterKey,
  SidebarTabKey,
} from './types/pharmacy';
import {
  compressPrescriptionImage,
  extractUserFriendlyError,
  formatArabicDateTime,
  formatKwd,
  getActiveDiscountInfo,
  normalizeText,
  resolveDispensingType,
} from './lib/formatters';
import { getThemeTokens } from './lib/theme';
import {
  createInAppOrder,
  findSmartAlternatives,
  isOutdatedOrMockupImage,
  loadProductMediaMap,
  logActivity,
  markAllNotificationsRead,
  markNotificationRead,
  removeProduct,
  saveProduct,
  saveProductQuickPhoto,
  seedInitialCatalog,
  subscribeAppNotifications,
  subscribeOrders,
  subscribeProductCosts,
  subscribeProducts,
  toggleProductFavorite,
} from './lib/pharmacyService';

const SmartAlternativesModal = lazy(() =>
  import('./components/SmartAlternativesModal').then((m) => ({
    default: m.SmartAlternativesModal,
  })),
);
const ProductFormModal = lazy(() =>
  import('./components/ProductFormModal').then((m) => ({
    default: m.ProductFormModal,
  })),
);
const AiScannerModal = lazy(() =>
  import('./components/AiScannerModal').then((m) => ({
    default: m.AiScannerModal,
  })),
);
const QuickPriceEditorView = lazy(() =>
  import('./components/QuickPriceEditorView').then((m) => ({
    default: m.QuickPriceEditorView,
  })),
);
const ExcelManagerView = lazy(() =>
  import('./components/ExcelManagerView').then((m) => ({
    default: m.ExcelManagerView,
  })),
);
const AdminSettingsView = lazy(() =>
  import('./components/AdminSettingsView').then((m) => ({
    default: m.AdminSettingsView,
  })),
);
const ProductDetailView = lazy(() =>
  import('./components/ProductDetailView').then((m) => ({
    default: m.ProductDetailView,
  })),
);
const OrdersReviewsView = lazy(() =>
  import('./components/OrdersReviewsView').then((m) => ({
    default: m.OrdersReviewsView,
  })),
);

const QUICK_FILTERS: Array<{ key: QuickFilterKey; label: string }> = [
  { key: 'all', label: 'الكل' },
  { key: 'otc', label: 'بدون وصفة (OTC)' },
  { key: 'prescription', label: 'يتطلب وصفة طبية' },
  { key: 'controlled', label: 'خاضع للرقابة' },
  { key: 'fridge', label: '❄️ أدوية ثلاجة' },
  { key: 'offers', label: 'العروض الحالية' },
  { key: 'medicines', label: 'أدوية' },
  { key: 'skincare', label: 'العناية بالبشرة' },
  { key: 'vitamins', label: 'فيتامينات' },
  { key: 'other', label: 'أخرى' },
];

const TAB_LABELS: Record<SidebarTabKey, string> = {
  search: 'البحث السريع والكول سنتر',
  favorites: 'المفضلة طلباً',
  orders: 'الطلبات ومراجعة الوصفات',
  price_editor: 'تعديل الأسعار والأصناف',
  excel: 'استيراد الأصناف (Excel / CSV)',
  admin: 'إدارة الموظفين والإعدادات',
};

const FILTER_LABELS: Record<QuickFilterKey, string> = {
  all: 'جميع الأصناف',
  otc: 'بدون وصفة (OTC)',
  prescription: 'يتطلب وصفة طبية',
  controlled: 'خاضع للرقابة',
  fridge: 'أدوية الثلاجة (2°C-8°C)',
  offers: 'العروض الحالية',
  medicines: 'الأدوية',
  skincare: 'العناية بالبشرة',
  vitamins: 'الفيتامينات والمكملات',
  other: 'أصناف أخرى',
};

interface NavRoute {
  tab: SidebarTabKey;
  filter: QuickFilterKey;
  selectedProductId: string | null;
}

const DEFAULT_ROUTE: NavRoute = {
  tab: 'search',
  filter: 'all',
  selectedProductId: null,
};

function PharmacyWorkspace({
  darkMode,
  onToggleDark,
}: {
  darkMode: boolean;
  onToggleDark: () => void;
}) {
  const { profile, effectivePermissions, settings, profileSynced, logout } =
    useAuth();

  const [route, setRoute] = useState<NavRoute>(DEFAULT_ROUTE);
  const [navHistory, setNavHistory] = useState<NavRoute[]>([]);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [productsLoaded, setProductsLoaded] = useState(false);
  const [mediaMap, setMediaMap] = useState<Record<string, string>>({});
  const [costMap, setCostMap] = useState<Record<string, number>>({});
  const [orders, setOrders] = useState<PharmacyOrder[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);

  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearch = useDeferredValue(searchQuery);
  const [visibleLimit, setVisibleLimit] = useState(40);
  const [basket, setBasket] = useState<BasketItem[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [seeding, setSeeding] = useState(false);
  const [workspaceError, setWorkspaceError] = useState('');

  // Modals
  const [altTarget, setAltTarget] = useState<Product | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiMode, setAiMode] = useState<AiScannerMode>('barcode');
  const [pastedAiImage, setPastedAiImage] = useState<{
    dataUrl: string;
    mimeType: string;
  } | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const edgeSwipeStart = useRef<{ x: number; y: number } | null>(null);

  const isOwner = profile?.role === 'owner';
  const canUseAi = isOwner || effectivePermissions.canUseAi;
  const canEditPrices =
    isOwner ||
    effectivePermissions.canEditPrices ||
    effectivePermissions.canAddProducts ||
    effectivePermissions.canDeleteProducts ||
    effectivePermissions.canManageOffers ||
    effectivePermissions.canManageExcel;
  const canAddProducts =
    isOwner ||
    effectivePermissions.canAddProducts ||
    effectivePermissions.canManageExcel;
  const canDeleteProducts = isOwner || effectivePermissions.canDeleteProducts;
  const canManageExcel = isOwner || effectivePermissions.canManageExcel;
  const canReviewRx = isOwner || effectivePermissions.canReviewPrescriptions;
  const canViewOrders =
    isOwner ||
    effectivePermissions.canViewOrders ||
    effectivePermissions.canReviewPrescriptions;
  const canViewAdminOrLogs =
    isOwner || effectivePermissions.canViewActivityLogs;

  const theme = getThemeTokens(settings.themeAccent);

  const activeTab = route.tab;
  const quickFilter = route.filter;
  const selectedProductId = route.selectedProductId;

  function navigateTo(nextPartial: Partial<NavRoute>) {
    setRoute((current) => {
      const next: NavRoute = {
        tab: nextPartial.tab ?? current.tab,
        filter: nextPartial.filter ?? current.filter,
        selectedProductId:
          nextPartial.selectedProductId !== undefined
            ? nextPartial.selectedProductId
            : current.selectedProductId,
      };
      if (
        next.tab === current.tab &&
        next.filter === current.filter &&
        next.selectedProductId === current.selectedProductId
      ) {
        return current;
      }
      setNavHistory((hist) => [...hist.slice(-24), current]);
      return next;
    });
    setNotifOpen(false);
  }

  function goBack() {
    setNavHistory((hist) => {
      if (hist.length === 0) {
        setRoute(DEFAULT_ROUTE);
        return [];
      }
      const prev = hist[hist.length - 1];
      setRoute(prev);
      return hist.slice(0, -1);
    });
  }

  // Automatic 15-second timer so temporary discounts expire automatically in real time
  useEffect(() => {
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);
    return () => clearInterval(id);
  }, []);

  // Reset pagination slice when query/filter changes
  useEffect(() => {
    setVisibleLimit(40);
  }, [deferredSearch, quickFilter, activeTab]);

  // Live Firestore subscriptions: products, owner costs, orders, in-app notifications
  useEffect(() => {
    if (!profile || !profile.active || !profileSynced) return;
    const unsubs: Array<() => void> = [];

    unsubs.push(
      subscribeProducts((list) => {
        setProducts(list);
        setProductsLoaded(true);
      }),
    );

    unsubs.push(
      subscribeOrders(
        {
          uid: profile.uid,
          canViewAll: canViewOrders,
        },
        (list) => {
          setOrders(list);
        },
      ),
    );

    unsubs.push(
      subscribeAppNotifications((list) => {
        setNotifications(list);
      }),
    );

    if (isOwner) {
      unsubs.push(subscribeProductCosts(setCostMap));
    } else {
      setCostMap({});
    }

    return () => {
      for (const unsub of unsubs) {
        unsub();
      }
    };
  }, [profile?.uid, profile?.active, profileSynced, isOwner, canViewOrders]);

  // Global keyboard shortcuts: Esc clears search or closes overlays, Ctrl+V opens prescription analyzer
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (notifOpen) {
          setNotifOpen(false);
        } else if (drawerOpen) {
          setDrawerOpen(false);
        } else if (!aiOpen && !formOpen && !altTarget) {
          setSearchQuery('');
          searchInputRef.current?.focus();
        }
      }
    }

    function handleGlobalPaste(e: ClipboardEvent) {
      if (aiOpen || !canUseAi) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            void compressPrescriptionImage(blob).then((img) => {
              setPastedAiImage(img);
              setAiMode('prescription');
              setAiOpen(true);
            });
          }
          break;
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('paste', handleGlobalPaste);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('paste', handleGlobalPaste);
    };
  }, [aiOpen, formOpen, altTarget, drawerOpen, notifOpen, canUseAi]);

  // Keep activeTab valid whenever owner revokes/grants permissions live
  useEffect(() => {
    if (activeTab === 'orders' && !canViewOrders) {
      setRoute(DEFAULT_ROUTE);
    } else if (activeTab === 'price_editor' && !canEditPrices) {
      setRoute(DEFAULT_ROUTE);
    } else if (activeTab === 'excel' && !canManageExcel) {
      setRoute(DEFAULT_ROUTE);
    } else if (activeTab === 'admin' && !canViewAdminOrLogs) {
      setRoute(DEFAULT_ROUTE);
    }
  }, [activeTab, canViewOrders, canEditPrices, canManageExcel, canViewAdminOrLogs]);

  // O(1) Barcode Map + Pre-Normalized Search Index for instant search across thousands of products
  const { barcodeMap, indexedProducts, productById } = useMemo(() => {
    const bMap = new Map<string, Product>();
    const pMap = new Map<string, Product>();
    const indexed: Array<{
      product: Product;
      hay: string;
      cleanBarcode: string;
      dispensing: DispensingType;
    }> = [];

    for (const p of products) {
      pMap.set(p.id, p);
      const cleanBarcode = (p.barcode || '').replace(/\s+/g, '').trim();
      if (cleanBarcode && !bMap.has(cleanBarcode)) {
        bMap.set(cleanBarcode, p);
      }
      indexed.push({
        product: p,
        cleanBarcode,
        dispensing: resolveDispensingType(p),
        hay: normalizeText(
          `${p.nameAr} ${p.nameEn} ${p.activeIngredient} ${p.barcode} ${p.dosageForm}`,
        ),
      });
    }
    return { barcodeMap: bMap, indexedProducts: indexed, productById: pMap };
  }, [products]);

  const filteredProducts = useMemo(() => {
    const qNorm = normalizeText(deferredSearch);
    const qDigits = deferredSearch.replace(/\s+/g, '').trim();

    // Instant O(1) barcode hit priority when exact barcode is typed/scanned
    if (qDigits && barcodeMap.has(qDigits) && quickFilter === 'all' && activeTab === 'search') {
      return [barcodeMap.get(qDigits)!];
    }

    const out: Product[] = [];
    for (const entry of indexedProducts) {
      const p = entry.product;
      if (activeTab === 'favorites' && !p.isFavorite) continue;

      if (quickFilter === 'otc' && entry.dispensing !== 'otc') continue;
      if (quickFilter === 'prescription' && entry.dispensing !== 'prescription') {
        continue;
      }
      if (quickFilter === 'controlled' && entry.dispensing !== 'controlled') {
        continue;
      }
      if (quickFilter === 'fridge' && !p.requiresFridge) continue;
      if (
        quickFilter === 'offers' &&
        !getActiveDiscountInfo(p, nowMs).hasActiveDiscount
      ) {
        continue;
      }
      if (quickFilter === 'medicines' && p.category !== 'medicines') continue;
      if (quickFilter === 'skincare' && p.category !== 'skincare') continue;
      if (quickFilter === 'vitamins' && p.category !== 'vitamins') continue;
      if (quickFilter === 'other' && p.category !== 'other') continue;

      if (qNorm && !entry.hay.includes(qNorm) && !entry.cleanBarcode.includes(qDigits)) {
        continue;
      }
      out.push(p);
    }
    return out;
  }, [indexedProducts, barcodeMap, activeTab, quickFilter, deferredSearch, nowMs]);

  const visibleProducts = useMemo(
    () => filteredProducts.slice(0, visibleLimit),
    [filteredProducts, visibleLimit],
  );

  // Pre-compute alternatives counts grouped by normalized activeIngredient+dosageForm in O(N)
  const alternativesCountMap = useMemo(() => {
    const inStockBuckets = new Map<string, number>();
    for (const p of products) {
      if (p.stockQty <= 0) continue;
      const ing = normalizeText(p.activeIngredient);
      const form = normalizeText(p.dosageForm);
      if (!ing) continue;
      const key = `${ing}__${form}`;
      inStockBuckets.set(key, (inStockBuckets.get(key) || 0) + 1);
    }

    const counts: Record<string, number> = {};
    for (const p of products) {
      const ing = normalizeText(p.activeIngredient);
      const form = normalizeText(p.dosageForm);
      if (!ing) {
        counts[p.id] = 0;
        continue;
      }
      const total = inStockBuckets.get(`${ing}__${form}`) || 0;
      counts[p.id] = Math.max(0, total - (p.stockQty > 0 ? 1 : 0));
    }
    return counts;
  }, [products]);

  const selectedProduct = selectedProductId
    ? productById.get(selectedProductId) || null
    : null;

  // Lazy-load verified box photos ONLY for currently visible cards and open views
  useEffect(() => {
    if (!productsLoaded) return;
    const pool = new Map<string, Product>();

    for (const p of visibleProducts) {
      pool.set(p.id, p);
    }
    if (selectedProduct) {
      pool.set(selectedProduct.id, selectedProduct);
      for (const alt of findSmartAlternatives(selectedProduct, products, nowMs)) {
        pool.set(alt.id, alt);
      }
    }
    if (altTarget) {
      pool.set(altTarget.id, altTarget);
      for (const alt of findSmartAlternatives(altTarget, products, nowMs)) {
        pool.set(alt.id, alt);
      }
    }
    if (activeTab === 'price_editor') {
      for (const p of products.slice(0, 50)) {
        pool.set(p.id, p);
      }
    }

    const needed = Array.from(pool.values())
      .filter(
        (p) =>
          p.imageUrl.startsWith('media:') &&
          !isOutdatedOrMockupImage(p.imageUrl) &&
          !mediaMap[p.id],
      )
      .map((p) => ({ id: p.id, ref: p.imageUrl }));

    if (needed.length === 0) return;

    let cancelled = false;
    void loadProductMediaMap(needed).then((fetched) => {
      if (cancelled || Object.keys(fetched).length === 0) return;
      setMediaMap((prev) => ({ ...prev, ...fetched }));
    });

    return () => {
      cancelled = true;
    };
  }, [
    productsLoaded,
    visibleProducts,
    selectedProduct,
    altTarget,
    activeTab,
    products,
    nowMs,
    mediaMap,
  ]);

  const pendingOrdersCount = orders.filter(
    (o) => o.status === 'pending_rx_review',
  ).length;
  const unreadNotificationsCount = notifications.filter((n) => !n.isRead).length;

  function addToBasket(product: Product, quantityToAdd = 1) {
    if (product.stockQty <= 0) return;
    setBasket((prev) => {
      const idx = prev.findIndex((i) => i.product.id === product.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = {
          ...copy[idx],
          quantity: copy[idx].quantity + quantityToAdd,
        };
        return copy;
      }
      return [...prev, { product, quantity: quantityToAdd }];
    });
  }

  function updateBasketQty(productId: string, delta: number) {
    setBasket((prev) =>
      prev
        .map((item) =>
          item.product.id === productId
            ? { ...item, quantity: item.quantity + delta }
            : item,
        )
        .filter((item) => item.quantity > 0),
    );
  }

  function removeBasketItem(productId: string) {
    setBasket((prev) => prev.filter((item) => item.product.id !== productId));
  }

  async function handleSubmitInAppOrder(payload: {
    customerName: string;
    customerPhone: string;
    deliveryAddress: string;
    prescriptionRef: string;
    notes: string;
    totalKwd: number;
    itemCount: number;
  }) {
    if (!profile || basket.length === 0) return;
    const lineItems = basket.map((entry) => {
      const pricing = getActiveDiscountInfo(entry.product, nowMs);
      return {
        productId: entry.product.id,
        nameAr: entry.product.nameAr,
        barcode: entry.product.barcode,
        quantity: entry.quantity,
        unitPriceKwd: pricing.effectivePrice,
        dispensingType: resolveDispensingType(entry.product),
        requiresFridge: entry.product.requiresFridge,
      };
    });

    await createInAppOrder({
      customerName: payload.customerName,
      customerPhone: payload.customerPhone,
      deliveryAddress: payload.deliveryAddress,
      prescriptionRef: payload.prescriptionRef,
      notes: payload.notes,
      items: lineItems,
      totalKwd: payload.totalKwd,
      userProfile: profile,
    });

    await logActivity(
      profile,
      'order_logged',
      `إنشاء طلب داخل التطبيق (${payload.customerName} · ${payload.itemCount} صنف · ${formatKwd(payload.totalKwd)})`,
    ).catch(() => {});

    setBasket([]);
  }

  async function handleToggleFavorite(product: Product) {
    if (!profile) return;
    try {
      await toggleProductFavorite(product.id, !product.isFavorite, profile.uid);
    } catch (err) {
      setWorkspaceError(
        extractUserFriendlyError(
          err,
          'تعذر تحديث قائمة المفضلة حالياً (تأكد من صلاحية التعديل أو حصة السحابة).',
        ),
      );
    }
  }

  async function handleQuickPhoto(product: Product, file: File) {
    if (!profile || !canEditPrices) return;
    const res = await saveProductQuickPhoto(product.id, file, profile.uid);
    setMediaMap((prev) => ({ ...prev, [product.id]: res.dataUrl }));
    await logActivity(
      profile,
      'product_edit',
      `تحديث صورة علبة الصنف: ${product.nameAr}`,
    ).catch(() => {});
  }

  async function handleDeleteProduct(product: Product) {
    if (!profile || !canDeleteProducts) return;
    setWorkspaceError('');
    try {
      await removeProduct(product.id, isOwner, {
        imageUrl: product.imageUrl,
        hasCost: isOwner && costMap[product.id] !== undefined,
      });
      setProducts((prev) => prev.filter((p) => p.id !== product.id));
      setMediaMap((prev) => {
        if (!prev[product.id]) return prev;
        const copy = { ...prev };
        delete copy[product.id];
        return copy;
      });
      if (selectedProductId === product.id) {
        goBack();
      }
      await logActivity(
        profile,
        'product_delete',
        `حذف صنف: ${product.nameAr} (${product.barcode})`,
      ).catch(() => {});
    } catch (err) {
      const msg = extractUserFriendlyError(
        err,
        'تعذر حذف الصنف من السحابة حالياً، يرجى المحاولة مرة أخرى.',
      );
      setWorkspaceError(msg);
      throw new Error(msg);
    }
  }

  async function handleSeedCatalog() {
    if (!profile || !canAddProducts) return;
    setSeeding(true);
    try {
      const count = await seedInitialCatalog(profile.uid);
      await logActivity(
        profile,
        'product_add',
        `تحميل كتالوج الصيدلية الافتراضي (${count} أصناف)`,
      ).catch(() => {});
    } finally {
      setSeeding(false);
    }
  }

  if (!profile) return null;

  const sidebarTabs: Array<{
    key: SidebarTabKey;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    visible: boolean;
    badge?: number;
  }> = [
    {
      key: 'search',
      label: 'البحث السريع والكول سنتر',
      icon: Search,
      visible: true,
    },
    {
      key: 'favorites',
      label: 'المفضلة طلباً',
      icon: Heart,
      visible: true,
    },
    {
      key: 'orders',
      label: 'الطلبات ومراجعة الوصفات',
      icon: ClipboardList,
      visible: canViewOrders,
      badge: pendingOrdersCount,
    },
    {
      key: 'price_editor',
      label: 'تعديل الأسعار والأصناف',
      icon: Tags,
      visible: canEditPrices,
    },
    {
      key: 'excel',
      label: 'استيراد الأصناف (Excel / CSV)',
      icon: FileSpreadsheet,
      visible: canManageExcel,
    },
    {
      key: 'admin',
      label: isOwner ? 'إدارة الموظفين والإعدادات' : 'سجل النشاطات',
      icon: Settings,
      visible: canViewAdminOrLogs,
    },
  ];

  const visibleTabs = sidebarTabs.filter((t) => t.visible);

  const showBreadcrumbs =
    navHistory.length > 0 ||
    activeTab !== 'search' ||
    quickFilter !== 'all' ||
    Boolean(selectedProduct);

  return (
    <div
      onTouchStart={(e) => {
        const t = e.touches[0];
        if (!t) return;
        if (t.clientX >= window.innerWidth - 42) {
          edgeSwipeStart.current = { x: t.clientX, y: t.clientY };
        } else {
          edgeSwipeStart.current = null;
        }
      }}
      onTouchEnd={(e) => {
        if (!edgeSwipeStart.current) return;
        const t = e.changedTouches[0];
        if (!t) return;
        const deltaX = edgeSwipeStart.current.x - t.clientX;
        const deltaY = Math.abs(edgeSwipeStart.current.y - t.clientY);
        if (deltaX > 45 && deltaY < 60) {
          setDrawerOpen(true);
        }
        edgeSwipeStart.current = null;
      }}
      className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col"
    >
      {/* Slide-out Swipe Drawer */}
      <SwipeDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        settings={settings}
        userRole={profile.role}
        effectivePermissions={effectivePermissions}
        activeTab={activeTab}
        quickFilter={quickFilter}
        products={products}
        pendingOrdersCount={pendingOrdersCount}
        nowMs={nowMs}
        onSelectTab={(tab) =>
          navigateTo({ tab, selectedProductId: null })
        }
        onSelectCategory={(filter) =>
          navigateTo({ tab: 'search', filter, selectedProductId: null })
        }
      />

      {/* Sticky Top Header */}
      <header className="sticky top-0 z-30 h-16 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 sm:px-6 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="فتح قائمة الأقسام والتصنيفات"
            title="فتح الأقسام والتصنيفات (أو اسحب من يمين الشاشة)"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer shrink-0"
          >
            <Menu className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={() => navigateTo({ tab: 'search', filter: 'all', selectedProductId: null })}
            className="flex items-center gap-2 min-w-0 cursor-pointer text-right"
          >
            <div
              className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${theme.badgeSolid}`}
            >
              <Cross className="w-5 h-5" />
            </div>
            <span className="text-sm sm:text-lg font-extrabold tracking-tight text-slate-900 dark:text-slate-100 truncate">
              {settings.appName}
            </span>
          </button>
        </div>

        <div className="hidden md:flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 truncate">
          <span className="font-bold text-slate-900 dark:text-slate-100 truncate">
            {profile.displayName}
          </span>
          <span aria-hidden="true">·</span>
          <span className={`font-semibold whitespace-nowrap ${theme.primaryText}`}>
            {isOwner ? 'المدير العام (مالك الصيدلية)' : 'موظف الصيدلية'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 relative">
          {/* In-App Notifications Bell */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setNotifOpen((prev) => !prev)}
              aria-label="التنبيهات الداخلية"
              className="relative inline-flex items-center justify-center p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
            >
              <Bell className="w-4 h-4" />
              {unreadNotificationsCount > 0 && (
                <span className="absolute -top-1 -left-1 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold font-mono-num flex items-center justify-center">
                  {unreadNotificationsCount > 9 ? '9+' : unreadNotificationsCount}
                </span>
              )}
            </button>

            {notifOpen && (
              <div className="absolute left-0 top-12 w-80 max-w-[90vw] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-xl z-40 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
                    التنبيهات الداخلية ({unreadNotificationsCount})
                  </span>
                  {unreadNotificationsCount > 0 && (
                    <button
                      type="button"
                      onClick={() => void markAllNotificationsRead(notifications)}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 hover:underline cursor-pointer"
                    >
                      <CheckCheck className="w-3.5 h-3.5" />
                      قراءة الكل
                    </button>
                  )}
                </div>

                <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                  {notifications.length === 0 ? (
                    <p className="p-4 text-xs text-slate-400 text-center">
                      لا توجد إشعارات حالياً
                    </p>
                  ) : (
                    notifications.slice(0, 10).map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => {
                          if (!n.isRead) void markNotificationRead(n.id);
                          if (canViewOrders) {
                            navigateTo({ tab: 'orders', selectedProductId: null });
                          } else {
                            setNotifOpen(false);
                          }
                        }}
                        className={`w-full text-right p-3 text-xs space-y-1 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer ${
                          n.isRead ? 'opacity-75' : 'bg-emerald-50/40 dark:bg-emerald-950/20'
                        }`}
                      >
                        <p className="font-bold text-slate-900 dark:text-slate-100">
                          {n.title}
                        </p>
                        <p className="text-[11px] text-slate-600 dark:text-slate-300 line-clamp-2">
                          {n.body}
                        </p>
                        {n.createdAt?.toMillis && (
                          <p className="text-[10px] text-slate-400">
                            {formatArabicDateTime(n.createdAt.toMillis())}
                          </p>
                        )}
                      </button>
                    ))
                  )}
                </div>

                {canViewOrders && (
                  <button
                    type="button"
                    onClick={() =>
                      navigateTo({ tab: 'orders', selectedProductId: null })
                    }
                    className="w-full py-2.5 text-center text-xs font-bold text-emerald-700 dark:text-emerald-300 bg-slate-50 dark:bg-slate-800/70 border-t border-slate-200 dark:border-slate-800 hover:bg-slate-100 cursor-pointer"
                  >
                    فتح صفحة الطلبات ومراجعة الوصفات
                  </button>
                )}
              </div>
            )}
          </div>

          <PWAInstallButton compact appName={settings.appName} />

          <button
            type="button"
            onClick={onToggleDark}
            aria-label="تبديل الوضع الليلي والنهاري"
            className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            {darkMode ? (
              <>
                <Sun className="w-4 h-4 text-amber-400" />
                <span className="hidden sm:inline">نهاري</span>
              </>
            ) : (
              <>
                <Moon className="w-4 h-4 text-slate-600" />
                <span className="hidden sm:inline">ليلي</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => void logout()}
            className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-xs font-semibold text-rose-700 dark:text-rose-300 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <LogOut className="w-4 h-4" />
            <span className="hidden sm:inline">خروج</span>
          </button>
        </div>
      </header>

      {/* Mobile Navigation Tabs */}
      <nav className="lg:hidden bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 py-2 flex items-center gap-1.5 overflow-x-auto">
        {visibleTabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.key && !selectedProduct;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() =>
                navigateTo({ tab: tab.key, selectedProductId: null })
              }
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                active
                  ? theme.badgeSolid
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="w-4 h-4" />
              {tab.label}
              {typeof tab.badge === 'number' && tab.badge > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-mono-num">
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="flex-1 flex">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex w-64 shrink-0 bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 flex-col p-4 gap-1.5">
          {visibleTabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.key && !selectedProduct;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() =>
                  navigateTo({ tab: tab.key, selectedProductId: null })
                }
                className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg text-xs font-bold transition-colors cursor-pointer text-right whitespace-nowrap ${
                  active
                    ? `${theme.softBg} ${theme.softText} border ${theme.softBorder}`
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70 border border-transparent'
                }`}
              >
                <span className="inline-flex items-center gap-2.5 truncate">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{tab.label}</span>
                </span>
                {typeof tab.badge === 'number' && tab.badge > 0 && (
                  <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-mono-num">
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}

          <div className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-800 space-y-1">
            <p className="text-[11px] font-bold text-slate-400 px-2 mb-1.5">
              التصنيف السريع
            </p>
            {(
              [
                { key: 'otc', label: 'بدون وصفة (OTC)' },
                { key: 'prescription', label: 'يتطلب وصفة طبية' },
                { key: 'controlled', label: 'خاضع للرقابة' },
                { key: 'fridge', label: '❄️ أدوية ثلاجة' },
                { key: 'offers', label: 'العروض الحالية' },
              ] as const
            ).map((cat) => (
              <button
                key={cat.key}
                type="button"
                onClick={() =>
                  navigateTo({
                    tab: 'search',
                    filter: cat.key,
                    selectedProductId: null,
                  })
                }
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                  activeTab === 'search' &&
                  quickFilter === cat.key &&
                  !selectedProduct
                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                    : 'text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                }`}
              >
                <span>{cat.label}</span>
                <span className="font-mono-num text-[11px]">
                  {cat.key === 'offers'
                    ? products.filter(
                        (p) => getActiveDiscountInfo(p, nowMs).hasActiveDiscount,
                      ).length
                    : cat.key === 'fridge'
                      ? products.filter((p) => p.requiresFridge).length
                      : products.filter(
                          (p) => resolveDispensingType(p) === cat.key,
                        ).length}
                </span>
              </button>
            ))}
          </div>
        </aside>

        {/* Main Workspace Content */}
        <main className="flex-1 min-w-0 p-4 sm:p-6 space-y-4">
          {workspaceError && (
            <div className="rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 px-4 py-3 flex items-center justify-between gap-3 text-xs font-semibold text-rose-700 dark:text-rose-200">
              <span>{workspaceError}</span>
              <button
                type="button"
                onClick={() => setWorkspaceError('')}
                aria-label="إغلاق التنبيه"
                className="p-1 rounded-md hover:bg-rose-100 dark:hover:bg-rose-900/50 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Persistent Contextual Breadcrumbs + Clear Back Arrow */}
          {showBreadcrumbs && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={goBack}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 font-bold cursor-pointer ml-2"
                >
                  <ArrowRight className="w-3.5 h-3.5" />
                  رجوع
                </button>

                <button
                  type="button"
                  onClick={() =>
                    navigateTo({
                      tab: 'search',
                      filter: 'all',
                      selectedProductId: null,
                    })
                  }
                  className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400 hover:text-emerald-700 cursor-pointer"
                >
                  <Home className="w-3.5 h-3.5" />
                  <span>الرئيسية</span>
                </button>

                <ChevronLeft className="w-3.5 h-3.5 text-slate-400" />

                <button
                  type="button"
                  onClick={() =>
                    navigateTo({ tab: activeTab, selectedProductId: null })
                  }
                  className={`cursor-pointer ${
                    quickFilter === 'all' && !selectedProduct
                      ? 'font-bold text-slate-900 dark:text-slate-100'
                      : 'text-slate-500 dark:text-slate-400 hover:text-emerald-700'
                  }`}
                >
                  {TAB_LABELS[activeTab]}
                </button>

                {(activeTab === 'search' || activeTab === 'favorites') &&
                  quickFilter !== 'all' && (
                    <>
                      <ChevronLeft className="w-3.5 h-3.5 text-slate-400" />
                      <button
                        type="button"
                        onClick={() => navigateTo({ selectedProductId: null })}
                        className={`cursor-pointer ${
                          !selectedProduct
                            ? 'font-bold text-emerald-700 dark:text-emerald-300'
                            : 'text-slate-500 dark:text-slate-400 hover:text-emerald-700'
                        }`}
                      >
                        {FILTER_LABELS[quickFilter]}
                      </button>
                    </>
                  )}

                {selectedProduct && (
                  <>
                    <ChevronLeft className="w-3.5 h-3.5 text-slate-400" />
                    <span className="font-bold text-slate-900 dark:text-slate-100 truncate max-w-[200px] sm:max-w-xs">
                      {selectedProduct.nameAr}
                    </span>
                  </>
                )}
              </div>
            </div>
          )}

          {(activeTab === 'search' || activeTab === 'favorites') && (
            <div className="flex flex-col lg:flex-row gap-6 items-start">
              {/* Right 70%: Product Detail View OR Search/Filters/Results */}
              <div className="w-full lg:w-[70%] space-y-4">
                {selectedProduct ? (
                  <Suspense
                    fallback={
                      <div className="p-8 text-center text-xs font-semibold text-slate-500">
                        جاري تحميل تفاصيل الصنف...
                      </div>
                    }
                  >
                    <ProductDetailView
                      product={selectedProduct}
                      resolvedMediaUrl={mediaMap[selectedProduct.id]}
                      costPriceKwd={
                        isOwner ? costMap[selectedProduct.id] : undefined
                      }
                      isOwner={isOwner}
                      alternatives={findSmartAlternatives(
                        selectedProduct,
                        products,
                        nowMs,
                      )}
                      mediaMap={mediaMap}
                      nowMs={nowMs}
                      canEdit={canEditPrices}
                      primaryBtnClass={theme.primaryBg}
                      onBack={goBack}
                      onAddToBasket={(p, qty) => addToBasket(p, qty)}
                      onSelectProduct={(p) =>
                        navigateTo({ selectedProductId: p.id })
                      }
                      onToggleFavorite={handleToggleFavorite}
                      onQuickPhoto={
                        canEditPrices ? handleQuickPhoto : undefined
                      }
                      onEdit={(p) => {
                        setEditingProduct(p);
                        setFormOpen(true);
                      }}
                    />
                  </Suspense>
                ) : (
                  <>
                    {/* Search Bar + High-Speed Barcode Scanner + AI Buttons */}
                    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
                      <div className="flex flex-col xl:flex-row gap-2.5">
                        <div className="relative flex-1">
                          <Search className="w-5 h-5 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            ref={searchInputRef}
                            type="text"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                const code = searchQuery.replace(/\s+/g, '').trim();
                                const direct = code ? barcodeMap.get(code) : undefined;
                                if (direct) {
                                  navigateTo({ selectedProductId: direct.id });
                                }
                              }
                            }}
                            placeholder="ابحث بالاسم التجاري، المادة الفعالة، أو امسح الباركود مباشرة..."
                            className={`w-full pr-11 pl-20 py-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 ${theme.ringFocus}`}
                          />
                          <button
                            type="button"
                            onClick={() => {
                              setSearchQuery('');
                              searchInputRef.current?.focus();
                            }}
                            title="مسح سريع (Esc)"
                            className="absolute left-2.5 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-200/80 dark:bg-slate-700 text-[11px] font-mono-num font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-300 dark:hover:bg-slate-600 cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                            Esc
                          </button>
                        </div>

                        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setPastedAiImage(null);
                              setAiMode('barcode');
                              setAiOpen(true);
                            }}
                            className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3.5 py-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap"
                          >
                            <ScanBarcode className="w-4 h-4 text-emerald-600 shrink-0" />
                            قارئ الباركود
                          </button>

                          {canUseAi && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setPastedAiImage(null);
                                  setAiMode('box');
                                  setAiOpen(true);
                                }}
                                className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3.5 py-3 rounded-xl border text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${theme.softBg} ${theme.softBorder} ${theme.softText}`}
                              >
                                <Camera className="w-4 h-4 shrink-0" />
                                تصوير علبة
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setPastedAiImage(null);
                                  setAiMode('prescription');
                                  setAiOpen(true);
                                }}
                                className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3.5 py-3 rounded-xl text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${theme.primaryBg}`}
                              >
                                <FileText className="w-4 h-4 shrink-0" />
                                تحليل روشتة / MOH
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Quick Filters + Add Product Button */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
                          {QUICK_FILTERS.map((f) => (
                            <button
                              key={f.key}
                              type="button"
                              onClick={() => navigateTo({ filter: f.key })}
                              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                                quickFilter === f.key
                                  ? `bg-white dark:bg-slate-900 shadow-xs ${theme.primaryText}`
                                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                              }`}
                            >
                              {f.label}
                            </button>
                          ))}
                        </div>

                        {canAddProducts && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingProduct(null);
                              setFormOpen(true);
                            }}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0"
                          >
                            <Plus className="w-4 h-4" />
                            إضافة صنف جديد
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Results Header */}
                    <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 px-1">
                      <span>
                        {activeTab === 'favorites'
                          ? 'الأصناف المفضلة والأكثر طلباً'
                          : `نتائج البحث والمخزون السحابي — ${FILTER_LABELS[quickFilter]}`}
                      </span>
                      <span className="font-mono-num">
                        عرض {visibleProducts.length} من {filteredProducts.length} صنف
                      </span>
                    </div>

                    {/* Product Cards List */}
                    {!productsLoaded ? (
                      <div className="space-y-3">
                        {[1, 2, 3].map((n) => (
                          <div
                            key={n}
                            className="h-32 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 animate-pulse"
                          />
                        ))}
                      </div>
                    ) : products.length === 0 ? (
                      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center space-y-4">
                        <Database className="w-10 h-10 text-emerald-600 dark:text-emerald-400 mx-auto" />
                        <div className="space-y-1">
                          <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                            قاعدة بيانات الصيدلية فارغة حالياً
                          </h2>
                          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                            {canAddProducts
                              ? 'يمكنك تحميل كتالوج الصيدلية الافتراضي (10 أصناف طبية) أو استيراد آلاف الأصناف من ملف Excel / CSV.'
                              : 'يرجى التواصل مع المدير العام لتحميل قائمة الأصناف والأسعار.'}
                          </p>
                        </div>
                        {canAddProducts && (
                          <button
                            type="button"
                            disabled={seeding}
                            onClick={handleSeedCatalog}
                            className={`inline-flex items-center gap-2 px-5 py-2.5 rounded-lg disabled:opacity-60 text-xs font-bold cursor-pointer ${theme.primaryBg}`}
                          >
                            <Plus className="w-4 h-4" />
                            {seeding
                              ? 'جاري تحميل الكتالوج...'
                              : 'تحميل كتالوج الصيدلية الافتراضي (10 أصناف)'}
                          </button>
                        )}
                      </div>
                    ) : filteredProducts.length === 0 ? (
                      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center space-y-2">
                        <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                          لا توجد أصناف مطابقة لبحثك الحالي
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          جرب البحث بالمادة الفعالة أو اضغط Esc لمسح البحث، أو استخدم قارئ الباركود السريع.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {visibleProducts.map((product) => (
                          <ProductCard
                            key={product.id}
                            product={product}
                            resolvedMediaUrl={mediaMap[product.id]}
                            costPriceKwd={
                              isOwner ? costMap[product.id] : undefined
                            }
                            isOwner={isOwner}
                            nowMs={nowMs}
                            canEdit={canEditPrices}
                            canDelete={canDeleteProducts}
                            density={settings.cardDensity}
                            primaryBtnClass={theme.primaryBg}
                            alternativesCount={alternativesCountMap[product.id] || 0}
                            onAddToBasket={(p) => addToBasket(p, 1)}
                            onOpenAlternatives={(p) => setAltTarget(p)}
                            onOpenDetail={(p) =>
                              navigateTo({ selectedProductId: p.id })
                            }
                            onToggleFavorite={handleToggleFavorite}
                            onQuickPhoto={
                              canEditPrices ? handleQuickPhoto : undefined
                            }
                            onEdit={(p) => {
                              setEditingProduct(p);
                              setFormOpen(true);
                            }}
                            onDelete={handleDeleteProduct}
                          />
                        ))}

                        {filteredProducts.length > visibleLimit && (
                          <div className="pt-2 text-center">
                            <button
                              type="button"
                              onClick={() =>
                                setVisibleLimit((prev) => prev + 40)
                              }
                              className="px-6 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
                            >
                              عرض المزيد ({filteredProducts.length - visibleLimit} صنف متبقي)
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}

                {/* Sticky Bottom Pharmacist Safety Warning Bar */}
                <div className="sticky bottom-3 z-20 rounded-xl bg-amber-50 dark:bg-amber-950/90 border border-amber-300 dark:border-amber-700 px-4 py-3 flex items-center gap-2.5 text-xs font-bold text-amber-950 dark:text-amber-100 shadow-sm">
                  <AlertTriangle className="w-5 h-5 shrink-0 text-amber-600 dark:text-amber-400" />
                  <span>
                    تنبيه هام: هذه النتائج للاستعلام والمساعدة في الكول سنتر فقط — يجب مراجعة الصيدلي المناوب قبل صرف أي دواء أو اعتماد البديل
                  </span>
                </div>
              </div>

              {/* Left 30%: Fixed / Sticky Customer Basket */}
              <div className="w-full lg:w-[30%]">
                <CustomerBasket
                  items={basket}
                  nowMs={nowMs}
                  onUpdateQty={updateBasketQty}
                  onRemoveItem={removeBasketItem}
                  onClear={() => setBasket([])}
                  onSubmitOrder={handleSubmitInAppOrder}
                />
              </div>
            </div>
          )}

          {activeTab === 'orders' && canViewOrders && (
            <Suspense
              fallback={
                <div className="p-8 text-center text-xs font-semibold text-slate-500">
                  جاري تحميل الطلبات ومراجعة الوصفات...
                </div>
              }
            >
              <OrdersReviewsView
                profile={profile}
                orders={orders}
                notifications={notifications}
                canReviewRx={canReviewRx}
              />
            </Suspense>
          )}

          {activeTab === 'price_editor' && canEditPrices && (
            <Suspense
              fallback={
                <div className="p-8 text-center text-xs font-semibold text-slate-500">
                  جاري تحميل محرر الأسعار والأصناف السريع...
                </div>
              }
            >
              <QuickPriceEditorView
                profile={profile}
                effectivePermissions={effectivePermissions}
                products={products}
                mediaMap={mediaMap}
                costMap={isOwner ? costMap : {}}
                nowMs={nowMs}
                onQuickPhoto={canEditPrices ? handleQuickPhoto : undefined}
                onImageAttached={(id, dataUrl) =>
                  setMediaMap((prev) => ({ ...prev, [id]: dataUrl }))
                }
                onProductsDeleted={(deletedIds) => {
                  const deletedSet = new Set(deletedIds);
                  setProducts((prev) => prev.filter((p) => !deletedSet.has(p.id)));
                }}
                onImagesWiped={() => setMediaMap({})}
                onAddNew={() => {
                  setEditingProduct(null);
                  setFormOpen(true);
                }}
                onEditFull={(p) => {
                  setEditingProduct(p);
                  setFormOpen(true);
                }}
                onDeleteProduct={handleDeleteProduct}
              />
            </Suspense>
          )}

          {activeTab === 'excel' && canManageExcel && (
            <Suspense
              fallback={
                <div className="p-8 text-center text-xs font-semibold text-slate-500">
                  جاري تحميل مستورد الإكسل الذكي...
                </div>
              }
            >
              <ExcelManagerView
                profile={profile}
                effectivePermissions={effectivePermissions}
                allProducts={products}
                nowMs={nowMs}
                onImagesWiped={() => setMediaMap({})}
                onImageUpdated={(id, dataUrl) =>
                  setMediaMap((prev) => ({ ...prev, [id]: dataUrl }))
                }
              />
            </Suspense>
          )}

          {activeTab === 'admin' && canViewAdminOrLogs && (
            <Suspense
              fallback={
                <div className="p-8 text-center text-xs font-semibold text-slate-500">
                  جاري تحميل إدارة الموظفين والصلاحيات...
                </div>
              }
            >
              <AdminSettingsView
                profile={profile}
                settings={settings}
                products={products}
                costMap={isOwner ? costMap : {}}
              />
            </Suspense>
          )}
        </main>
      </div>

      <BackgroundImportBar />

      {/* Smart Alternatives Modal */}
      {altTarget && (
        <Suspense fallback={null}>
          <SmartAlternativesModal
            targetProduct={altTarget}
            alternatives={findSmartAlternatives(altTarget, products, nowMs)}
            mediaMap={mediaMap}
            nowMs={nowMs}
            onClose={() => setAltTarget(null)}
            onAddToBasket={(p) => addToBasket(p, 1)}
          />
        </Suspense>
      )}

      {/* Add/Edit Product + Image Manager Modal */}
      {canEditPrices && formOpen && (
        <Suspense fallback={null}>
          <ProductFormModal
            key={editingProduct?.id || 'new-product'}
            open={formOpen}
            editingProduct={editingProduct}
            resolvedMediaUrl={editingProduct ? mediaMap[editingProduct.id] : ''}
            isOwner={isOwner}
            initialCostPriceKwd={
              isOwner && editingProduct ? (costMap[editingProduct.id] ?? null) : null
            }
            onClose={() => {
              setFormOpen(false);
              setEditingProduct(null);
            }}
            onSubmit={async (payload) => {
              const savedId = await saveProduct(
                payload,
                profile.uid,
                true,
                isOwner,
                (productId, _ref, dataUrl) => {
                  setMediaMap((prev) => ({ ...prev, [productId]: dataUrl }));
                },
              );
              if (payload.removeImage) {
                setMediaMap((prev) => {
                  if (!prev[savedId]) return prev;
                  const copy = { ...prev };
                  delete copy[savedId];
                  return copy;
                });
              } else if (payload.customImageData) {
                setMediaMap((prev) => ({
                  ...prev,
                  [savedId]: payload.customImageData!.dataUrl,
                }));
              }
              await logActivity(
                profile,
                payload.id ? 'product_edit' : 'product_add',
                `${payload.id ? 'تعديل' : 'إضافة'} صنف: ${payload.nameAr} (${payload.barcode})`,
              ).catch(() => {});
            }}
          />
        </Suspense>
      )}

      {/* High-Speed Barcode + Gemini AI Box/Prescription Analyzer Modal */}
      {aiOpen && (
        <Suspense fallback={null}>
          <AiScannerModal
            open={aiOpen}
            initialMode={canUseAi ? aiMode : 'barcode'}
            initialImage={pastedAiImage}
            allProducts={products}
            barcodeMap={barcodeMap}
            mediaMap={mediaMap}
            nowMs={nowMs}
            canEditStock={canEditPrices}
            operatorUid={profile.uid}
            onClose={() => setAiOpen(false)}
            onAddToBasket={(p) => addToBasket(p, 1)}
            onOpenAlternatives={(p) => setAltTarget(p)}
            onOpenProductDetail={(p) =>
              navigateTo({
                tab: 'search',
                selectedProductId: p.id,
              })
            }
            onLogAiUsage={(mode, summary) => {
              void logActivity(
                profile,
                mode === 'prescription' ? 'ai_rx_scan' : 'ai_box_scan',
                summary,
              ).catch(() => {});
            }}
          />
        </Suspense>
      )}
    </div>
  );
}

function AppShell() {
  const { profile, authReady } = useAuth();
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('saydaliyati_theme') === 'dark';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
      localStorage.setItem('saydaliyati_theme', 'dark');
    } else {
      root.classList.remove('dark');
      localStorage.setItem('saydaliyati_theme', 'light');
    }
  }, [darkMode]);

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center animate-pulse">
            <Cross className="w-6 h-6" />
          </div>
          <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">
            جاري تجهيز النظام...
          </p>
        </div>
      </div>
    );
  }

  if (!profile) {
    return (
      <AuthGate
        darkMode={darkMode}
        onToggleDark={() => setDarkMode((prev) => !prev)}
      />
    );
  }

  return (
    <PharmacyWorkspace
      darkMode={darkMode}
      onToggleDark={() => setDarkMode((prev) => !prev)}
    />
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <ImportQueueProvider>
          <AppShell />
        </ImportQueueProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}
