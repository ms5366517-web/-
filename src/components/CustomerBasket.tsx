import { useState } from 'react';
import {
  Check,
  CheckCircle2,
  ClipboardCopy,
  FileWarning,
  Loader2,
  Minus,
  Plus,
  ShieldAlert,
  ShoppingBag,
  Snowflake,
  Trash2,
} from 'lucide-react';
import { BasketItem } from '../types/pharmacy';
import {
  formatKwd,
  getActiveDiscountInfo,
  resolveDispensingType,
} from '../lib/formatters';

interface CustomerBasketProps {
  items: BasketItem[];
  nowMs: number;
  onUpdateQty: (productId: string, delta: number) => void;
  onRemoveItem: (productId: string) => void;
  onClear: () => void;
  onSubmitOrder: (payload: {
    customerName: string;
    customerPhone: string;
    deliveryAddress: string;
    prescriptionRef: string;
    notes: string;
    totalKwd: number;
    itemCount: number;
  }) => Promise<void>;
}

export function CustomerBasket({
  items,
  nowMs,
  onUpdateQty,
  onRemoveItem,
  onClear,
  onSubmitOrder,
}: CustomerBasketProps) {
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [prescriptionRef, setPrescriptionRef] = useState('');
  const [notes, setNotes] = useState('');

  const [copied, setCopied] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submittedMsg, setSubmittedMsg] = useState('');

  const summary = items.reduce(
    (acc, entry) => {
      const pricing = getActiveDiscountInfo(entry.product, nowMs);
      const disp = resolveDispensingType(entry.product);
      acc.total += pricing.effectivePrice * entry.quantity;
      acc.originalTotal += pricing.originalPrice * entry.quantity;
      acc.count += entry.quantity;
      if (disp === 'prescription') acc.hasPrescription = true;
      if (disp === 'controlled') acc.hasControlled = true;
      if (entry.product.requiresFridge) acc.hasFridge = true;
      return acc;
    },
    {
      total: 0,
      originalTotal: 0,
      count: 0,
      hasPrescription: false,
      hasControlled: false,
      hasFridge: false,
    },
  );

  const savings = Math.max(0, summary.originalTotal - summary.total);

  async function handleCopySummary() {
    if (items.length === 0) return;
    const lines = items.map((entry) => {
      const p = getActiveDiscountInfo(entry.product, nowMs);
      return `• ${entry.product.nameAr} × ${entry.quantity} = ${formatKwd(p.effectivePrice * entry.quantity)}`;
    });
    const text = [
      'ملخص طلب العميل — صيدليتي',
      customerName ? `العميل: ${customerName}` : '',
      customerPhone ? `الهاتف: ${customerPhone}` : '',
      deliveryAddress ? `العنوان: ${deliveryAddress}` : '',
      ...lines,
      `الإجمالي: ${formatKwd(summary.total)}`,
      summary.hasControlled ? 'تنبيه: يحتوي على صنف خاضع للرقابة.' : '',
      summary.hasPrescription ? 'تنبيه: يحتوي على صنف يتطلب وصفة طبية.' : '',
      summary.hasFridge ? 'تنبيه: يحتوي على دواء يحفظ في الثلاجة (2°C-8°C).' : '',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard fallback ignored cleanly
    }
  }

  async function handleConfirmOrder() {
    if (items.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      await onSubmitOrder({
        customerName: customerName.trim() || 'عميل كول سنتر',
        customerPhone: customerPhone.trim(),
        deliveryAddress: deliveryAddress.trim(),
        prescriptionRef: prescriptionRef.trim(),
        notes: notes.trim(),
        totalKwd: summary.total,
        itemCount: summary.count,
      });
      setCustomerName('');
      setCustomerPhone('');
      setDeliveryAddress('');
      setPrescriptionRef('');
      setNotes('');
      setSubmittedMsg(
        summary.hasPrescription || summary.hasControlled
          ? 'تم إرسال الطلب لقسم مراجعة الوصفات داخل التطبيق'
          : 'تم تسجيل الطلب وتنبيه فريق التجهيز داخل التطبيق',
      );
      setTimeout(() => setSubmittedMsg(''), 3500);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <aside className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl flex flex-col lg:sticky lg:top-20 max-h-[calc(100vh-6rem)]">
      <div className="px-4 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShoppingBag className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
          <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
            طلب العميل الحالي
          </h2>
        </div>
        <span className="text-xs font-mono-num font-semibold text-slate-500 dark:text-slate-400">
          {summary.count} صنف
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {submittedMsg && (
          <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-xs font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{submittedMsg}</span>
          </div>
        )}

        {items.length === 0 ? (
          <div className="py-10 text-center space-y-2">
            <ShoppingBag className="w-8 h-8 text-slate-300 dark:text-slate-700 mx-auto" />
            <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
              السلة فارغة حالياً
            </p>
            <p className="text-xs text-slate-400 dark:text-slate-500">
              أضف الأصناف من البحث السريع، الباركود، أو تحليل الروشتة.
            </p>
          </div>
        ) : (
          <>
            <div className="space-y-2.5">
              {items.map((entry) => {
                const pricing = getActiveDiscountInfo(entry.product, nowMs);
                return (
                  <div
                    key={entry.product.id}
                    className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900 dark:text-slate-100 leading-snug">
                          {entry.product.nameAr}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num mt-0.5">
                          {formatKwd(pricing.effectivePrice)} للوحدة
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onRemoveItem(entry.product.id)}
                        aria-label="إزالة الصنف"
                        className="p-1 text-slate-400 hover:text-rose-600 rounded cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="inline-flex items-center border border-slate-200 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-900">
                        <button
                          type="button"
                          onClick={() => onUpdateQty(entry.product.id, -1)}
                          aria-label="إنقاص الكمية"
                          className="p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-r-lg cursor-pointer"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="px-2.5 text-xs font-bold font-mono-num text-slate-900 dark:text-slate-100">
                          {entry.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => onUpdateQty(entry.product.id, 1)}
                          aria-label="زيادة الكمية"
                          className="p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-l-lg cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <span className="text-xs font-bold font-mono-num text-slate-900 dark:text-slate-100">
                        {formatKwd(pricing.effectivePrice * entry.quantity)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* In-App Customer & Prescription Reference Inputs */}
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                بيانات العميل وإرسال الطلب داخل التطبيق
              </p>
              <input
                type="text"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="اسم العميل (اختياري)"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              />
              <input
                type="tel"
                dir="ltr"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="رقم هاتف العميل"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-right font-mono-num"
              />
              <input
                type="text"
                value={deliveryAddress}
                onChange={(e) => setDeliveryAddress(e.target.value)}
                placeholder="العنوان / المنطقة / القطعة"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              />
              {(summary.hasPrescription || summary.hasControlled) && (
                <input
                  type="text"
                  value={prescriptionRef}
                  onChange={(e) => setPrescriptionRef(e.target.value)}
                  placeholder="رقم الوصفة الطبية / مرجع MOH"
                  className="w-full px-3 py-2 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50/50 dark:bg-rose-950/30 text-xs"
                />
              )}
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="ملاحظات للصيدلي المناوب أو السائق"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
              />
            </div>
          </>
        )}
      </div>

      <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3 bg-slate-50/70 dark:bg-slate-900/80 rounded-b-xl">
        {(summary.hasControlled || summary.hasPrescription || summary.hasFridge) && (
          <div className="flex flex-wrap gap-1.5">
            {summary.hasControlled && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded bg-purple-700 text-white">
                <ShieldAlert className="w-3 h-3" />
                خاضع للرقابة
              </span>
            )}
            {summary.hasPrescription && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded bg-rose-600 text-white">
                <FileWarning className="w-3 h-3" />
                يتطلب وصفة طبية
              </span>
            )}
            {summary.hasFridge && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded bg-sky-600 text-white">
                <Snowflake className="w-3 h-3" />
                تبريد ثلاجة 2°C-8°C
              </span>
            )}
          </div>
        )}

        <div className="space-y-1">
          {savings > 0 && (
            <div className="flex items-center justify-between text-xs text-emerald-700 dark:text-emerald-400 font-medium">
              <span>إجمالي التوفير من العروض</span>
              <span className="font-mono-num">{formatKwd(savings)}</span>
            </div>
          )}
          <div className="flex items-center justify-between">
            <span className="text-sm font-bold text-slate-700 dark:text-slate-200">
              الإجمالي الفوري
            </span>
            <span className="text-xl font-extrabold font-mono-num text-emerald-700 dark:text-emerald-400">
              {formatKwd(summary.total)}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={items.length === 0}
            onClick={handleCopySummary}
            className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                تم النسخ
              </>
            ) : (
              <>
                <ClipboardCopy className="w-3.5 h-3.5" />
                نسخ الملخص
              </>
            )}
          </button>

          <button
            type="button"
            disabled={items.length === 0 || submitting}
            onClick={handleConfirmOrder}
            className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
          >
            {submitting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5" />
            )}
            تأكيد وحفظ الطلب
          </button>
        </div>

        {items.length > 0 && (
          <button
            type="button"
            onClick={onClear}
            className="w-full py-1.5 text-xs font-medium text-slate-500 hover:text-rose-600 dark:text-slate-400 cursor-pointer"
          >
            تفريغ طلب العميل
          </button>
        )}
      </div>
    </aside>
  );
}
