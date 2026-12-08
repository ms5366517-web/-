import { useEffect, useState } from 'react';
import { Pill, Sparkles, HeartPulse, Package } from 'lucide-react';
import { ProductCategory } from '../types/pharmacy';

interface ProductImageBoxProps {
  imageUrl: string;
  resolvedMediaUrl?: string;
  nameAr: string;
  nameEn: string;
  category: ProductCategory;
  className?: string;
}

export function ProductImageBox({
  imageUrl,
  resolvedMediaUrl,
  nameAr,
  nameEn,
  category,
  className = 'w-24 h-20',
}: ProductImageBoxProps) {
  const [failed, setFailed] = useState(false);

  const effectiveSrc =
    imageUrl.startsWith('media:') ? resolvedMediaUrl || '' : imageUrl;

  useEffect(() => {
    setFailed(false);
  }, [effectiveSrc]);

  if (effectiveSrc && !failed) {
    return (
      <div
        className={`${className} shrink-0 rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-slate-900 p-1`}
      >
        <img
          key={effectiveSrc}
          src={effectiveSrc}
          alt={nameAr || nameEn}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="w-full h-full object-contain"
        />
      </div>
    );
  }

  const CategoryIcon =
    category === 'medicines'
      ? Pill
      : category === 'skincare'
        ? Sparkles
        : category === 'vitamins'
          ? HeartPulse
          : Package;

  return (
    <div
      className={`${className} shrink-0 rounded-lg border border-slate-200 dark:border-slate-700/80 bg-gradient-to-br from-emerald-50 to-slate-100 dark:from-emerald-950/40 dark:to-slate-800/90 flex flex-col items-center justify-center p-2 text-emerald-700 dark:text-emerald-300`}
      aria-label={nameAr || nameEn}
    >
      <CategoryIcon className="w-6 h-6 opacity-80" />
      <span className="mt-1 text-[10px] font-medium text-slate-500 dark:text-slate-400 truncate max-w-full">
        {nameEn ? nameEn.split(' ')[0] : 'صنف'}
      </span>
    </div>
  );
}
