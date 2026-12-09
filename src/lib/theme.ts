import {
  DEFAULT_STAFF_PERMISSIONS,
  OWNER_PERMISSIONS,
  StaffPermissions,
  ThemeAccentKey,
  UserProfile,
} from '../types/pharmacy';

export interface ThemeAccentTokens {
  key: ThemeAccentKey;
  label: string;
  swatchClass: string;
  primaryBg: string;
  primaryText: string;
  softBg: string;
  softBorder: string;
  softText: string;
  badgeSolid: string;
  ringFocus: string;
}

export const THEME_ACCENTS: Record<ThemeAccentKey, ThemeAccentTokens> = {
  emerald: {
    key: 'emerald',
    label: 'الأخضر الطبي (الافتراضي)',
    swatchClass: 'bg-emerald-600',
    primaryBg: 'bg-emerald-600 hover:bg-emerald-700 text-white',
    primaryText: 'text-emerald-700 dark:text-emerald-400',
    softBg: 'bg-emerald-50 dark:bg-emerald-950/60',
    softBorder: 'border-emerald-200 dark:border-emerald-800/70',
    softText: 'text-emerald-700 dark:text-emerald-300',
    badgeSolid: 'bg-emerald-600 text-white',
    ringFocus: 'focus:ring-emerald-500/40 focus:border-emerald-500',
  },
  teal: {
    key: 'teal',
    label: 'الفيروزي الصحي',
    swatchClass: 'bg-teal-600',
    primaryBg: 'bg-teal-600 hover:bg-teal-700 text-white',
    primaryText: 'text-teal-700 dark:text-teal-400',
    softBg: 'bg-teal-50 dark:bg-teal-950/60',
    softBorder: 'border-teal-200 dark:border-teal-800/70',
    softText: 'text-teal-700 dark:text-teal-300',
    badgeSolid: 'bg-teal-600 text-white',
    ringFocus: 'focus:ring-teal-500/40 focus:border-teal-500',
  },
  blue: {
    key: 'blue',
    label: 'الأزرق السريري',
    swatchClass: 'bg-blue-600',
    primaryBg: 'bg-blue-600 hover:bg-blue-700 text-white',
    primaryText: 'text-blue-700 dark:text-blue-400',
    softBg: 'bg-blue-50 dark:bg-blue-950/60',
    softBorder: 'border-blue-200 dark:border-blue-800/70',
    softText: 'text-blue-700 dark:text-blue-300',
    badgeSolid: 'bg-blue-600 text-white',
    ringFocus: 'focus:ring-blue-500/40 focus:border-blue-500',
  },
  indigo: {
    key: 'indigo',
    label: 'النيلي الحديث',
    swatchClass: 'bg-indigo-600',
    primaryBg: 'bg-indigo-600 hover:bg-indigo-700 text-white',
    primaryText: 'text-indigo-700 dark:text-indigo-400',
    softBg: 'bg-indigo-50 dark:bg-indigo-950/60',
    softBorder: 'border-indigo-200 dark:border-indigo-800/70',
    softText: 'text-indigo-700 dark:text-indigo-300',
    badgeSolid: 'bg-indigo-600 text-white',
    ringFocus: 'focus:ring-indigo-500/40 focus:border-indigo-500',
  },
};

export function getThemeTokens(accent?: ThemeAccentKey): ThemeAccentTokens {
  return THEME_ACCENTS[accent || 'emerald'] || THEME_ACCENTS.emerald;
}

export function resolveEffectivePermissions(profile: UserProfile | null): StaffPermissions {
  if (!profile) return { ...DEFAULT_STAFF_PERMISSIONS };
  if (profile.role === 'owner') return { ...OWNER_PERMISSIONS };
  return {
    ...DEFAULT_STAFF_PERMISSIONS,
    ...(profile.permissions || {}),
  };
}
