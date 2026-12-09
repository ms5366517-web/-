import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ClipboardPaste,
  Eye,
  FileText,
  FileWarning,
  Layers,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  ScanBarcode,
  ShieldAlert,
  Snowflake,
  Upload,
  X,
} from 'lucide-react';
import {
  BoxScanResult,
  PrescriptionAnalysisResult,
  Product,
} from '../types/pharmacy';
import {
  compressPrescriptionImage,
  formatKwd,
  getActiveDiscountInfo,
  getDispensingLabelAr,
  getStockBadge,
  normalizeText,
  resolveDispensingType,
} from '../lib/formatters';
import {
  adjustProductStock,
  isOutdatedOrMockupImage,
  loadProductMediaMap,
  matchProductToQuery,
} from '../lib/pharmacyService';
import { ProductImageBox } from './ProductImageBox';

export type AiScannerMode = 'barcode' | 'box' | 'prescription';

interface AiScannerModalProps {
  open: boolean;
  initialMode: AiScannerMode;
  initialImage: { dataUrl: string; mimeType: string } | null;
  allProducts: Product[];
  barcodeMap: Map<string, Product>;
  mediaMap: Record<string, string>;
  nowMs: number;
  canEditStock?: boolean;
  operatorUid?: string;
  onClose: () => void;
  onAddToBasket: (product: Product) => void;
  onOpenAlternatives: (product: Product) => void;
  onOpenProductDetail?: (product: Product) => void;
  onLogAiUsage: (mode: AiScannerMode, summary: string) => void;
}

const BARCODE_READER_ELEMENT_ID = 'saydaliyati-barcode-reader';

export function AiScannerModal({
  open,
  initialMode,
  initialImage,
  allProducts,
  barcodeMap,
  mediaMap,
  nowMs,
  canEditStock = false,
  operatorUid = '',
  onClose,
  onAddToBasket,
  onOpenAlternatives,
  onOpenProductDetail,
  onLogAiUsage,
}: AiScannerModalProps) {
  const [mode, setMode] = useState<AiScannerMode>(initialMode);
  const [previewImage, setPreviewImage] = useState<{
    dataUrl: string;
    mimeType: string;
  } | null>(initialImage);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [boxResult, setBoxResult] = useState<BoxScanResult | null>(null);
  const [rxResult, setRxResult] = useState<PrescriptionAnalysisResult | null>(
    null,
  );

  // High-speed barcode mode states
  const [barcodeInput, setBarcodeInput] = useState('');
  const [scannedBarcode, setScannedBarcode] = useState('');
  const [barcodeScannerActive, setBarcodeScannerActive] = useState(false);
  const [barcodeScannerStarting, setBarcodeScannerStarting] = useState(false);
  const [stockAdjustBusy, setStockAdjustBusy] = useState(false);
  const [localMediaMap, setLocalMediaMap] = useState<Record<string, string>>({});
  const [rxFetchedImageMap, setRxFetchedImageMap] = useState<Record<number, string>>({});

  const fileInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const barcodeInputRef = useRef<HTMLInputElement>(null);
  const html5ScannerRef = useRef<Html5Qrcode | null>(null);
  const localMediaMapRef = useRef(localMediaMap);
  localMediaMapRef.current = localMediaMap;
  const mediaMapRef = useRef(mediaMap);
  mediaMapRef.current = mediaMap;

  const stopBarcodeScanner = useCallback(async () => {
    const instance = html5ScannerRef.current;
    html5ScannerRef.current = null;
    setBarcodeScannerActive(false);
    setBarcodeScannerStarting(false);
    if (instance) {
      try {
        await instance.stop();
      } catch {
        // Ignore if already stopped
      }
      try {
        instance.clear();
      } catch {
        // Ignore clear error
      }
    }
  }, []);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraOpen(false);
  }, []);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    if (!open) return;
    setBarcodeInput('');
    setScannedBarcode('');
    setErrorMsg('');
    setRxFetchedImageMap({});
    if (initialImage) {
      setPreviewImage(initialImage);
      setBoxResult(null);
      setRxResult(null);
    } else {
      setPreviewImage(null);
      setBoxResult(null);
      setRxResult(null);
    }
  }, [open, initialImage]);

  useEffect(() => {
    if (!open) {
      stopCamera();
      void stopBarcodeScanner();
    }
    return () => {
      stopCamera();
      void stopBarcodeScanner();
    };
  }, [open, stopCamera, stopBarcodeScanner]);

  // Stop cameras when switching between modes
  useEffect(() => {
    if (mode !== 'barcode') {
      void stopBarcodeScanner();
    } else {
      stopCamera();
      setTimeout(() => barcodeInputRef.current?.focus(), 60);
    }
  }, [mode, stopCamera, stopBarcodeScanner]);

  // Listen for Ctrl+V inside modal (for box & prescription modes)
  useEffect(() => {
    if (!open) return;
    function handlePaste(e: ClipboardEvent) {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            void compressPrescriptionImage(blob).then((img) => {
              stopCamera();
              void stopBarcodeScanner();
              if (mode === 'barcode') {
                setMode('box');
              }
              setPreviewImage(img);
              setBoxResult(null);
              setRxResult(null);
              setErrorMsg('');
            });
          }
          break;
        }
      }
    }
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [open, mode, stopCamera, stopBarcodeScanner]);

  const handleDetectedBarcode = useCallback(
    (codeRaw: string) => {
      const clean = codeRaw.replace(/\s+/g, '').trim();
      if (!clean) return;
      setScannedBarcode(clean);
      setBarcodeInput(clean);
      setErrorMsg('');
      const direct = barcodeMap.get(clean);
      onLogAiUsage(
        'barcode',
        direct
          ? `مسح باركود سريع: ${direct.nameAr} (${clean})`
          : `مسح باركود غير مطابق (${clean})`,
      );
      void stopBarcodeScanner();
    },
    [barcodeMap, onLogAiUsage, stopBarcodeScanner],
  );

  async function startBarcodeScanner() {
    setErrorMsg('');
    setScannedBarcode('');
    setBarcodeScannerStarting(true);
    await stopBarcodeScanner();

    try {
      const scanner = new Html5Qrcode(BARCODE_READER_ELEMENT_ID, {
        verbose: false,
        formatsToSupport: [
          Html5QrcodeSupportedFormats.EAN_13,
          Html5QrcodeSupportedFormats.EAN_8,
          Html5QrcodeSupportedFormats.UPC_A,
          Html5QrcodeSupportedFormats.UPC_E,
          Html5QrcodeSupportedFormats.CODE_128,
          Html5QrcodeSupportedFormats.CODE_39,
          Html5QrcodeSupportedFormats.QR_CODE,
        ],
      });
      html5ScannerRef.current = scanner;
      await scanner.start(
        { facingMode: 'environment' },
        {
          fps: 15,
          qrbox: { width: 260, height: 130 },
          aspectRatio: 1.777,
        },
        (decodedText) => {
          handleDetectedBarcode(decodedText);
        },
        () => {
          // Ignore per-frame decode misses for smooth continuous scan
        },
      );
      setBarcodeScannerActive(true);
    } catch {
      html5ScannerRef.current = null;
      setBarcodeScannerActive(false);
      setErrorMsg(
        'تعذر تشغيل كاميرا قارئ الباركود. تأكد من منح صلاحية الكاميرا أو استخدم جهاز مسح الباركود اليدوي أو كتابة الرقم أدناه.',
      );
    } finally {
      setBarcodeScannerStarting(false);
    }
  }

  async function startPhotoCamera() {
    setErrorMsg('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'environment',
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
      });
      streamRef.current = stream;
      setCameraOpen(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
      }, 60);
    } catch {
      setErrorMsg(
        'تعذر تشغيل الكاميرا. يرجى التأكد من منح صلاحية الكاميرا للمتصفح أو اختيار صورة من الجهاز.',
      );
    }
  }

  function captureCameraFrame() {
    const video = videoRef.current;
    if (!video) return;
    const rawW = video.videoWidth || 1600;
    const rawH = video.videoHeight || 1200;
    const scale = Math.min(1, 1600 / Math.max(rawW, rawH));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(rawW * scale));
    canvas.height = Math.max(1, Math.round(rawH * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    stopCamera();
    setPreviewImage({ dataUrl, mimeType: 'image/jpeg' });
    setBoxResult(null);
    setRxResult(null);
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg('');
    const loaded = await compressPrescriptionImage(file);
    stopCamera();
    setPreviewImage(loaded);
    setBoxResult(null);
    setRxResult(null);
  }

  async function runAnalysis() {
    if (!previewImage) {
      setErrorMsg('يرجى التقاط صورة أو اختيارها أو لصقها بـ Ctrl+V أولاً.');
      return;
    }
    setAnalyzing(true);
    setErrorMsg('');
    setBoxResult(null);
    setRxResult(null);
    setRxFetchedImageMap({});

    try {
      const endpoint =
        mode === 'box' ? '/api/ai/scan-box' : '/api/ai/analyze-prescription';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: previewImage.dataUrl,
          mimeType: previewImage.mimeType,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'تعذر تحليل الصورة عبر الخادم');
      }

      if (mode === 'box') {
        const result = data as BoxScanResult;
        setBoxResult(result);
        onLogAiUsage(
          'box',
          `مسح علبة بالذكاء الاصطناعي: ${result.detectedNameAr || result.detectedNameEn || result.barcode}`,
        );
      } else {
        const result = data as PrescriptionAnalysisResult;
        setRxResult(result);
        onLogAiUsage(
          'prescription',
          `تحليل روشتة طبية (${result.items?.length || 0} أصناف · ثقة ${result.overallClarityPercent}%)`,
        );
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'حدث خطأ أثناء التحليل الذكي.',
      );
    } finally {
      setAnalyzing(false);
    }
  }

  if (!open) return null;

  // Lookup scanned barcode in O(1) map, then fuzzy fallback
  const cleanScanned = scannedBarcode.replace(/\s+/g, '').trim();
  const barcodeMatchedProduct = useMemo(() => {
    const directBarcodeMatch = cleanScanned
      ? barcodeMap.get(cleanScanned) || null
      : null;
    if (directBarcodeMatch) return directBarcodeMatch;
    if (!cleanScanned) return null;
    const fuzzy = matchProductToQuery({ barcode: cleanScanned }, allProducts);
    return fuzzy[0] || null;
  }, [cleanScanned, barcodeMap, allProducts]);

  const boxMatches = useMemo(() => {
    if (!boxResult) return [];
    const cleanBoxCode = (boxResult.barcode || '').replace(/\s+/g, '').trim();
    const exact = cleanBoxCode ? barcodeMap.get(cleanBoxCode) : undefined;
    if (exact) return [exact];
    return matchProductToQuery(
      {
        barcode: boxResult.barcode,
        nameEn: boxResult.detectedNameEn,
        nameAr: boxResult.detectedNameAr,
        activeIngredient: boxResult.activeIngredient,
      },
      allProducts,
    );
  }, [boxResult, barcodeMap, allProducts]);

  const showHandwrittenWarning =
    rxResult &&
    (rxResult.isHandwritten || (rxResult.overallClarityPercent ?? 100) < 100);

  // Lazy-load media for matched items and fetch real commercial box photos for Rx items
  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    const matchedProductsToLoad = new Map<string, Product>();
    if (barcodeMatchedProduct) {
      matchedProductsToLoad.set(barcodeMatchedProduct.id, barcodeMatchedProduct);
    }
    for (const prod of boxMatches) {
      matchedProductsToLoad.set(prod.id, prod);
    }

    const rxMatchedPerIdx: Product[][] = [];
    if (rxResult?.items?.length) {
      for (const item of rxResult.items) {
        const matches = matchProductToQuery(
          {
            nameEn: item.medicationNameEn,
            nameAr: item.medicationNameAr,
            activeIngredient: item.activeIngredient,
          },
          allProducts,
        );
        rxMatchedPerIdx.push(matches);
        for (const m of matches.slice(0, 2)) {
          matchedProductsToLoad.set(m.id, m);
        }
      }
    }

    const neededMedia = Array.from(matchedProductsToLoad.values())
      .filter(
        (p) =>
          p.imageUrl.startsWith('media:') &&
          !isOutdatedOrMockupImage(p.imageUrl) &&
          !mediaMapRef.current[p.id] &&
          !localMediaMapRef.current[p.id],
      )
      .map((p) => ({ id: p.id, ref: p.imageUrl }));

    void (async () => {
      let freshlyLoadedMedia: Record<string, string> = {};
      if (neededMedia.length > 0) {
        freshlyLoadedMedia = await loadProductMediaMap(neededMedia);
        if (!cancelled && Object.keys(freshlyLoadedMedia).length > 0) {
          setLocalMediaMap((prev) => ({ ...prev, ...freshlyLoadedMedia }));
        }
      }

      if (!rxResult?.items?.length || cancelled) return;

      const nameMemo = new Map<string, Promise<string>>();
      const indicesToFetch: number[] = [];

      rxResult.items.forEach((item, idx) => {
        const matches = rxMatchedPerIdx[idx] || [];
        const hasInventoryPhoto = matches.slice(0, 2).some((prod) => {
          if (isOutdatedOrMockupImage(prod.imageUrl)) return false;
          if (prod.imageUrl.startsWith('media:')) {
            return Boolean(
              freshlyLoadedMedia[prod.id] ||
                localMediaMapRef.current[prod.id] ||
                mediaMapRef.current[prod.id],
            );
          }
          return true;
        });
        if (!hasInventoryPhoto) {
          indicesToFetch.push(idx);
        }
      });

      const CONCURRENCY = 3;
      for (let i = 0; i < indicesToFetch.length; i += CONCURRENCY) {
        if (cancelled) break;
        const batchIndices = indicesToFetch.slice(i, i + CONCURRENCY);
        await Promise.all(
          batchIndices.map(async (idx) => {
            const item = rxResult.items[idx];
            if (!item || cancelled) return;
            const lookupKey = normalizeText(
              item.medicationNameEn || item.medicationNameAr || item.activeIngredient,
            );
            if (!lookupKey) return;

            let promise = nameMemo.get(lookupKey);
            if (!promise) {
              promise = fetch('/api/medicine-image/lookup', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  nameEn: item.medicationNameEn,
                  nameAr: item.medicationNameAr,
                  activeIngredient: item.activeIngredient,
                  dosageForm: item.dosageForm,
                }),
              })
                .then(async (res) => {
                  if (!res.ok) return '';
                  const data = (await res.json()) as {
                    found?: boolean;
                    dataUrl?: string;
                  };
                  return data.found && data.dataUrl ? data.dataUrl : '';
                })
                .catch(() => '');
              nameMemo.set(lookupKey, promise);
            }

            const dataUrl = await promise;
            if (dataUrl && !cancelled) {
              setRxFetchedImageMap((prev) =>
                prev[idx] === dataUrl ? prev : { ...prev, [idx]: dataUrl },
              );
            }
          }),
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    open,
    barcodeMatchedProduct,
    boxMatches,
    rxResult,
    allProducts,
  ]);

  function addAllAvailableRxItems() {
    if (!rxResult) return;
    for (const item of rxResult.items) {
      const matches = matchProductToQuery(
        {
          nameEn: item.medicationNameEn,
          nameAr: item.medicationNameAr,
          activeIngredient: item.activeIngredient,
        },
        allProducts,
      );
      const firstInStock = matches.find((m) => m.stockQty > 0);
      if (firstInStock) {
        onAddToBasket(firstInStock);
      }
    }
    onClose();
  }

  async function handleQuickStockStep(prod: Product, delta: number) {
    if (!canEditStock || !operatorUid) return;
    setStockAdjustBusy(true);
    try {
      await adjustProductStock(
        prod.id,
        Math.max(0, prod.stockQty + delta),
        operatorUid,
      );
    } finally {
      setStockAdjustBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl max-w-4xl w-full max-h-[92vh] flex flex-col overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              الماسح الضوئي والذكاء الاصطناعي الدوائي
            </h2>
            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
              <button
                type="button"
                onClick={() => {
                  setMode('barcode');
                  setRxResult(null);
                  setBoxResult(null);
                  setErrorMsg('');
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  mode === 'barcode'
                    ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <ScanBarcode className="w-3.5 h-3.5" />
                قارئ الباركود الفوري
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('box');
                  setRxResult(null);
                  setBoxResult(null);
                  setErrorMsg('');
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  mode === 'box'
                    ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Camera className="w-3.5 h-3.5" />
                تصوير علبة الدواء
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('prescription');
                  setRxResult(null);
                  setBoxResult(null);
                  setErrorMsg('');
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  mode === 'prescription'
                    ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                تحليل روشتة (وصفـات MOH)
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              stopCamera();
              void stopBarcodeScanner();
              onClose();
            }}
            aria-label="إغلاق"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5 flex-1">
          {/* MODE 1: High-Speed Barcode Scanner (Camera + Hardware USB/Bluetooth Scanner) */}
          {mode === 'barcode' && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-slate-900 dark:text-slate-100">
                      مسح باركود العلبة عبر الكاميرا أو قارئ الباركود اليدوي
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      يدعم EAN-13 و EAN-8 و CODE-128 و UPC — يُظهر السعر، الكمية، حالة الوصفة، وشروط الثلاجة فوراً.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={barcodeScannerStarting}
                    onClick={
                      barcodeScannerActive
                        ? () => void stopBarcodeScanner()
                        : () => void startBarcodeScanner()
                    }
                    className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap ${
                      barcodeScannerActive
                        ? 'bg-rose-600 hover:bg-rose-700 text-white'
                        : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                    }`}
                  >
                    {barcodeScannerStarting ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Camera className="w-4 h-4" />
                    )}
                    {barcodeScannerActive
                      ? 'إيقاف كاميرا الباركود'
                      : 'فتح كاميرا مسح الباركود'}
                  </button>
                </div>

                {/* Hardware Scanner / Manual Barcode Entry */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleDetectedBarcode(barcodeInput);
                  }}
                  className="flex flex-col sm:flex-row gap-2"
                >
                  <div className="relative flex-1">
                    <ScanBarcode className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      ref={barcodeInputRef}
                      type="text"
                      dir="ltr"
                      autoFocus
                      value={barcodeInput}
                      onChange={(e) => setBarcodeInput(e.target.value)}
                      placeholder="امسح بجهاز الباركود أو أدخل رقم الباركود واضغط Enter..."
                      className="w-full pr-9 pl-3 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono-num text-right focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>
                  <button
                    type="submit"
                    className="px-4 py-2.5 rounded-lg bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                  >
                    مطابقة الباركود
                  </button>
                </form>
              </div>

              {/* Dedicated Html5Qrcode container */}
              <div
                className={`rounded-xl overflow-hidden border border-slate-300 dark:border-slate-700 bg-black ${
                  barcodeScannerActive || barcodeScannerStarting ? 'block' : 'hidden'
                }`}
              >
                <div id={BARCODE_READER_ELEMENT_ID} className="w-full max-w-lg mx-auto" />
                <p className="text-[11px] text-center text-slate-300 py-2 bg-slate-900">
                  وجّه الكاميرا نحو باركود العلبة — سيتم التقاط الرقم تلقائياً فور وضوحه
                </p>
              </div>

              {errorMsg && (
                <div className="p-3.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs font-medium text-rose-700 dark:text-rose-300">
                  {errorMsg}
                </div>
              )}

              {/* Scanned Barcode Product Details */}
              {cleanScanned && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                      نتيجة مسح الباركود:{' '}
                      <span className="font-mono-num text-emerald-700 dark:text-emerald-300">
                        {cleanScanned}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setScannedBarcode('');
                        setBarcodeInput('');
                        void startBarcodeScanner();
                      }}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:underline cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      مسح باركود جديد
                    </button>
                  </div>

                  {!barcodeMatchedProduct ? (
                    <div className="p-6 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-2">
                      <p className="text-sm font-bold text-slate-800 dark:text-slate-100">
                        الباركود غير مسجل في المخزون الحالي
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        يمكنك التحويل إلى تبويب «تصوير علبة الدواء» لقراءة الاسم والمادة الفعالة تلقائياً بالذكاء الاصطناعي.
                      </p>
                    </div>
                  ) : (
                    (() => {
                      const prod = barcodeMatchedProduct;
                      const pricing = getActiveDiscountInfo(prod, nowMs);
                      const stock = getStockBadge(prod.stockQty);
                      const dispensing = resolveDispensingType(prod);
                      return (
                        <div className="p-4 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20 space-y-4">
                          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                            <div className="flex items-start gap-3">
                              <ProductImageBox
                                imageUrl={prod.imageUrl}
                                resolvedMediaUrl={localMediaMap[prod.id] || mediaMap[prod.id]}
                                nameAr={prod.nameAr}
                                nameEn={prod.nameEn}
                                category={prod.category}
                                dosageForm={prod.dosageForm}
                                className="w-16 h-16"
                              />
                              <div className="space-y-1">
                                <h3 className="text-base font-extrabold text-slate-900 dark:text-slate-100">
                                  {prod.nameAr}
                                </h3>
                                <p
                                  dir="ltr"
                                  className="text-xs text-slate-500 dark:text-slate-400 text-right"
                                >
                                  {prod.nameEn}
                                </p>
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-700 dark:text-slate-300 pt-1">
                                <span>المادة الفعالة: {prod.activeIngredient}</span>
                                <span>·</span>
                                <span>{prod.dosageForm}</span>
                                {prod.expiryDate && (
                                  <>
                                    <span>·</span>
                                    <span className="font-mono-num">
                                      الصلاحية: {prod.expiryDate}
                                    </span>
                                  </>
                                )}
                              </div>
                              </div>
                            </div>

                            <div className="text-left shrink-0">
                              <span className="text-lg font-extrabold font-mono-num text-emerald-700 dark:text-emerald-400">
                                {formatKwd(pricing.effectivePrice)}
                              </span>
                              {pricing.hasActiveDiscount && (
                                <p className="text-xs line-through text-slate-400 font-mono-num">
                                  {formatKwd(pricing.originalPrice)}
                                </p>
                              )}
                            </div>
                          </div>

                          {/* Clinical & Stock Status */}
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded-md ${
                                stock.tone === 'available'
                                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200'
                                  : stock.tone === 'limited'
                                    ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200'
                                    : 'bg-rose-100 text-rose-800 dark:bg-rose-900/60 dark:text-rose-200'
                              }`}
                            >
                              {stock.label}:{' '}
                              <span className="font-mono-num">{prod.stockQty}</span>
                            </span>

                            <span
                              className={`inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded-md ${
                                dispensing === 'controlled'
                                  ? 'bg-purple-700 text-white'
                                  : dispensing === 'prescription'
                                    ? 'bg-rose-600 text-white'
                                    : 'bg-emerald-600 text-white'
                              }`}
                            >
                              {dispensing === 'controlled' ? (
                                <ShieldAlert className="w-3.5 h-3.5" />
                              ) : (
                                <FileWarning className="w-3.5 h-3.5" />
                              )}
                              {getDispensingLabelAr(dispensing)}
                            </span>

                            {prod.requiresFridge && (
                              <span className="inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded-md bg-sky-600 text-white">
                                <Snowflake className="w-3.5 h-3.5" />
                                دواء ثلاجة (2°C-8°C)
                              </span>
                            )}
                          </div>

                          {/* Actions: Basket, Quick Stock Check, Details, Alternatives */}
                          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-emerald-200/70 dark:border-emerald-800/50">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                disabled={prod.stockQty <= 0}
                                onClick={() => {
                                  onAddToBasket(prod);
                                  onClose();
                                }}
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold cursor-pointer"
                              >
                                <Plus className="w-4 h-4" />
                                إضافة لطلب العميل
                              </button>

                              {onOpenProductDetail && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onOpenProductDetail(prod);
                                    onClose();
                                  }}
                                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold cursor-pointer"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  صفحة الصنف
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => onOpenAlternatives(prod)}
                                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold cursor-pointer"
                              >
                                <Layers className="w-3.5 h-3.5 text-emerald-600" />
                                البدائل الذكية
                              </button>
                            </div>

                            {canEditStock && operatorUid && (
                              <div className="inline-flex items-center gap-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1">
                                <span className="text-[11px] font-semibold text-slate-500">
                                  الجرد السريع:
                                </span>
                                <button
                                  type="button"
                                  disabled={stockAdjustBusy || prod.stockQty <= 0}
                                  onClick={() => void handleQuickStockStep(prod, -1)}
                                  className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-40"
                                  aria-label="إنقاص المخزون 1"
                                >
                                  <Minus className="w-3.5 h-3.5" />
                                </button>
                                <span className="font-mono-num text-xs font-bold px-1.5">
                                  {prod.stockQty}
                                </span>
                                <button
                                  type="button"
                                  disabled={stockAdjustBusy}
                                  onClick={() => void handleQuickStockStep(prod, 1)}
                                  className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-40"
                                  aria-label="زيادة المخزون 1"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })()
                  )}
                </div>
              )}
            </div>
          )}

          {/* MODE 2 & 3: Capture / Upload / Paste Toolbar for Vision AI */}
          {mode !== 'barcode' && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/70">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={cameraOpen ? stopCamera : startPhotoCamera}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                  >
                    <Camera className="w-4 h-4" />
                    {cameraOpen ? 'إيقاف الكاميرا' : 'تصوير بالكاميرا (HD)'}
                  </button>

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleFileSelect}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 text-xs font-semibold cursor-pointer"
                  >
                    <Upload className="w-4 h-4" />
                    اختيار صورة من الجهاز
                  </button>

                  <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 px-2">
                    <ClipboardPaste className="w-4 h-4" />
                    أو الصق بـ Ctrl + V (مع ضغط ذكي للنصوص الدقيقة)
                  </span>
                </div>

                <button
                  type="button"
                  disabled={!previewImage || analyzing}
                  onClick={runAnalysis}
                  className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer disabled:cursor-not-allowed"
                >
                  {analyzing && <Loader2 className="w-4 h-4 animate-spin" />}
                  {mode === 'box'
                    ? 'مطابقة العلبة الآن'
                    : 'تحليل الروشتة ومطابقة المخزون'}
                </button>
              </div>

              {cameraOpen && (
                <div className="rounded-xl overflow-hidden border border-slate-300 dark:border-slate-700 bg-black relative">
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    className="w-full max-h-80 object-contain mx-auto"
                  />
                  <div className="p-3 bg-slate-900/90 flex justify-center">
                    <button
                      type="button"
                      onClick={captureCameraFrame}
                      className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                    >
                      التقاط الصورة بدقة عالية
                    </button>
                  </div>
                </div>
              )}

              {previewImage && !cameraOpen && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 flex items-center justify-center">
                  <img
                    src={previewImage.dataUrl}
                    alt="معاينة الصورة المرفقة للتحليل"
                    className="max-h-60 rounded-lg object-contain"
                  />
                </div>
              )}

              {errorMsg && (
                <div className="p-3.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs font-medium text-rose-700 dark:text-rose-300">
                  {errorMsg}
                </div>
              )}

              {/* Box Scan Results */}
              {boxResult && (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        نتيجة قراءة العلبة:{' '}
                        {boxResult.detectedNameAr || boxResult.detectedNameEn}
                      </h3>
                      <span className="text-xs font-mono-num font-bold text-emerald-700 dark:text-emerald-300">
                        نسبة الثقة: {boxResult.confidence}%
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-700 dark:text-slate-300">
                      <span>الاسم الإنجليزي: {boxResult.detectedNameEn || '—'}</span>
                      <span>·</span>
                      <span>المادة الفعالة: {boxResult.activeIngredient || '—'}</span>
                      <span>·</span>
                      <span>
                        التركيز والشكل: {boxResult.dosageStrength} {boxResult.dosageForm}
                      </span>
                      {boxResult.barcode && (
                        <>
                          <span>·</span>
                          <span className="font-mono-num">باركود: {boxResult.barcode}</span>
                        </>
                      )}
                    </div>
                    {boxResult.notes && (
                      <p className="text-xs text-slate-600 dark:text-slate-400">
                        {boxResult.notes}
                      </p>
                    )}
                  </div>

                  <div className="space-y-2.5">
                    <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                      المطابقة مع قاعدة بيانات الصيدلية ({boxMatches.length})
                    </h4>
                    {boxMatches.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-slate-400 p-4 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
                        لم يتم العثور على صنف مطابق تماماً في قاعدة البيانات. يمكنك البحث يدوياً بالاسم العلمي ({boxResult.activeIngredient}).
                      </p>
                    ) : (
                      boxMatches.map((prod) => {
                        const pricing = getActiveDiscountInfo(prod, nowMs);
                        const stock = getStockBadge(prod.stockQty);
                        const disp = resolveDispensingType(prod);
                        return (
                          <div
                            key={prod.id}
                            className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                          >
                            <div className="flex items-start gap-3">
                              <ProductImageBox
                                imageUrl={prod.imageUrl}
                                resolvedMediaUrl={localMediaMap[prod.id] || mediaMap[prod.id]}
                                nameAr={prod.nameAr}
                                nameEn={prod.nameEn}
                                category={prod.category}
                                dosageForm={prod.dosageForm}
                                className="w-14 h-14"
                              />
                              <div className="space-y-1">
                                <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                                  {prod.nameAr}
                                </p>
                              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                                <span>
                                  {prod.activeIngredient} · {stock.label} ({prod.stockQty})
                                </span>
                                <span className="font-semibold text-slate-700 dark:text-slate-300">
                                  · {getDispensingLabelAr(disp)}
                                </span>
                                {prod.requiresFridge && (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded bg-sky-600 text-white">
                                    <Snowflake className="w-3 h-3" />
                                    ثلاجة
                                  </span>
                                )}
                              </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-extrabold font-mono-num text-emerald-700 dark:text-emerald-300">
                                {formatKwd(pricing.effectivePrice)}
                              </span>
                              <button
                                type="button"
                                onClick={() => onOpenAlternatives(prod)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                              >
                                <Layers className="w-3.5 h-3.5 text-emerald-600" />
                                البدائل
                              </button>
                              <button
                                type="button"
                                disabled={prod.stockQty <= 0}
                                onClick={() => {
                                  onAddToBasket(prod);
                                  onClose();
                                }}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                إضافة للطلب
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              {/* Prescription Analysis Results (including Kuwait MOH Prescriptions) */}
              {rxResult && (
                <div className="space-y-4">
                  {/* Top Handwritten Warning */}
                  {showHandwrittenWarning && (
                    <div className="p-4 rounded-xl bg-orange-50 dark:bg-orange-950/50 border border-orange-300 dark:border-orange-700 text-orange-900 dark:text-orange-200 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 font-bold text-sm text-rose-700 dark:text-rose-300">
                          <AlertTriangle className="w-5 h-5 shrink-0" />
                          <span>
                            تنبيه: وصفة مكتوبة بخط اليد — يرجى مراجعة الصيدلي المناوب للأرقام والتركيز قبل الصرف
                          </span>
                        </div>
                        <span className="text-xs font-mono-num font-bold px-2.5 py-1 rounded bg-orange-200/70 dark:bg-orange-900/70 shrink-0">
                          نسبة الثقة: {rxResult.overallClarityPercent}%
                        </span>
                      </div>
                      {rxResult.doctorNotes && (
                        <p className="text-xs text-orange-800 dark:text-orange-300">
                          ملاحظة القراءة: {rxResult.doctorNotes}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        الأصناف المستخرجة من الروشتة ({rxResult.items.length})
                      </h3>
                      {rxResult.isMohPrescription && (
                        <span className="px-2.5 py-0.5 rounded-md bg-emerald-700 text-white text-[11px] font-bold">
                          وصفة وزارة الصحة (MOH)
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={addAllAvailableRxItems}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      إضافة المتوفر دفعة واحدة للسلة
                    </button>
                  </div>

                  <div className="space-y-3">
                    {rxResult.items.map((item, idx) => {
                      const matches = matchProductToQuery(
                        {
                          nameEn: item.medicationNameEn,
                          nameAr: item.medicationNameAr,
                          activeIngredient: item.activeIngredient,
                        },
                        allProducts,
                      );
                      const itemDisp = item.dispensingType || 'prescription';
                      const matchWithPhoto = matches.slice(0, 2).find(
                        (m) =>
                          !isOutdatedOrMockupImage(m.imageUrl) &&
                          (!m.imageUrl.startsWith('media:') ||
                            Boolean(localMediaMap[m.id] || mediaMap[m.id])),
                      );
                      const primaryMatch = matchWithPhoto || matches[0];
                      const primaryResolvedUrl =
                        (matchWithPhoto
                          ? localMediaMap[matchWithPhoto.id] ||
                            mediaMap[matchWithPhoto.id] ||
                            matchWithPhoto.imageUrl
                          : '') ||
                        rxFetchedImageMap[idx] ||
                        (primaryMatch
                          ? localMediaMap[primaryMatch.id] || mediaMap[primaryMatch.id]
                          : '');
                      return (
                        <div
                          key={`${item.rawText}-${idx}`}
                          className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="flex items-start gap-3">
                              <ProductImageBox
                                imageUrl={rxFetchedImageMap[idx] || primaryMatch?.imageUrl || ''}
                                resolvedMediaUrl={primaryResolvedUrl}
                                nameAr={item.medicationNameAr || item.medicationNameEn}
                                nameEn={item.medicationNameEn || item.medicationNameAr}
                                category={primaryMatch?.category || 'medicines'}
                                dosageForm={item.dosageForm || primaryMatch?.dosageForm || ''}
                                className="w-16 h-16"
                              />
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                                  {idx + 1}.{' '}
                                  {item.medicationNameAr || item.medicationNameEn}{' '}
                                  {item.dosageStrength && (
                                    <span className="font-mono-num text-emerald-700 dark:text-emerald-400">
                                      ({item.dosageStrength})
                                    </span>
                                  )}
                                </p>
                                <span
                                  className={`text-[11px] font-bold px-2 py-0.5 rounded ${
                                    itemDisp === 'controlled'
                                      ? 'bg-purple-700 text-white'
                                      : itemDisp === 'prescription'
                                        ? 'bg-rose-600 text-white'
                                        : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
                                  }`}
                                >
                                  {getDispensingLabelAr(itemDisp)}
                                </span>
                                {item.requiresFridge && (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded bg-sky-600 text-white">
                                    <Snowflake className="w-3 h-3" />
                                    دواء ثلاجة 2°C-8°C
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-slate-500 dark:text-slate-400">
                                النص المقروء: {item.rawText} · المادة الفعالة:{' '}
                                {item.activeIngredient} · الشكل: {item.dosageForm}
                              </p>
                              {item.frequency && (
                                <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                                  الجرعة: {item.frequency}
                                </p>
                              )}
                              </div>
                            </div>
                            <span className="text-xs font-mono-num font-bold text-slate-600 dark:text-slate-300">
                              ثقة القراءة: {item.confidencePercent}%
                            </span>
                          </div>

                          {item.confidencePercent < 100 &&
                            item.possibleAlternatives?.length > 0 && (
                              <p className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 rounded-lg px-3 py-1.5">
                                أقرب الاحتمالات الممكنة:{' '}
                                {item.possibleAlternatives.join(' · ')}
                              </p>
                            )}

                          {matches.length === 0 ? (
                            <p className="text-xs text-rose-600 dark:text-rose-400">
                              غير مطابق حالياً في المخزون — يرجى البحث بالاسم العلمي أو مراجعة الصيدلي.
                            </p>
                          ) : (
                            <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                              {matches.slice(0, 2).map((prod) => {
                                const pricing = getActiveDiscountInfo(prod, nowMs);
                                const stock = getStockBadge(prod.stockQty);
                                return (
                                  <div
                                    key={prod.id}
                                    className="flex flex-wrap items-center justify-between gap-2 text-xs"
                                  >
                                    <div className="flex items-center gap-2.5 min-w-0">
                                      <ProductImageBox
                                        imageUrl={prod.imageUrl}
                                        resolvedMediaUrl={
                                          localMediaMap[prod.id] ||
                                          mediaMap[prod.id] ||
                                          rxFetchedImageMap[idx] ||
                                          ''
                                        }
                                        nameAr={prod.nameAr}
                                        nameEn={prod.nameEn}
                                        category={prod.category}
                                        dosageForm={prod.dosageForm}
                                        className="w-11 h-11"
                                      />
                                      <div className="min-w-0">
                                        <span className="font-bold text-slate-800 dark:text-slate-200">
                                          {prod.nameAr}
                                        </span>{' '}
                                        <span className="text-slate-500">
                                          ({stock.label}: {prod.stockQty})
                                        </span>
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-2">
                                      <span className="font-mono-num font-bold text-emerald-700 dark:text-emerald-300">
                                        {formatKwd(pricing.effectivePrice)}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => onOpenAlternatives(prod)}
                                        className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 font-semibold cursor-pointer"
                                      >
                                        البدائل
                                      </button>
                                      <button
                                        type="button"
                                        disabled={prod.stockQty <= 0}
                                        onClick={() => onAddToBasket(prod)}
                                        className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white font-semibold cursor-pointer"
                                      >
                                        + للسلة
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Bottom Handwritten Warning */}
                  {showHandwrittenWarning && (
                    <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-200 flex items-center gap-2 text-xs font-bold">
                      <AlertTriangle className="w-5 h-5 shrink-0 text-rose-600 dark:text-rose-400" />
                      <span>
                        تنبيه: وصفة مكتوبة بخط اليد — يرجى مراجعة الصيدلي المناوب للأرقام والتركيز قبل الصرف
                      </span>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Bottom Safety Footer */}
        <div className="px-5 py-3 bg-amber-50 dark:bg-amber-950/40 border-t border-amber-200 dark:border-amber-900/60 flex items-center gap-2 text-xs font-semibold text-amber-900 dark:text-amber-200">
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>
            تنبيه هام: هذه النتائج للاستعلام والمساعدة في الكول سنتر فقط — يجب مراجعة الصيدلي المناوب قبل صرف أي دواء أو اعتماد البديل
          </span>
        </div>
      </div>
    </div>
  );
}
