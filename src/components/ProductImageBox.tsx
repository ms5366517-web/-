import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Droplets,
  HeartPulse,
  Loader2,
  Package,
  Pill,
  Sparkles,
  Syringe,
  Wind,
} from 'lucide-react';
import { ProductCategory } from '../types/pharmacy';
import { extractStrengthLabel, normalizeText } from '../lib/formatters';
import { isOutdatedOrMockupImage } from '../lib/pharmacyService';

interface ProductImageBoxProps {
  imageUrl: string;
  resolvedMediaUrl?: string;
  nameAr: string;
  nameEn: string;
  category: ProductCategory;
  dosageForm?: string;
  className?: string;
  onQuickPhoto?: (file: File) => void | Promise<void>;
}

function getDosageVisual(
  dosageForm: string,
  nameEn: string,
  category: ProductCategory,
) {
  const hay = normalizeText(`${dosageForm} ${nameEn}`);
  if (
    hay.includes('inj') ||
    hay.includes('pen') ||
    hay.includes('amp') ||
    hay.includes('حقن') ||
    hay.includes('قلم') ||
    hay.includes('امبول') ||
    hay.includes('إنسولين') ||
    hay.includes('انسولين')
  ) {
    return {
      Icon: Syringe,
      bg: 'from-sky-50 to-indigo-50 dark:from-sky-950/50 dark:to-indigo-950/50',
      text: 'text-sky-700 dark:text-sky-300',
    };
  }
  if (
    hay.includes('inhal') ||
    hay.includes('spray') ||
    hay.includes('nasal') ||
    hay.includes('بخاخ') ||
    hay.includes('استنشاق')
  ) {
    return {
      Icon: Wind,
      bg: 'from-teal-50 to-cyan-50 dark:from-teal-950/50 dark:to-cyan-950/50',
      text: 'text-teal-700 dark:text-teal-300',
    };
  }
  if (
    hay.includes('syrup') ||
    hay.includes('drop') ||
    hay.includes('susp') ||
    hay.includes('solution') ||
    hay.includes('liquid') ||
    hay.includes('شراب') ||
    hay.includes('قطر') ||
    hay.includes('محلول')
  ) {
    return {
      Icon: Droplets,
      bg: 'from-blue-50 to-slate-100 dark:from-blue-950/50 dark:to-slate-900',
      text: 'text-blue-700 dark:text-blue-300',
    };
  }
  if (
    category === 'skincare' ||
    hay.includes('cream') ||
    hay.includes('gel') ||
    hay.includes('oint') ||
    hay.includes('lotion') ||
    hay.includes('serum') ||
    hay.includes('كريم') ||
    hay.includes('مرهم') ||
    hay.includes('غسول') ||
    hay.includes('جل')
  ) {
    return {
      Icon: Sparkles,
      bg: 'from-violet-50 to-slate-100 dark:from-violet-950/40 dark:to-slate-900',
      text: 'text-violet-700 dark:text-violet-300',
    };
  }
  if (category === 'vitamins') {
    return {
      Icon: HeartPulse,
      bg: 'from-amber-50 to-emerald-50 dark:from-amber-950/40 dark:to-emerald-950/40',
      text: 'text-amber-700 dark:text-amber-300',
    };
  }
  if (category === 'other') {
    return {
      Icon: Package,
      bg: 'from-slate-50 to-slate-100 dark:from-slate-800 dark:to-slate-900',
      text: 'text-slate-600 dark:text-slate-300',
    };
  }
  return {
    Icon: Pill,
    bg: 'from-emerald-50 to-teal-50 dark:from-emerald-950/40 dark:to-slate-900',
    text: 'text-emerald-700 dark:text-emerald-300',
  };
}

export function ProductImageBox({
  imageUrl,
  resolvedMediaUrl,
  nameAr,
  nameEn,
  category,
  dosageForm = '',
  className = 'w-24 h-20',
  onQuickPhoto,
}: ProductImageBoxProps) {
  const [failed, setFailed] = useState(false);
  const [uploading, setUploading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const isInvalidOrAuto = isOutdatedOrMockupImage(imageUrl);
  const effectiveSrc = isInvalidOrAuto
    ? resolvedMediaUrl && !isOutdatedOrMockupImage(resolvedMediaUrl)
      ? resolvedMediaUrl
      : ''
    : imageUrl.startsWith('media:')
      ? resolvedMediaUrl || ''
      : imageUrl;

  useEffect(() => {
    setFailed(false);
  }, [effectiveSrc]);

  async function handleQuickCapture(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onQuickPhoto) return;
    setUploading(true);
    try {
      await onQuickPhoto(file);
    } finally {
      setUploading(false);
    }
  }

  const quickCameraOverlay = onQuickPhoto ? (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleQuickCapture}
        onClick={(e) => e.stopPropagation()}
        className="hidden"
      />
      <button
        type="button"
        disabled={uploading}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          inputRef.current?.click();
        }}
        title="تصوير / رفع صورة العلبة الحقيقية"
        className="absolute bottom-1.5 left-1.5 z-10 w-7 h-7 rounded-lg bg-slate-900/80 hover:bg-emerald-600 text-white flex items-center justify-center shadow-sm transition-colors cursor-pointer disabled:opacity-60"
      >
        {uploading ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
        ) : (
          <Camera className="w-3.5 h-3.5" />
        )}
      </button>
    </>
  ) : null;

  if (effectiveSrc && !failed) {
    return (
      <div
        className={`relative ${className} shrink-0 rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900 p-1`}
      >
        <img
          key={effectiveSrc}
          src={effectiveSrc}
          alt={nameAr || nameEn}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="w-full h-full object-contain"
        />
        {quickCameraOverlay}
      </div>
    );
  }

  const { Icon, bg, text } = getDosageVisual(dosageForm, nameEn, category);
  const strength = extractStrengthLabel(nameEn, nameAr, dosageForm);
  const shortBrand = (nameEn || nameAr || 'صنف').trim().split(/\s+/).slice(0, 2).join(' ');

  return (
    <div
      className={`relative ${className} shrink-0 rounded-lg border border-slate-200 dark:border-slate-700/80 bg-gradient-to-br ${bg} flex flex-col items-center justify-center p-2 ${text} overflow-hidden`}
      aria-label={nameAr || nameEn}
    >
      <Icon className="w-6 h-6 opacity-85 shrink-0" />
      {strength && (
        <span
          dir="ltr"
          className="mt-1 px-1.5 py-0.5 rounded bg-white/85 dark:bg-slate-950/75 border border-slate-200/70 dark:border-slate-700 text-[10px] font-extrabold font-mono-num leading-none max-w-full truncate"
        >
          {strength}
        </span>
      )}
      <span
        dir="ltr"
        className="mt-1 text-[10px] font-semibold text-slate-600 dark:text-slate-300 truncate max-w-full leading-tight"
      >
        {shortBrand}
      </span>
      {quickCameraOverlay}
    </div>
  );
}
