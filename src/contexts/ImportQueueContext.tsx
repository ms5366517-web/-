import React, { createContext, useContext, useRef, useState } from 'react';
import {
  batchImportProducts,
  BatchImportRowInput,
  isOutdatedOrMockupImage,
  logActivity,
  lookupAndAttachAutoImage,
} from '../lib/pharmacyService';
import { extractUserFriendlyError, normalizeText } from '../lib/formatters';
import { UserProfile } from '../types/pharmacy';

export interface ImportJobState {
  id: string;
  fileName: string;
  total: number;
  done: number;
  status: 'running' | 'completed' | 'error';
  phase: 'saving' | 'images' | 'done' | 'error';
  imagesFound: number;
  stage: string;
  errorMessage?: string;
}

interface ImportQueueContextValue {
  job: ImportJobState | null;
  minimized: boolean;
  setMinimized: (value: boolean) => void;
  enqueueBulkImport: (params: {
    fileName: string;
    rows: BatchImportRowInput[];
    profile: UserProfile;
    onImageAttached?: (productId: string, dataUrl: string) => void;
  }) => void;
  stopImageSync: () => void;
  dismissJob: () => void;
}

const ImportQueueContext = createContext<ImportQueueContextValue | null>(null);

export function ImportQueueProvider({ children }: { children: React.ReactNode }) {
  const [job, setJob] = useState<ImportJobState | null>(null);
  const [minimized, setMinimized] = useState(false);
  const activeRunIdRef = useRef<string | null>(null);
  const cancelImagesRef = useRef(false);

  function stopImageSync() {
    cancelImagesRef.current = true;
  }

  function enqueueBulkImport(params: {
    fileName: string;
    rows: BatchImportRowInput[];
    profile: UserProfile;
    onImageAttached?: (productId: string, dataUrl: string) => void;
  }) {
    const runId = `imp_${Date.now()}`;
    activeRunIdRef.current = runId;
    cancelImagesRef.current = false;
    setMinimized(false);
    setJob({
      id: runId,
      fileName: params.fileName || 'ملف إكسل',
      total: params.rows.length,
      done: 0,
      status: 'running',
      phase: 'saving',
      imagesFound: 0,
      stage: 'جاري الحفظ الدفعي للأصناف في السحابة...',
    });

    const isOwner = params.profile.role === 'owner';

    void (async () => {
      try {
        const importedCount = await batchImportProducts(
          params.rows,
          params.profile.uid,
          isOwner,
          (done, total) => {
            if (activeRunIdRef.current !== runId) return;
            setJob((prev) =>
              prev && prev.id === runId
                ? {
                    ...prev,
                    done,
                    total,
                    phase: 'saving',
                    stage: `جاري حفظ الأصناف في السحابة (${done} / ${total})...`,
                  }
                : prev,
            );
          },
        );

        await logActivity(
          params.profile,
          'excel_prices',
          `استيراد دفعي في الخلفية: ${importedCount} صنف من ${params.fileName}`,
        ).catch(() => {});

        if (activeRunIdRef.current !== runId) return;

        // Phase 2: Background verified commercial box packaging photo sync (strict non-random)
        const dedupedByTarget = new Map<string, BatchImportRowInput>();
        for (const r of params.rows) {
          if (isOutdatedOrMockupImage(r.imageUrl)) {
            dedupedByTarget.set(r.targetId, r);
          }
        }
        const imageTargets = Array.from(dedupedByTarget.values());

        if (imageTargets.length === 0) {
          setJob((prev) =>
            prev && prev.id === runId
              ? {
                  ...prev,
                  done: importedCount,
                  total: importedCount,
                  status: 'completed',
                  phase: 'done',
                  stage: `اكتمل حفظ ${importedCount} صنف في السحابة بنجاح`,
                }
              : prev,
          );
          return;
        }

        let imgDone = 0;
        let imgFound = 0;
        setJob((prev) =>
          prev && prev.id === runId
            ? {
                ...prev,
                done: 0,
                total: imageTargets.length,
                status: 'running',
                phase: 'images',
                imagesFound: 0,
                stage: `تم حفظ ${importedCount} صنف · جاري إرفاق صور العلب الحقيقية...`,
              }
            : prev,
        );

        // Memoize in-session lookups so identical brand names reuse verified results cleanly
        const sessionMemo = new Map<string, Promise<{ imageRef: string; dataUrl: string } | null>>();
        const CONCURRENCY = 3;

        for (let i = 0; i < imageTargets.length; i += CONCURRENCY) {
          if (activeRunIdRef.current !== runId || cancelImagesRef.current) break;

          const slice = imageTargets.slice(i, i + CONCURRENCY);
          await Promise.all(
            slice.map(async (row) => {
              if (activeRunIdRef.current !== runId || cancelImagesRef.current) return;
              const lookupKey = `${normalizeText(row.nameEn || row.nameAr)}|${(row.barcode || '').trim()}`;
              let promise = sessionMemo.get(lookupKey);
              if (!promise) {
                promise = lookupAndAttachAutoImage(
                  row.targetId,
                  row.nameEn,
                  row.nameAr,
                  row.activeIngredient,
                  params.profile.uid,
                  { barcode: row.barcode },
                );
                sessionMemo.set(lookupKey, promise);
              } else {
                // Re-attach for duplicate-brand product ID
                const cached = await promise;
                if (cached) {
                  await lookupAndAttachAutoImage(
                    row.targetId,
                    row.nameEn,
                    row.nameAr,
                    row.activeIngredient,
                    params.profile.uid,
                    { barcode: row.barcode },
                  );
                }
              }

              const attached = await promise;
              imgDone++;
              if (attached) {
                imgFound++;
                params.onImageAttached?.(row.targetId, attached.dataUrl);
              }
            }),
          );

          if (activeRunIdRef.current !== runId) break;
          setJob((prev) =>
            prev && prev.id === runId
              ? {
                  ...prev,
                  done: imgDone,
                  total: imageTargets.length,
                  imagesFound: imgFound,
                  stage: `حفظ ${importedCount} صنف · جلب الصور الحقيقية (${imgFound} صورة مرفقة)`,
                }
              : prev,
          );
        }

        if (activeRunIdRef.current === runId) {
          const stoppedEarly = cancelImagesRef.current;
          setJob((prev) =>
            prev && prev.id === runId
              ? {
                  ...prev,
                  done: stoppedEarly ? importedCount : imageTargets.length,
                  total: stoppedEarly ? importedCount : imageTargets.length,
                  status: 'completed',
                  phase: 'done',
                  imagesFound: imgFound,
                  stage: stoppedEarly
                    ? `تم حفظ ${importedCount} صنف وإرفاق ${imgFound} صورة حقيقية`
                    : `اكتمل حفظ ${importedCount} صنف وإرفاق ${imgFound} صورة علبة حقيقية`,
                }
              : prev,
          );
        }
      } catch (err) {
        const friendly = extractUserFriendlyError(
          err,
          'تعذر إكمال حفظ ملف الإكسل في السحابة.',
        );
        if (activeRunIdRef.current === runId) {
          setJob((prev) =>
            prev && prev.id === runId
              ? {
                  ...prev,
                  status: 'error',
                  phase: 'error',
                  stage: 'توقف الرفع الدفعي',
                  errorMessage: friendly,
                }
              : prev,
          );
        }
      }
    })();
  }

  function dismissJob() {
    if (job?.status === 'running') {
      setMinimized(true);
      return;
    }
    activeRunIdRef.current = null;
    setJob(null);
  }

  return (
    <ImportQueueContext.Provider
      value={{
        job,
        minimized,
        setMinimized,
        enqueueBulkImport,
        stopImageSync,
        dismissJob,
      }}
    >
      {children}
    </ImportQueueContext.Provider>
  );
}

export function useImportQueue(): ImportQueueContextValue {
  const ctx = useContext(ImportQueueContext);
  if (!ctx) throw new Error('useImportQueue must be used inside ImportQueueProvider');
  return ctx;
}
