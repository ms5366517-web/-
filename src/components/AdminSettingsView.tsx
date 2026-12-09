import React, { useEffect, useMemo, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  updateProfile,
} from 'firebase/auth';
import {
  Activity,
  BarChart3,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  Lock,
  Palette,
  Shield,
  SlidersHorizontal,
  Trash2,
  TrendingUp,
  UserCheck,
  UserPlus,
  UserX,
  Users,
} from 'lucide-react';
import {
  ActivityLog,
  CardDensity,
  DEFAULT_STAFF_PERMISSIONS,
  PharmacySettings,
  Product,
  StaffInvite,
  StaffPermissions,
  ThemeAccentKey,
  UserProfile,
  UserRole,
} from '../types/pharmacy';
import {
  BOOTSTRAPPED_OWNER_EMAIL,
  createSecondaryAuth,
} from '../lib/firebase';
import {
  createOrUpdateUserByOwner,
  createStaffInvite,
  deleteStaffInvite,
  logActivity,
  savePharmacySettings,
  subscribeActivityLogs,
  subscribeStaffInvites,
  subscribeStaffUsers,
  updateStaffInviteStatus,
  updateUserRoleOrStatus,
} from '../lib/pharmacyService';
import { formatArabicDateTime, formatKwd } from '../lib/formatters';
import { resolveEffectivePermissions, THEME_ACCENTS } from '../lib/theme';

interface AdminSettingsViewProps {
  profile: UserProfile;
  settings: PharmacySettings;
  products: Product[];
  costMap: Record<string, number>;
}

const PERMISSION_LABELS: Array<{ key: keyof StaffPermissions; label: string }> = [
  { key: 'canAddProducts', label: 'إضافة وتعديل الأصناف' },
  { key: 'canDeleteProducts', label: 'حذف الأصناف (فردي وجماعي)' },
  { key: 'canEditPrices', label: 'تعديل الأسعار والمخزون' },
  { key: 'canManageExcel', label: 'رفع ملفات الإكسل (Excel / CSV)' },
  { key: 'canReviewPrescriptions', label: 'مراجعة واعتماد الوصفات الطبية' },
  { key: 'canManageOffers', label: 'إدارة العروض والخصومات' },
  { key: 'canViewOrders', label: 'الاطلاع على الطلبات' },
  { key: 'canUseAi', label: 'الماسح والذكاء الاصطناعي' },
  { key: 'canViewActivityLogs', label: 'عرض سجل النشاطات' },
];

function PermissionToggleSwitch({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={onChange}
      className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
        checked
          ? 'bg-emerald-50/70 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-slate-900 dark:text-slate-100'
          : 'bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400'
      }`}
    >
      <span className="truncate text-right">{label}</span>
      <span
        dir="ltr"
        className={`w-9 h-5 rounded-full p-0.5 transition-colors flex items-center shrink-0 ${
          checked ? 'bg-emerald-600 justify-end' : 'bg-slate-300 dark:bg-slate-600 justify-start'
        }`}
      >
        <span className="w-4 h-4 rounded-full bg-white shadow-xs" />
      </span>
    </button>
  );
}

export function AdminSettingsView({
  profile,
  settings,
  products,
  costMap,
}: AdminSettingsViewProps) {
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [invites, setInvites] = useState<StaffInvite[]>([]);
  const [logs, setLogs] = useState<ActivityLog[]>([]);

  const [appName, setAppName] = useState(settings.appName);
  const [subtitle, setSubtitle] = useState(settings.subtitle);
  const [themeAccent, setThemeAccent] = useState<ThemeAccentKey>(
    settings.themeAccent,
  );
  const [cardDensity, setCardDensity] = useState<CardDensity>(
    settings.cardDensity,
  );
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsFeedback, setSettingsFeedback] = useState('');

  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<UserRole>('staff');
  const [newPerms, setNewPerms] = useState<StaffPermissions>({
    ...DEFAULT_STAFF_PERMISSIONS,
  });
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [copiedKey, setCopiedKey] = useState('');

  useEffect(() => {
    setAppName(settings.appName);
    setSubtitle(settings.subtitle);
    setThemeAccent(settings.themeAccent);
    setCardDensity(settings.cardDensity);
  }, [settings]);

  const effectivePerms = resolveEffectivePermissions(profile);
  const isOwner = profile.role === 'owner';

  // Super Admin Financial Summary (strictly computed only when isOwner)
  const financeStats = useMemo(() => {
    if (!isOwner) return null;
    let totalCostInventory = 0;
    let totalRetailInventory = 0;
    let totalCostedRetailValue = 0;
    let costedItemsCount = 0;
    const itemProfits: Array<{
      id: string;
      nameAr: string;
      cost: number;
      sell: number;
      qty: number;
      profitTotal: number;
    }> = [];

    for (const p of products) {
      const qty = Math.max(0, p.stockQty || 0);
      totalRetailInventory += (p.priceKwd || 0) * qty;
      const unitCost = costMap[p.id];
      if (typeof unitCost === 'number' && unitCost >= 0) {
        costedItemsCount++;
        totalCostInventory += unitCost * qty;
        totalCostedRetailValue += (p.priceKwd || 0) * qty;
        itemProfits.push({
          id: p.id,
          nameAr: p.nameAr,
          cost: unitCost,
          sell: p.priceKwd,
          qty,
          profitTotal: ((p.priceKwd || 0) - unitCost) * qty,
        });
      }
    }

    const expectedGrossProfit = totalCostedRetailValue - totalCostInventory;
    const marginPercent =
      totalCostedRetailValue > 0
        ? (expectedGrossProfit / totalCostedRetailValue) * 100
        : 0;

    return {
      totalCostInventory,
      totalRetailInventory,
      expectedGrossProfit,
      marginPercent,
      costedItemsCount,
      topProfitProducts: itemProfits
        .sort((a, b) => b.profitTotal - a.profitTotal)
        .slice(0, 6),
    };
  }, [isOwner, products, costMap]);

  useEffect(() => {
    const unsubs: Array<() => void> = [];
    if (isOwner) {
      unsubs.push(subscribeStaffUsers(setUsers));
      unsubs.push(subscribeStaffInvites(setInvites));
    }
    if (isOwner || effectivePerms.canViewActivityLogs) {
      unsubs.push(subscribeActivityLogs(setLogs));
    }
    return () => {
      for (const u of unsubs) u();
    };
  }, [isOwner, effectivePerms.canViewActivityLogs]);

  if (!isOwner && !effectivePerms.canViewActivityLogs) {
    return null;
  }

  const appPortalUrl =
    typeof window !== 'undefined' ? window.location.origin : '';

  async function handleSaveAppearance(e: React.FormEvent) {
    e.preventDefault();
    if (!isOwner) return;
    setSettingsFeedback('');
    setSavingSettings(true);
    try {
      await savePharmacySettings(
        {
          appName: appName.trim() || settings.appName,
          subtitle: subtitle.trim(),
          themeAccent,
          cardDensity,
        },
        profile.uid,
      );
      await logActivity(
        profile,
        'settings_update',
        `تحديث هوية ومظهر البرنامج: ${appName.trim()} (${THEME_ACCENTS[themeAccent].label})`,
      ).catch(() => {});
      setSettingsFeedback(
        'تم حفظ التعديلات وتفعيلها تلقائياً على أجهزة جميع الموظفين فوراً.',
      );
    } catch (err) {
      setSettingsFeedback(
        err instanceof Error ? err.message : 'تعذر حفظ إعدادات الواجهة.',
      );
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleAddStaff(e: React.FormEvent) {
    e.preventDefault();
    if (!isOwner) return;
    setFeedback('');
    const cleanEmail = email.trim().toLowerCase();
    const cleanName = displayName.trim();
    const cleanUser = username.trim() || cleanEmail.split('@')[0];

    if (!cleanName || !cleanEmail) {
      setFeedback('يرجى إدخال اسم الموظف وبريده الإلكتروني.');
      return;
    }

    setSaving(true);
    try {
      await createStaffInvite(
        {
          email: cleanEmail,
          username: cleanUser,
          displayName: cleanName,
          role,
          active: true,
          permissions: newPerms,
        },
        profile.uid,
      );

      let authProvisionMsg = '';
      if (password.trim().length >= 6) {
        const secondary = createSecondaryAuth();
        try {
          const cred = await createUserWithEmailAndPassword(
            secondary.auth,
            cleanEmail,
            password.trim(),
          );
          await updateProfile(cred.user, {
            displayName: cleanName,
          });
          await sendEmailVerification(cred.user).catch(() => {});
          await createOrUpdateUserByOwner({
            uid: cred.user.uid,
            displayName: cleanName,
            username: cleanUser,
            email: cleanEmail,
            role,
            active: true,
            permissions: newPerms,
          });
          authProvisionMsg =
            ' وتم إنشاء الحساب وتطبيق الصلاحيات تلقائياً.';
        } catch (err) {
          const code = (err as { code?: string })?.code;
          if (code === 'auth/operation-not-allowed') {
            authProvisionMsg =
              ' (يمكن للموظف الدخول بحساب Google بهذا البريد فوراً).';
          } else if (code === 'auth/email-already-in-use') {
            authProvisionMsg = ' (البريد مسجل مسبقاً ويمكنه الدخول مباشرة).';
          }
        } finally {
          await secondary.cleanup();
        }
      }

      await logActivity(
        profile,
        'staff_update',
        `إضافة موظف جديد: ${cleanName} (${cleanEmail})`,
      ).catch(() => {});

      setDisplayName('');
      setUsername('');
      setEmail('');
      setPassword('');
      setRole('staff');
      setNewPerms({ ...DEFAULT_STAFF_PERMISSIONS });
      setFeedback(`تم حفظ حساب الموظف بنجاح.${authProvisionMsg}`);
    } catch (err) {
      setFeedback(
        err instanceof Error ? err.message : 'تعذر إضافة حساب الموظف.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function toggleUserActive(u: UserProfile) {
    if (!isOwner || u.email === BOOTSTRAPPED_OWNER_EMAIL || u.uid === profile.uid) return;
    await updateUserRoleOrStatus(u.uid, { active: !u.active });
    await logActivity(
      profile,
      'staff_update',
      `${!u.active ? 'تفعيل' : 'إيقاف'} حساب الموظف: ${u.displayName}`,
    ).catch(() => {});
  }

  async function toggleUserRole(u: UserProfile) {
    if (!isOwner || u.email === BOOTSTRAPPED_OWNER_EMAIL || u.uid === profile.uid) return;
    const nextRole: UserRole = u.role === 'owner' ? 'staff' : 'owner';
    await updateUserRoleOrStatus(u.uid, { role: nextRole });
    await logActivity(
      profile,
      'staff_update',
      `تغيير صلاحية ${u.displayName} إلى ${nextRole === 'owner' ? 'المدير العام' : 'موظف كول سنتر'}`,
    ).catch(() => {});
  }

  async function toggleUserPermission(
    u: UserProfile,
    permKey: keyof StaffPermissions,
  ) {
    if (!isOwner || u.role === 'owner') return;
    const current = resolveEffectivePermissions(u);
    const updated: StaffPermissions = {
      ...current,
      [permKey]: !current[permKey],
    };
    await updateUserRoleOrStatus(u.uid, { permissions: updated });
    await logActivity(
      profile,
      'staff_update',
      `تحديث صلاحيات ${u.displayName} (تم التفعيل تلقائياً على جهازه)`,
    ).catch(() => {});
  }

  async function copyStaffAccessDetails(key: string, name: string, targetEmail: string) {
    const text = `بيانات الدخول — ${settings.appName}\nالموظف: ${name}\nالبريد الإلكتروني: ${targetEmail}\nرابط النظام: ${appPortalUrl}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(''), 2000);
    } catch {
      // ignore clipboard fallback
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
          {isOwner
            ? 'لوحة المدير العام — الصلاحيات والتقارير المالية ومظهر البرنامج'
            : 'سجل النشاطات'}
        </h1>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
          {isOwner
            ? 'تحكم كامل في صلاحيات الموظفين، تقارير التكلفة والأرباح السرية، وتخصيص هوية الصيدلية'
            : 'متابعة سجل العمليات والنشاطات داخل النظام'}
        </p>
      </div>

      {isOwner && financeStats && (
        <section className="bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800/70 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-5 h-5 text-amber-600 dark:text-amber-400" />
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <span>التقارير المالية وأرباح الصيدلية</span>
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-200">
                    <Lock className="w-3 h-3" />
                    للمدير العام فقط
                  </span>
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  سعر الشركة والتكلفة وهوامش الربح مخفية تماماً عن الموظفين والعملاء ({financeStats.costedItemsCount} صنف مسجل له تكلفة)
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-xl bg-amber-50/60 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/60">
              <p className="text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                إجمالي قيمة المخزون بالتكلفة
              </p>
              <p className="text-lg font-extrabold font-mono-num text-slate-900 dark:text-slate-100 mt-1">
                {formatKwd(financeStats.totalCostInventory)}
              </p>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
              <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                إجمالي قيمة المخزون بسعر البيع
              </p>
              <p className="text-lg font-extrabold font-mono-num text-slate-900 dark:text-slate-100 mt-1">
                {formatKwd(financeStats.totalRetailInventory)}
              </p>
            </div>
            <div className="p-3.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60">
              <p className="text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
                الأرباح المتوقعة (للأصناف المسعرة)
              </p>
              <p className="text-lg font-extrabold font-mono-num text-emerald-700 dark:text-emerald-300 mt-1">
                {formatKwd(financeStats.expectedGrossProfit)}
              </p>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
              <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 flex items-center gap-1">
                <TrendingUp className="w-3.5 h-3.5 text-emerald-600" />
                متوسط هامش الربح
              </p>
              <p className="text-lg font-extrabold font-mono-num text-slate-900 dark:text-slate-100 mt-1">
                {financeStats.marginPercent.toFixed(1)}%
              </p>
            </div>
          </div>

          {financeStats.topProfitProducts.length > 0 && (
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
              <table className="w-full text-xs text-right">
                <thead className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                  <tr>
                    <th className="p-2.5">أعلى الأصناف ربحية في المخزون</th>
                    <th className="p-2.5">سعر التكلفة</th>
                    <th className="p-2.5">سعر البيع</th>
                    <th className="p-2.5">الكمية</th>
                    <th className="p-2.5">إجمالي الربح المتوقع</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {financeStats.topProfitProducts.map((item) => (
                    <tr key={item.id}>
                      <td className="p-2.5 font-bold text-slate-900 dark:text-slate-100">
                        {item.nameAr}
                      </td>
                      <td className="p-2.5 font-mono-num text-amber-700 dark:text-amber-300">
                        {formatKwd(item.cost)}
                      </td>
                      <td className="p-2.5 font-mono-num">{formatKwd(item.sell)}</td>
                      <td className="p-2.5 font-mono-num">{item.qty}</td>
                      <td className="p-2.5 font-mono-num font-bold text-emerald-700 dark:text-emerald-300">
                        {formatKwd(item.profitTotal)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {isOwner && (
        <>
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Palette className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  تخصيص اسم الصيدلية وشكل الواجهة للجميع
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  يتحدث الاسم واللون ونمط العرض تلقائياً عند جميع الموظفين فور الحفظ
                </p>
              </div>
            </div>

            <form onSubmit={handleSaveAppearance} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    اسم الصيدلية / البرنامج
                  </label>
                  <input
                    type="text"
                    required
                    value={appName}
                    onChange={(e) => setAppName(e.target.value)}
                    placeholder="صيدليتي — إدارة الصيدلية"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    الوصف المختصر في القائمة الجانبية
                  </label>
                  <input
                    type="text"
                    value={subtitle}
                    onChange={(e) => setSubtitle(e.target.value)}
                    placeholder="نظام إدارة الصيدلية والمتجر الإلكتروني السحابي"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                    لون الواجهة الأساسي
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {(Object.keys(THEME_ACCENTS) as ThemeAccentKey[]).map(
                      (key) => {
                        const tok = THEME_ACCENTS[key];
                        const selected = themeAccent === key;
                        return (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setThemeAccent(key)}
                            className={`inline-flex items-center gap-2 px-3 py-2 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                              selected
                                ? 'border-slate-900 dark:border-white bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                            }`}
                          >
                            <span
                              className={`w-3.5 h-3.5 rounded-full ${tok.swatchClass}`}
                            />
                            {tok.label}
                          </button>
                        );
                      },
                    )}
                  </div>
                </div>

                <div>
                  <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                    كثافة عرض بطاقات الأصناف
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setCardDensity('comfortable')}
                      className={`flex-1 py-2 px-3 rounded-lg border text-xs font-semibold cursor-pointer ${
                        cardDensity === 'comfortable'
                          ? 'border-slate-900 dark:border-white bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      عرض مريح
                    </button>
                    <button
                      type="button"
                      onClick={() => setCardDensity('compact')}
                      className={`flex-1 py-2 px-3 rounded-lg border text-xs font-semibold cursor-pointer ${
                        cardDensity === 'compact'
                          ? 'border-slate-900 dark:border-white bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                          : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      عرض مضغوط سريع
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                {settingsFeedback ? (
                  <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                    {settingsFeedback}
                  </p>
                ) : (
                  <span />
                )}
                <button
                  type="submit"
                  disabled={savingSettings}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-white text-white dark:text-slate-900 text-xs font-bold cursor-pointer disabled:opacity-60"
                >
                  {savingSettings ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <SlidersHorizontal className="w-4 h-4" />
                  )}
                  حفظ وتعميم الشكل للجميع
                </button>
              </div>
            </form>
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <section className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
              <div className="flex items-center gap-2">
                <UserPlus className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  إضافة وتفعيل موظف جديد
                </h2>
              </div>

              <form onSubmit={handleAddStaff} className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    الاسم الكامل
                  </label>
                  <input
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="مثال: أحمد المطيري"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      اسم المستخدم
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="ahmed_cs"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-left"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      الدور الأساسي
                    </label>
                    <select
                      value={role}
                      onChange={(e) => setRole(e.target.value as UserRole)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm"
                    >
                      <option value="staff">موظف صيدلية / كول سنتر</option>
                      <option value="owner">المدير العام (كامل الصلاحيات)</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    البريد الإلكتروني (للدخول عبر Google أو البريد)
                  </label>
                  <input
                    type="email"
                    required
                    dir="ltr"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="staff@pharmacy.kw"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-left"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    كلمة المرور الأولية (اختياري)
                  </label>
                  <input
                    type="password"
                    dir="ltr"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="6 أحرف فأكثر"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-left"
                  />
                </div>

                {role === 'staff' && (
                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2">
                    <span className="block text-xs font-bold text-slate-700 dark:text-slate-300">
                      مفاتيح صلاحيات الموظف المخصصة:
                    </span>
                    <div className="grid grid-cols-1 gap-1.5">
                      {PERMISSION_LABELS.map((item) => (
                        <PermissionToggleSwitch
                          key={item.key}
                          label={item.label}
                          checked={newPerms[item.key]}
                          onChange={() =>
                            setNewPerms((prev) => ({
                              ...prev,
                              [item.key]: !prev[item.key],
                            }))
                          }
                        />
                      ))}
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={saving}
                  className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-bold cursor-pointer"
                >
                  {saving ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4" />
                  )}
                  حفظ وتفعيل حساب الموظف
                </button>

                {feedback && (
                  <p className="text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-lg p-3 leading-relaxed">
                    {feedback}
                  </p>
                )}
              </form>
            </section>

            <section className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  إدارة صلاحيات الموظفين ({users.length})
                </h2>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {users.map((u) => {
                  const isSelfOrRoot =
                    u.uid === profile.uid ||
                    u.email === BOOTSTRAPPED_OWNER_EMAIL;
                  const userPerms = resolveEffectivePermissions(u);
                  const roleLabel =
                    u.role === 'owner' ? 'المدير العام' : 'موظف صيدلية / كول سنتر';

                  return (
                    <div key={u.uid} className="py-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                            {u.displayName}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {u.email} · @{u.username} ·{' '}
                            <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                              {roleLabel}
                            </span>
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              void copyStaffAccessDetails(u.uid, u.displayName, u.email)
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            {copiedKey === u.uid ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                                تم النسخ
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                نسخ بيانات الدخول
                              </>
                            )}
                          </button>

                          {!isSelfOrRoot && (
                            <>
                              <button
                                type="button"
                                onClick={() => void toggleUserRole(u)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                <Shield className="w-3.5 h-3.5" />
                                تبديل الدور
                              </button>

                              <button
                                type="button"
                                onClick={() => void toggleUserActive(u)}
                                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                                  u.active
                                    ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
                                    : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                                }`}
                              >
                                {u.active ? (
                                  <>
                                    <UserX className="w-3.5 h-3.5" />
                                    إيقاف
                                  </>
                                ) : (
                                  <>
                                    <UserCheck className="w-3.5 h-3.5" />
                                    تفعيل
                                  </>
                                )}
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {!isSelfOrRoot && u.role === 'staff' && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                          {PERMISSION_LABELS.map((perm) => (
                            <PermissionToggleSwitch
                              key={perm.key}
                              label={perm.label}
                              checked={userPerms[perm.key]}
                              onChange={() =>
                                void toggleUserPermission(u, perm.key)
                              }
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {invites.length > 0 && (
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                  <h3 className="text-xs font-bold text-slate-600 dark:text-slate-400">
                    سجل الدعوات الداخلية ({invites.length})
                  </h3>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {invites.map((inv) => (
                      <div
                        key={inv.id}
                        className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div>
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            {inv.displayName}
                          </span>{' '}
                          <span className="text-slate-500">({inv.email})</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              void copyStaffAccessDetails(inv.id, inv.displayName, inv.email)
                            }
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-semibold cursor-pointer"
                          >
                            <Copy className="w-3 h-3" />
                            {copiedKey === inv.id ? 'تم النسخ' : 'نسخ الدخول'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void updateStaffInviteStatus(inv.id, !inv.active)
                            }
                            className={`px-2 py-1 rounded font-semibold cursor-pointer ${
                              inv.active
                                ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40'
                                : 'text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40'
                            }`}
                          >
                            {inv.active ? 'مفعل' : 'موقوف'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void deleteStaffInvite(inv.id)}
                            aria-label="حذف الدعوة"
                            className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </div>
        </>
      )}

      {(isOwner || effectivePerms.canViewActivityLogs) && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Activity className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              سجل نشاطات الموظفين والعمليات ({logs.length})
            </h2>
          </div>

          {logs.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              لا توجد نشاطات مسجلة بعد.
            </p>
          ) : (
            <div className="overflow-x-auto max-h-80 overflow-y-auto">
              <table className="w-full text-xs text-right">
                <thead className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 sticky top-0">
                  <tr>
                    <th className="p-2.5">الموظف</th>
                    <th className="p-2.5">الدور</th>
                    <th className="p-2.5">تفاصيل النشاط</th>
                    <th className="p-2.5">الوقت</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {logs.map((log) => (
                    <tr
                      key={log.id}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                    >
                      <td className="p-2.5 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {log.userName}
                      </td>
                      <td className="p-2.5 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {log.userRole === 'owner' ? 'المدير العام' : 'كول سنتر'}
                      </td>
                      <td className="p-2.5 text-slate-700 dark:text-slate-200">
                        {log.summary}
                      </td>
                      <td className="p-2.5 font-mono-num text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {log.createdAt
                          ? formatArabicDateTime(log.createdAt.toMillis())
                          : 'الآن'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
