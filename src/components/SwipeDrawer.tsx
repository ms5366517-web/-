import { useRef } from 'react';
import {
  CheckCircle2,
  ClipboardList,
  Cross,
  FileSpreadsheet,
  FileWarning,
  Heart,
  Layers,
  Pill,
  Search,
  Settings,
  ShieldAlert,
  Snowflake,
  Sparkles,
  Tag,
  Tags,
  X,
} from 'lucide-react';
import {
  PharmacySettings,
  Product,
  QuickFilterKey,
  SidebarTabKey,
  StaffPermissions,
  UserRole,
} from '../types/pharmacy';
import {
  getActiveDiscountInfo,
  resolveDispensingType,
} from '../lib/formatters';
import { getThemeTokens } from '../lib/theme';
import { PWAInstallButton } from './PWAInstallButton';

interface SwipeDrawerProps {
  open: boolean;
  onClose: () => void;
  settings: PharmacySettings;
  userRole: UserRole;
  effectivePermissions: StaffPermissions;
  activeTab: SidebarTabKey;
  quickFilter: QuickFilterKey;
  products: Product[];
  pendingOrdersCount: number;
  nowMs: number;
  onSelectTab: (tab: SidebarTabKey) => void;
  onSelectCategory: (filter: QuickFilterKey) => void;
}

export function SwipeDrawer({
  open,
  onClose,
  settings,
  userRole,
  effectivePermissions,
  activeTab,
  quickFilter,
  products,
  pendingOrdersCount,
  nowMs,
  onSelectTab,
  onSelectCategory,
}: SwipeDrawerProps) {
  const touchStartX = useRef<number | null>(null);
  const theme = getThemeTokens(settings.themeAccent);

  const isOwner = userRole === 'owner';
  const canEditPrices =
    isOwner ||
    effectivePermissions.canEditPrices ||
    effectivePermissions.canAddProducts ||
    effectivePermissions.canDeleteProducts ||
    effectivePermissions.canManageOffers ||
    effectivePermissions.canManageExcel;
  const canViewOrders =
    isOwner ||
    effectivePermissions.canViewOrders ||
    effectivePermissions.canReviewPrescriptions;
  const canExcel = isOwner || effectivePermissions.canManageExcel;
  const canAdmin = isOwner || effectivePermissions.canViewActivityLogs;

  const rawNavItems: Array<{
    key: SidebarTabKey;
    label: string;
    icon: typeof Search;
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
      visible: canExcel,
    },
    {
      key: 'admin',
      label: isOwner
        ? 'الموظفين والصلاحيات والمظهر'
        : 'سجل النشاطات',
      icon: Settings,
      visible: canAdmin,
    },
  ];
  const navItems = rawNavItems.filter((item) => item.visible);

  const categoryItems: Array<{
    key: QuickFilterKey;
    label: string;
    count: number;
    icon: typeof Layers;
  }> = [
    {
      key: 'all',
      label: 'جميع الأصناف',
      count: products.length,
      icon: Layers,
    },
    {
      key: 'otc',
      label: 'بدون وصفة (OTC)',
      count: products.filter((p) => resolveDispensingType(p) === 'otc').length,
      icon: CheckCircle2,
    },
    {
      key: 'prescription',
      label: 'يتطلب وصفة طبية',
      count: products.filter((p) => resolveDispensingType(p) === 'prescription')
        .length,
      icon: FileWarning,
    },
    {
      key: 'controlled',
      label: 'خاضع للرقابة',
      count: products.filter((p) => resolveDispensingType(p) === 'controlled')
        .length,
      icon: ShieldAlert,
    },
    {
      key: 'fridge',
      label: '❄️ أدوية ثلاجة (2°C-8°C)',
      count: products.filter((p) => p.requiresFridge).length,
      icon: Snowflake,
    },
    {
      key: 'offers',
      label: 'العروض والخصومات الحالية',
      count: products.filter(
        (p) => getActiveDiscountInfo(p, nowMs).hasActiveDiscount,
      ).length,
      icon: Tag,
    },
    {
      key: 'medicines',
      label: 'الأدوية',
      count: products.filter((p) => p.category === 'medicines').length,
      icon: Pill,
    },
    {
      key: 'skincare',
      label: 'العناية بالبشرة (Skincare)',
      count: products.filter((p) => p.category === 'skincare').length,
      icon: Sparkles,
    },
    {
      key: 'vitamins',
      label: 'الفيتامينات والمكملات',
      count: products.filter((p) => p.category === 'vitamins').length,
      icon: Heart,
    },
    {
      key: 'other',
      label: 'أصناف ومستلزمات أخرى',
      count: products.filter((p) => p.category === 'other').length,
      icon: Layers,
    },
  ];

  return (
    <div
      className={`fixed inset-0 z-50 transition-opacity duration-200 ${
        open ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
      }`}
      aria-hidden={!open}
    >
      {/* Backdrop */}
      <div
        onClick={onClose}
        className="absolute inset-0 bg-slate-950/50 backdrop-blur-[2px]"
      />

      {/* Slide-out RTL Drawer from Right Side */}
      <aside
        onTouchStart={(e) => {
          touchStartX.current = e.touches[0]?.clientX ?? null;
        }}
        onTouchEnd={(e) => {
          if (touchStartX.current === null) return;
          const endX = e.changedTouches[0]?.clientX ?? touchStartX.current;
          if (endX - touchStartX.current > 55) {
            onClose();
          }
          touchStartX.current = null;
        }}
        className={`absolute top-0 right-0 bottom-0 w-80 max-w-[85vw] bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col transition-transform duration-200 ease-out ${
          open ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${theme.badgeSolid}`}
            >
              <Cross className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
                {settings.appName}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                {settings.subtitle}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق القائمة"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-6">
          {/* Primary Sections */}
          <div className="space-y-1.5">
            <p className="text-[11px] font-bold text-slate-400 dark:text-slate-500 px-2">
              أقسام النظام
            </p>
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    onSelectTab(item.key);
                    onClose();
                  }}
                  className={`w-full min-h-[44px] flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl text-xs font-bold transition-colors cursor-pointer text-right ${
                    isActive
                      ? `${theme.softBg} ${theme.softText} border ${theme.softBorder}`
                      : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 border border-transparent'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5 truncate">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {typeof item.badge === 'number' && item.badge > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-mono-num">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Dispensing & Smart Categories */}
          <div className="space-y-1.5">
            <p className="text-[11px] font-bold text-slate-400 dark:text-slate-500 px-2">
              التصنيفات الدوائية والسريرية
            </p>
            {categoryItems.map((cat) => {
              const Icon = cat.icon;
              const isSelected =
                (activeTab === 'search' || activeTab === 'favorites') &&
                quickFilter === cat.key;
              return (
                <button
                  key={cat.key}
                  type="button"
                  onClick={() => {
                    onSelectCategory(cat.key);
                    onClose();
                  }}
                  className={`w-full min-h-[44px] flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                    isSelected
                      ? `${theme.softBg} ${theme.softText} border ${theme.softBorder}`
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-transparent'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5 truncate">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{cat.label}</span>
                  </span>
                  <span className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                    {cat.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
          <PWAInstallButton appName={settings.appName} />
          <p className="text-[11px] text-center text-slate-400 dark:text-slate-500">
            اسحب من حافة الشاشة اليمنى لفتح القائمة في أي وقت
          </p>
        </div>
      </aside>
    </div>
  );
}
