import React, { useState } from 'react';
import {
  Check,
  Copy,
  Cross,
  ExternalLink,
  Loader2,
  Lock,
  Mail,
  Moon,
  RefreshCw,
  ShieldAlert,
  Sun,
  UserPlus,
  LogIn,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';

interface AuthGateProps {
  darkMode: boolean;
  onToggleDark: () => void;
}

function mapAuthErrorToArabic(err: unknown): {
  message: string;
  showRedirectFallback?: boolean;
} {
  const code = (err as { code?: string })?.code || '';
  switch (code) {
    case 'auth/operation-not-allowed':
      return {
        message:
          'مزود البريد الإلكتروني وكلمة المرور غير مفعّل حالياً في وحدة تحكم Firebase. يرجى تفعيله من Firebase Console > Authentication > Sign-in method > Email/Password، أو استخدام الدخول الفوري عبر Google.',
      };
    case 'auth/unauthorized-domain':
      return {
        message: `النطاق الحالي (${window.location.hostname}) غير مضاف في النطاقات المصرح بها في Firebase Auth > Settings > Authorized domains.`,
      };
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return { message: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.' };
    case 'auth/email-already-in-use':
      return { message: 'هذا البريد الإلكتروني مسجل مسبقاً. يمكنك تسجيل الدخول مباشرة.' };
    case 'auth/weak-password':
      return { message: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل.' };
    case 'auth/invalid-email':
      return { message: 'صيغة البريد الإلكتروني غير صحيحة.' };
    case 'auth/popup-blocked':
      return {
        message:
          'قام المتصفح بحظر نافذة تسجيل الدخول المنبثقة. يمكنك السماح بالنوافذ المنبثقة أو استخدام خيار الدخول بإعادة التوجيه أدناه.',
        showRedirectFallback: true,
      };
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return {
        message:
          'تم إغلاق نافذة تسجيل الدخول قبل إتمام العملية. إذا تكررت المشكلة في متصفحك، جرب الدخول بإعادة التوجيه أدناه.',
        showRedirectFallback: true,
      };
    case 'auth/network-request-failed':
      return { message: 'تعذر الاتصال بخادم المصادقة. يرجى التحقق من اتصال الإنترنت.' };
    case 'auth/too-many-requests':
      return { message: 'تم تجاوز عدد المحاولات المسموح. يرجى الانتظار قليلاً ثم المحاولة.' };
    default:
      return {
        message:
          err instanceof Error
            ? `${err.message}${code ? ` (${code})` : ''}`
            : 'حدث خطأ أثناء تسجيل الدخول. يرجى المحاولة مرة أخرى.',
        showRedirectFallback: true,
      };
  }
}

export function AuthGate({ darkMode, onToggleDark }: AuthGateProps) {
  const {
    firebaseUser,
    needsVerification,
    isDeactivated,
    authError,
    clearAuthError,
    retryProfileSync,
    signInWithEmail,
    registerWithEmail,
    signInWithGoogle,
    signInWithGoogleRedirect,
    resendVerificationEmail,
    refreshVerificationStatus,
    logout,
  } = useAuth();

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [showPopupWorkaround, setShowPopupWorkaround] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [infoMsg, setInfoMsg] = useState('');

  const isInIframe =
    typeof window !== 'undefined' &&
    (() => {
      try {
        return window.self !== window.top;
      } catch {
        return true;
      }
    })();
  const currentAppUrl = typeof window !== 'undefined' ? window.location.href : '';

  if (isDeactivated) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-900/60 rounded-xl p-6 space-y-4 text-center">
          <div className="w-12 h-12 rounded-xl bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            تم إيقاف الحساب مؤقتاً
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            تم تعطيل صلاحية الدخول لهذا الحساب من قِبل مالك الصيدلية. يرجى مراجعة
            المشرف لإعادة التفعيل.
          </p>
          <button
            type="button"
            onClick={() => void logout()}
            className="w-full py-2.5 px-4 bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 text-white text-sm font-semibold rounded-lg transition-colors cursor-pointer"
          >
            تسجيل الخروج
          </button>
        </div>
      </div>
    );
  }

  if (firebaseUser && needsVerification) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-3 text-emerald-600 dark:text-emerald-400">
            <Mail className="w-6 h-6 shrink-0" />
            <h1 className="text-lg font-bold">تفعيل البريد الإلكتروني مطلوب</h1>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            لحماية بيانات الصيدلية والروشتات، يرجى فتح رسالة التفعيل المرسلة إلى{' '}
            <span className="font-mono-num font-semibold text-slate-900 dark:text-slate-100">
              {firebaseUser.email}
            </span>{' '}
            ثم الضغط على زر التحديث أدناه.
          </p>
          {infoMsg && (
            <p className="text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/60 rounded-lg p-3">
              {infoMsg}
            </p>
          )}
          <div className="flex flex-col gap-2.5">
            <button
              type="button"
              disabled={loading}
              onClick={async () => {
                setLoading(true);
                await refreshVerificationStatus();
                setLoading(false);
              }}
              className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-semibold rounded-lg transition-colors cursor-pointer"
            >
              {loading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <RefreshCw className="w-4 h-4" />
              )}
              لقد قمت بالتفعيل — متابعة الدخول
            </button>
            <button
              type="button"
              onClick={async () => {
                await resendVerificationEmail();
                setInfoMsg('تمت إعادة إرسال رابط التفعيل إلى بريدك الإلكتروني.');
              }}
              className="w-full py-2.5 px-4 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium rounded-lg transition-colors cursor-pointer"
            >
              إعادة إرسال رابط التفعيل
            </button>
            <button
              type="button"
              onClick={() => void logout()}
              className="w-full py-2 text-xs text-slate-500 hover:text-slate-700 dark:text-slate-400 cursor-pointer"
            >
              العودة وتسجيل الدخول بحساب آخر
            </button>
          </div>
        </div>
      </div>
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg('');
    setShowPopupWorkaround(false);
    clearAuthError();
    setInfoMsg('');
    const raw = identifier.trim();
    if (!raw || !password) {
      setErrorMsg('يرجى إدخال البريد الإلكتروني وكلمة المرور.');
      return;
    }

    const emailToUse = raw.includes('@') ? raw : `${raw}@saydaliyati.kw`;
    setLoading(true);
    try {
      if (mode === 'login') {
        await signInWithEmail(emailToUse, password);
      } else {
        if (!displayName.trim()) {
          setErrorMsg('يرجى إدخال الاسم الكامل للموظف.');
          setLoading(false);
          return;
        }
        await registerWithEmail(
          emailToUse,
          password,
          displayName.trim(),
          username.trim() || raw.split('@')[0],
        );
      }
    } catch (err) {
      const mapped = mapAuthErrorToArabic(err);
      setErrorMsg(mapped.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleGoogleLogin() {
    setErrorMsg('');
    setShowPopupWorkaround(false);
    clearAuthError();
    setLoading(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      const mapped = mapAuthErrorToArabic(err);
      if (isInIframe && mapped.showRedirectFallback) {
        setErrorMsg(
          'متصفح الهاتف داخل نافذة المعاينة يحظر نافذة تسجيل الدخول لـ Google (وإعادة التوجيه لا تعمل داخل الإطار المضمّن). افتح التطبيق في تبويب مستقل بالزر أدناه لإتمام الدخول فوراً.',
        );
      } else {
        setErrorMsg(mapped.message);
      }
      setShowPopupWorkaround(Boolean(mapped.showRedirectFallback));
    } finally {
      setLoading(false);
    }
  }

  async function handleCopyUrl() {
    if (!currentAppUrl) return;
    try {
      await navigator.clipboard.writeText(currentAppUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  }

  const displayedError = errorMsg || authError;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col justify-between p-4 sm:p-8">
      <div className="flex items-center justify-between max-w-5xl w-full mx-auto">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-lg bg-emerald-600 text-white flex items-center justify-center">
            <Cross className="w-5 h-5" />
          </div>
          <span className="text-lg font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
            صيدليتي — إدارة الصيدلية
          </span>
        </div>
        <button
          type="button"
          onClick={onToggleDark}
          aria-label="تبديل الوضع الليلي والنهاري"
          className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
        >
          {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
        </button>
      </div>

      <div className="max-w-md w-full mx-auto my-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-8 space-y-5">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">
            تسجيل دخول فريق الصيدلية
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            الدخول الإجباري لنظام الكول سنتر وإدارة المخزون السحابي المشترك
          </p>
        </div>

        {displayedError && (
          <div className="p-3.5 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/70 text-xs font-medium text-rose-700 dark:text-rose-300 leading-relaxed space-y-2.5">
            <p>{displayedError}</p>
            {showPopupWorkaround && isInIframe && (
              <div className="flex flex-col sm:flex-row gap-2 pt-1">
                <a
                  href={currentAppUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                  فتح التطبيق في تبويب مستقل
                </a>
                <button
                  type="button"
                  onClick={() => void handleCopyUrl()}
                  className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-900 text-rose-800 dark:text-rose-200 font-semibold text-xs cursor-pointer"
                >
                  {copiedUrl ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                      تم النسخ
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      نسخ الرابط
                    </>
                  )}
                </button>
              </div>
            )}
            {showPopupWorkaround && !isInIframe && (
              <button
                type="button"
                onClick={() => void signInWithGoogleRedirect()}
                className="inline-flex items-center gap-1.5 font-bold underline text-rose-800 dark:text-rose-200 cursor-pointer"
              >
                جرب الدخول عبر إعادة التوجيه بدلاً من النافذة المنبثقة
              </button>
            )}
          </div>
        )}

        {firebaseUser && (
          <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 space-y-2">
            <p className="text-xs font-semibold text-emerald-800 dark:text-emerald-200">
              تم التحقق من الحساب ({firebaseUser.email}) — اضغط لفتح لوحة الصيدلية:
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={loading}
                onClick={async () => {
                  setLoading(true);
                  await retryProfileSync();
                  setLoading(false);
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
              >
                {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                فتح لوحة الصيدلية
              </button>
              <button
                type="button"
                onClick={() => void logout()}
                className="py-2 px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                تبديل الحساب
              </button>
            </div>
          </div>
        )}

        <button
          type="button"
          disabled={loading}
          onClick={handleGoogleLogin}
          className="w-full inline-flex items-center justify-center gap-3 py-3 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-semibold text-sm transition-colors cursor-pointer"
        >
          {loading ? (
            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
          ) : (
            <LogIn className="w-4 h-4 shrink-0" />
          )}
          الدخول السريع بحساب Google المعتمد
        </button>

        <div className="flex items-center gap-3 text-xs text-slate-400">
          <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
          <span>أو عبر البريد الإلكتروني / اسم المستخدم</span>
          <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setErrorMsg('');
            }}
            className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              mode === 'login'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            تسجيل الدخول
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setErrorMsg('');
            }}
            className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              mode === 'register'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            تفعيل حساب موظف جديد
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'register' && (
            <>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  الاسم الكامل
                </label>
                <input
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="مثال: د. سارة العتيبي"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  اسم المستخدم
                </label>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="sara_pharma"
                  dir="ltr"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-slate-100 text-left focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
                />
              </div>
            </>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              البريد الإلكتروني أو اسم المستخدم
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                required
                dir="ltr"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="name@pharmacy.kw"
                className="w-full pr-10 pl-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-slate-100 text-left focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              كلمة المرور
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="password"
                required
                dir="ltr"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full pr-10 pl-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-slate-100 text-left focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 disabled:opacity-60 text-white text-sm font-semibold transition-colors cursor-pointer"
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : mode === 'login' ? (
              <LogIn className="w-4 h-4" />
            ) : (
              <UserPlus className="w-4 h-4" />
            )}
            {mode === 'login' ? 'دخول بالبريد وكلمة المرور' : 'إنشاء وتفعيل الحساب'}
          </button>
        </form>
      </div>

      <p className="text-center text-xs text-slate-400 dark:text-slate-500">
        صيدليتي — نظام إدارة كول سنتر الصيدلية · جميع الأسعار بالدينار الكويتي (د.ك)
      </p>
    </div>
  );
}
