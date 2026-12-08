import { useMemo, useState } from 'react';
import {
  Bell,
  CheckCheck,
  CheckCircle2,
  Clock,
  FileWarning,
  Loader2,
  PackageCheck,
  ShieldAlert,
  Snowflake,
  XCircle,
} from 'lucide-react';
import {
  AppNotification,
  OrderStatus,
  PharmacyOrder,
  UserProfile,
} from '../types/pharmacy';
import {
  formatArabicDateTime,
  formatKwd,
  getDispensingLabelAr,
  getOrderStatusLabelAr,
} from '../lib/formatters';
import {
  logActivity,
  markAllNotificationsRead,
  markNotificationRead,
  updateInAppOrderStatus,
} from '../lib/pharmacyService';

interface OrdersReviewsViewProps {
  profile: UserProfile;
  orders: PharmacyOrder[];
  notifications: AppNotification[];
  canReviewRx: boolean;
}

type OrderFilter = 'all' | 'pending_rx_review' | 'fridge' | 'controlled' | 'completed';

export function OrdersReviewsView({
  profile,
  orders,
  notifications,
  canReviewRx,
}: OrdersReviewsViewProps) {
  const [filter, setFilter] = useState<OrderFilter>('all');
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);

  const filteredOrders = useMemo(() => {
    return orders.filter((ord) => {
      if (filter === 'pending_rx_review') return ord.status === 'pending_rx_review';
      if (filter === 'fridge') return ord.hasFridge;
      if (filter === 'controlled') return ord.hasControlled;
      if (filter === 'completed') return ord.status === 'completed';
      return true;
    });
  }, [orders, filter]);

  const pendingRxCount = orders.filter(
    (o) => o.status === 'pending_rx_review',
  ).length;
  const unreadCount = notifications.filter((n) => !n.isRead).length;

  async function handleStatusChange(order: PharmacyOrder, nextStatus: OrderStatus) {
    setBusyId(order.id);
    try {
      const note =
        reviewNotes[order.id] ?? order.reviewNote ?? '';
      await updateInAppOrderStatus({
        orderId: order.id,
        orderNumber: order.orderNumber,
        nextStatus,
        reviewNote: note,
        reviewerProfile: profile,
      });
      await logActivity(
        profile,
        nextStatus === 'approved' || nextStatus === 'rejected'
          ? 'rx_reviewed'
          : 'order_logged',
        `تحديث الطلب ${order.orderNumber} إلى ${getOrderStatusLabelAr(nextStatus)}`,
      ).catch(() => {});
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Left/Main 8 cols: Orders & Prescription Reviews Queue */}
      <div className="xl:col-span-8 space-y-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                الطلبات ومراجعة الوصفات الطبية داخل التطبيق
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                متابعة مباشرة لطلبات الكول سنتر والمتجر الإلكتروني دون الحاجة لأي روابط خارجية.
              </p>
            </div>
            {pendingRxCount > 0 && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-700 dark:text-rose-300">
                <Clock className="w-4 h-4" />
                <span className="font-mono-num">{pendingRxCount}</span> بانتظار مراجعة الصيدلي
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            {(
              [
                { key: 'all', label: `الكل (${orders.length})` },
                {
                  key: 'pending_rx_review',
                  label: `مراجعة الوصفة (${pendingRxCount})`,
                },
                {
                  key: 'fridge',
                  label: `❄️ أدوية ثلاجة (${orders.filter((o) => o.hasFridge).length})`,
                },
                {
                  key: 'controlled',
                  label: `خاضع للرقابة (${orders.filter((o) => o.hasControlled).length})`,
                },
                {
                  key: 'completed',
                  label: `مكتملة (${orders.filter((o) => o.status === 'completed').length})`,
                },
              ] as const
            ).map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => setFilter(f.key)}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer whitespace-nowrap ${
                  filter === f.key
                    ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {filteredOrders.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center space-y-2">
            <PackageCheck className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto" />
            <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
              لا توجد طلبات ضمن هذا التبويب حالياً
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              عند تأكيد أي طلب من «طلب العميل الحالي»، سيظهر هنا فوراً مع حالة الوصفة والتبريد.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredOrders.map((order) => {
              const statusTone =
                order.status === 'pending_rx_review'
                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                  : order.status === 'approved'
                    ? 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300'
                    : order.status === 'preparing'
                      ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300'
                      : order.status === 'completed'
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                        : 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300';

              return (
                <article
                  key={order.id}
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono-num text-sm font-extrabold text-slate-900 dark:text-slate-100">
                          {order.orderNumber}
                        </span>
                        <span
                          className={`text-[11px] font-bold px-2.5 py-0.5 rounded-md ${statusTone}`}
                        >
                          {getOrderStatusLabelAr(order.status)}
                        </span>
                        {order.hasControlled && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded bg-purple-700 text-white">
                            <ShieldAlert className="w-3 h-3" />
                            خاضع للرقابة
                          </span>
                        )}
                        {order.hasPrescription && !order.hasControlled && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded bg-rose-600 text-white">
                            <FileWarning className="w-3 h-3" />
                            يتطلب وصفة طبية
                          </span>
                        )}
                        {order.hasFridge && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded bg-sky-600 text-white">
                            <Snowflake className="w-3 h-3" />
                            تبريد 2°C-8°C
                          </span>
                        )}
                      </div>

                      <p className="text-xs text-slate-600 dark:text-slate-300">
                        العميل: <strong>{order.customerName}</strong>
                        {order.customerPhone && (
                          <span className="font-mono-num"> · {order.customerPhone}</span>
                        )}
                        {order.deliveryAddress && ` · ${order.deliveryAddress}`}
                      </p>

                      <p className="text-[11px] text-slate-400">
                        أنشأه: {order.createdByName}
                        {order.createdAt?.toMillis
                          ? ` · ${formatArabicDateTime(order.createdAt.toMillis())}`
                          : ''}
                        {order.prescriptionRef && ` · مرجع الوصفة: ${order.prescriptionRef}`}
                      </p>
                    </div>

                    <span className="text-base font-extrabold font-mono-num text-emerald-700 dark:text-emerald-400">
                      {formatKwd(order.totalKwd)}
                    </span>
                  </div>

                  {/* Order Items Breakdown */}
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60 p-3 space-y-1.5">
                    {order.items.map((item, idx) => (
                      <div
                        key={`${order.id}-${item.productId}-${idx}`}
                        className="flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold text-slate-800 dark:text-slate-200">
                            {item.nameAr}
                          </span>
                          <span className="font-mono-num text-slate-500">
                            × {item.quantity}
                          </span>
                          {item.dispensingType !== 'otc' && (
                            <span className="text-[10px] font-semibold text-rose-600 dark:text-rose-400">
                              ({getDispensingLabelAr(item.dispensingType)})
                            </span>
                          )}
                          {item.requiresFridge && (
                            <span className="text-[10px] font-semibold text-sky-600 dark:text-sky-400">
                              (❄️ ثلاجة)
                            </span>
                          )}
                        </div>
                        <span className="font-mono-num font-semibold text-slate-700 dark:text-slate-300">
                          {formatKwd(item.unitPriceKwd * item.quantity)}
                        </span>
                      </div>
                    ))}
                  </div>

                  {order.notes && (
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      ملاحظات الطلب: {order.notes}
                    </p>
                  )}

                  {order.reviewedByName && (
                    <p className="text-[11px] text-emerald-700 dark:text-emerald-300 font-medium">
                      آخر مراجعة بواسطة: {order.reviewedByName}
                      {order.reviewNote ? ` — "${order.reviewNote}"` : ''}
                    </p>
                  )}

                  {/* Workflow Controls */}
                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <input
                      type="text"
                      value={reviewNotes[order.id] ?? order.reviewNote ?? ''}
                      onChange={(e) =>
                        setReviewNotes((prev) => ({
                          ...prev,
                          [order.id]: e.target.value,
                        }))
                      }
                      placeholder="ملاحظة الصيدلي أو رقم اعتماد الوصفة..."
                      className="flex-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                    />

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {canReviewRx && order.status === 'pending_rx_review' && (
                        <>
                          <button
                            type="button"
                            disabled={busyId === order.id}
                            onClick={() => void handleStatusChange(order, 'approved')}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                          >
                            {busyId === order.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            )}
                            اعتماد الصرف
                          </button>
                          <button
                            type="button"
                            disabled={busyId === order.id}
                            onClick={() => void handleStatusChange(order, 'rejected')}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            رفض / مراجعة
                          </button>
                        </>
                      )}

                      {order.status !== 'preparing' && order.status !== 'completed' && (
                        <button
                          type="button"
                          disabled={busyId === order.id}
                          onClick={() => void handleStatusChange(order, 'preparing')}
                          className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-xs font-semibold cursor-pointer"
                        >
                          بدء التجهيز
                        </button>
                      )}

                      {order.status !== 'completed' && (
                        <button
                          type="button"
                          disabled={busyId === order.id}
                          onClick={() => void handleStatusChange(order, 'completed')}
                          className="px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
                        >
                          إتمام الطلب
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Right 4 cols: Real-time In-App Notifications Feed */}
      <aside className="xl:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3 xl:sticky xl:top-20">
        <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              التنبيهات الفورية ({unreadCount} غير مقروء)
            </h3>
          </div>
          {unreadCount > 0 && (
            <button
              type="button"
              disabled={markingAll}
              onClick={async () => {
                setMarkingAll(true);
                try {
                  await markAllNotificationsRead(notifications);
                } finally {
                  setMarkingAll(false);
                }
              }}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 hover:underline cursor-pointer"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              تحديد الكل كمقروء
            </button>
          )}
        </div>

        <div className="space-y-2 max-h-[65vh] overflow-y-auto">
          {notifications.length === 0 ? (
            <p className="text-xs text-slate-400 py-8 text-center">
              لا توجد إشعارات داخلية بعد.
            </p>
          ) : (
            notifications.map((n) => (
              <div
                key={n.id}
                onClick={() => {
                  if (!n.isRead) void markNotificationRead(n.id);
                }}
                className={`p-3 rounded-lg border text-xs space-y-1 transition-colors cursor-pointer ${
                  n.isRead
                    ? 'bg-slate-50/70 dark:bg-slate-800/40 border-slate-200/70 dark:border-slate-800'
                    : 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900 dark:text-slate-100">
                    {n.title}
                  </span>
                  {!n.isRead && (
                    <span className="w-2 h-2 rounded-full bg-emerald-600 shrink-0" />
                  )}
                </div>
                <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                  {n.body}
                </p>
                {n.createdAt?.toMillis && (
                  <p className="text-[10px] text-slate-400">
                    {formatArabicDateTime(n.createdAt.toMillis())}
                  </p>
                )}
              </div>
            ))
          )}
        </div>
      </aside>
    </div>
  );
}
