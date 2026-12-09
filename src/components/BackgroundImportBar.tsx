import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
  Loader2,
  X,
} from 'lucide-react';
import { useImportQueue } from '../contexts/ImportQueueContext';

export function BackgroundImportBar() {
  const { job, minimized, setMinimized, stopImageSync, dismissJob } =
    useImportQueue();
  if (!job) return null;

  const percent =
    job.total > 0 ? Math.min(100, Math.round((job.done / job.total) * 100)) : 0;

  if (minimized) {
    return (
      <button
        type="button"
        onClick={() => setMinimized(false)}
        className="fixed bottom-4 left-4 z-40 inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-slate-900 dark:bg-slate-800 text-white shadow-lg border border-slate-700 text-xs font-bold cursor-pointer"
      >
        {job.status === 'running' ? (
          <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
        ) : job.status === 'completed' ? (
          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
        ) : (
          <AlertTriangle className="w-4 h-4 text-rose-400" />
        )}
        <span className="font-mono-num">
          {job.status === 'running'
            ? job.phase === 'images'
              ? `جلب الصور ${percent}%`
              : `حفظ إكسل ${percent}%`
            : job.stage}
        </span>
        <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
      </button>
    );
  }

  return (
    <div
      dir="rtl"
      className="fixed bottom-4 left-4 z-40 w-[calc(100vw-2rem)] max-w-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-xl p-4 space-y-2.5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-emerald-50 dark:bg-emerald-950/70 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            {job.status === 'running' ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : job.status === 'completed' ? (
              <CheckCircle2 className="w-4 h-4" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-600" />
            )}
          </div>
          <div className="min-w-0">
            <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate flex items-center gap-1.5">
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span className="truncate">{job.fileName}</span>
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {job.status === 'running'
                ? job.phase === 'images'
                  ? 'تم حفظ الأصناف — جاري إرفاق صور العلب الحقيقية'
                  : 'يعمل في الخلفية — يمكنك التنقل بحرية'
                : job.status === 'completed'
                  ? 'مزامنة سحابية مكتملة'
                  : 'خطأ أثناء الرفع'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setMinimized(true)}
            title="تصغير"
            className="w-7 h-7 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 flex items-center justify-center cursor-pointer"
          >
            <ChevronDown className="w-4 h-4" />
          </button>
          {job.status !== 'running' && (
            <button
              type="button"
              onClick={dismissJob}
              title="إغلاق"
              className="w-7 h-7 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 text-[11px] font-semibold">
          <span className="text-slate-700 dark:text-slate-200 truncate">{job.stage}</span>
          <span className="font-mono-num text-emerald-700 dark:text-emerald-300 shrink-0">
            {job.done} / {job.total} ({percent}%)
          </span>
        </div>
        <div className="w-full h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
          <div
            className={`h-full transition-all duration-200 ${
              job.status === 'error'
                ? 'bg-rose-500'
                : job.status === 'completed'
                  ? 'bg-emerald-600'
                  : 'bg-emerald-500'
            }`}
            style={{ width: `${percent}%` }}
          />
        </div>
      </div>

      {job.status === 'running' && job.phase === 'images' && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={stopImageSync}
            className="text-[11px] font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 underline cursor-pointer"
          >
            إيقاف البحث عن باقي الصور
          </button>
        </div>
      )}

      {job.errorMessage && (
        <p className="text-[11px] text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 rounded-lg p-2">
          {job.errorMessage}
        </p>
      )}
    </div>
  );
}
