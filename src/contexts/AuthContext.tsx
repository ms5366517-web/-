import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import {
  User,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  GoogleAuthProvider,
  sendEmailVerification,
  signOut,
  updateProfile,
} from 'firebase/auth';
import { doc, getDoc, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  auth,
  BOOTSTRAPPED_OWNER_EMAIL,
  db,
  testConnection,
} from '../lib/firebase';
import {
  DEFAULT_PHARMACY_SETTINGS,
  DEFAULT_STAFF_PERMISSIONS,
  PharmacySettings,
  StaffPermissions,
  UserProfile,
} from '../types/pharmacy';
import {
  findInviteByEmail,
  logActivity,
  subscribePharmacySettings,
} from '../lib/pharmacyService';
import { resolveEffectivePermissions } from '../lib/theme';
import { withTimeout } from '../lib/formatters';

interface AuthContextValue {
  firebaseUser: User | null;
  profile: UserProfile | null;
  effectivePermissions: StaffPermissions;
  settings: PharmacySettings;
  profileSynced: boolean;
  authReady: boolean;
  needsVerification: boolean;
  isDeactivated: boolean;
  authError: string;
  clearAuthError: () => void;
  retryProfileSync: () => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  registerWithEmail: (
    email: string,
    password: string,
    displayName: string,
    username: string,
  ) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  signInWithGoogleRedirect: () => Promise<void>;
  resendVerificationEmail: () => Promise<void>;
  refreshVerificationStatus: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const PROFILE_CACHE_PREFIX = 'saydaliyati_profile_v1_';

function readCachedProfile(uid: string): UserProfile | null {
  try {
    const raw = localStorage.getItem(`${PROFILE_CACHE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UserProfile;
    if (parsed && parsed.uid === uid && parsed.role && typeof parsed.active === 'boolean') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function writeCachedProfile(profile: UserProfile): void {
  try {
    localStorage.setItem(
      `${PROFILE_CACHE_PREFIX}${profile.uid}`,
      JSON.stringify({
        uid: profile.uid,
        displayName: profile.displayName,
        username: profile.username,
        email: profile.email,
        role: profile.role,
        active: profile.active,
        permissions: profile.permissions || DEFAULT_STAFF_PERMISSIONS,
      }),
    );
  } catch {
    // ignore storage quota errors
  }
}

function clearCachedProfile(uid?: string): void {
  try {
    if (uid) {
      localStorage.removeItem(`${PROFILE_CACHE_PREFIX}${uid}`);
    }
  } catch {
    // ignore
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [settings, setSettings] = useState<PharmacySettings>(DEFAULT_PHARMACY_SETTINGS);
  const [profileSynced, setProfileSynced] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [needsVerification, setNeedsVerification] = useState(false);
  const [isDeactivated, setIsDeactivated] = useState(false);
  const [authError, setAuthError] = useState('');

  const inFlightSyncRef = useRef<{ uid: string; promise: Promise<void> } | null>(null);

  async function executeSyncUserProfile(user: User): Promise<void> {
    if (!user.emailVerified) {
      setNeedsVerification(true);
      setProfile(null);
      setIsDeactivated(false);
      setAuthError('');
      return;
    }

    setNeedsVerification(false);
    setAuthError('');

    const rawEmail = (user.email || `${user.uid}@pharmacy.local`).trim().slice(0, 150);
    const emailLower = rawEmail.toLowerCase();
    const isBootstrapped = emailLower === BOOTSTRAPPED_OWNER_EMAIL;

    // 1. Instant hydration from cache or verified auth token so workspace opens immediately without spinning
    const cached = readCachedProfile(user.uid);
    const instantProfile: UserProfile = cached || {
      uid: user.uid,
      displayName: (user.displayName || emailLower.split('@')[0] || 'موظف الصيدلية')
        .trim()
        .slice(0, 100),
      username: (emailLower.split('@')[0] || user.uid.slice(0, 8))
        .trim()
        .slice(0, 60),
      email: rawEmail,
      role: isBootstrapped ? 'owner' : 'staff',
      active: true,
    };

    if (!instantProfile.active && !isBootstrapped) {
      setIsDeactivated(true);
      setProfile(instantProfile);
      setProfileSynced(false);
    } else {
      setIsDeactivated(false);
      setProfile(instantProfile);
      if (isBootstrapped || cached) {
        setProfileSynced(true);
      }
    }
    setAuthReady(true);

    // 2. Authoritative Firestore sync in background / non-blocking
    const userRef = doc(db, 'users', user.uid);
    try {
      const snap = await withTimeout(getDoc(userRef), 5000);
      if (snap.exists()) {
        const remote = snap.data() as UserProfile;
        writeCachedProfile(remote);
        if (!isBootstrapped && !remote.active) {
          setIsDeactivated(true);
          setProfile(remote);
          setProfileSynced(false);
          return;
        }
        setIsDeactivated(false);
        setProfile(remote);
        setProfileSynced(true);
        try {
          const loginMarkKey = `saydaliyati_login_logged_${remote.uid}`;
          if (!sessionStorage.getItem(loginMarkKey)) {
            sessionStorage.setItem(loginMarkKey, '1');
            void logActivity(
              remote,
              'login',
              `تسجيل دخول ${remote.role === 'owner' ? 'مالك الصيدلية' : 'موظف الكول سنتر'}: ${remote.displayName}`,
            ).catch(() => {});
          }
        } catch {
          // ignore storage errors
        }
        return;
      }

      // First-time user creation in Firestore
      const invite =
        !isBootstrapped && emailLower
          ? await withTimeout(findInviteByEmail(emailLower), 5000).catch(() => null)
          : null;

      if (invite && !invite.active && !isBootstrapped) {
        setIsDeactivated(true);
        setProfile(null);
        clearCachedProfile(user.uid);
        return;
      }

      const createdProfile: UserProfile = {
        uid: user.uid,
        displayName: (
          invite?.displayName ||
          user.displayName ||
          emailLower.split('@')[0] ||
          'موظف الصيدلية'
        )
          .trim()
          .slice(0, 100),
        username: (
          invite?.username ||
          emailLower.split('@')[0] ||
          user.uid.slice(0, 8)
        )
          .trim()
          .slice(0, 60),
        email: rawEmail,
        role: isBootstrapped ? 'owner' : 'staff',
        active: true,
        permissions: DEFAULT_STAFF_PERMISSIONS,
      };

      await setDoc(userRef, {
        ...createdProfile,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      writeCachedProfile(createdProfile);
      setIsDeactivated(false);
      setProfile(createdProfile);
      setProfileSynced(true);

      try {
        sessionStorage.setItem(`saydaliyati_login_logged_${createdProfile.uid}`, '1');
      } catch {
        // ignore
      }
      void logActivity(
        createdProfile,
        'login',
        `تسجيل دخول ${createdProfile.role === 'owner' ? 'مالك الصيدلية' : 'موظف الكول سنتر'}: ${createdProfile.displayName}`,
      ).catch(() => {});
    } catch (err) {
      // Keep user inside workspace if cached/bootstrapped; surface error only if uncached non-owner permission issue
      const message = err instanceof Error ? err.message : '';
      if (!cached && !isBootstrapped && message.includes('permission')) {
        setAuthError('تعذر التحقق من صلاحيات الحساب في قاعدة البيانات. يرجى مراجعة مالك الصيدلية.');
        setProfile(null);
      }
    }
  }

  function syncUserProfile(user: User): Promise<void> {
    if (inFlightSyncRef.current && inFlightSyncRef.current.uid === user.uid) {
      return inFlightSyncRef.current.promise;
    }
    const promise = executeSyncUserProfile(user).finally(() => {
      if (inFlightSyncRef.current?.uid === user.uid) {
        inFlightSyncRef.current = null;
      }
    });
    inFlightSyncRef.current = { uid: user.uid, promise };
    return promise;
  }

  useEffect(() => {
    void testConnection();
    const bootGuard = setTimeout(() => {
      setAuthReady(true);
    }, 700);

    void getRedirectResult(auth)
      .then((res) => {
        if (res?.user) {
          return syncUserProfile(res.user);
        }
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : '';
        if (msg) setAuthError(msg);
      });

    const unsub = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      if (!user) {
        setProfile(null);
        setProfileSynced(false);
        setNeedsVerification(false);
        setIsDeactivated(false);
        clearTimeout(bootGuard);
        setAuthReady(true);
        return;
      }
      try {
        await syncUserProfile(user);
      } finally {
        clearTimeout(bootGuard);
        setAuthReady(true);
      }
    });

    return () => {
      clearTimeout(bootGuard);
      unsub();
    };
  }, []);

  // Live subscription to own user profile (permissions, role, active state update instantly when Owner changes them)
  useEffect(() => {
    if (!firebaseUser || !profileSynced) return;
    const isBootstrapped =
      (firebaseUser.email || '').trim().toLowerCase() === BOOTSTRAPPED_OWNER_EMAIL;
    const unsub = onSnapshot(
      doc(db, 'users', firebaseUser.uid),
      (snap) => {
        if (!snap.exists()) return;
        const remote = snap.data() as UserProfile;
        writeCachedProfile(remote);
        if (!isBootstrapped && !remote.active) {
          setIsDeactivated(true);
          setProfile(remote);
          return;
        }
        setIsDeactivated(false);
        setProfile(remote);
      },
      () => {
        // ignore transient snapshot errors
      },
    );
    return unsub;
  }, [firebaseUser?.uid, profileSynced]);

  // Live subscription to shared pharmacy branding & theme settings
  useEffect(() => {
    if (!profile || !profile.active || !profileSynced) return;
    const unsub = subscribePharmacySettings((next) => {
      setSettings(next);
      if (next.appName) {
        document.title = next.appName;
      }
    });
    return unsub;
  }, [profile?.uid, profile?.active, profileSynced]);

  async function retryProfileSync() {
    if (!auth.currentUser) return;
    setAuthError('');
    await syncUserProfile(auth.currentUser);
  }

  async function signInWithEmail(email: string, password: string) {
    setAuthError('');
    const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
    await syncUserProfile(cred.user);
  }

  async function registerWithEmail(
    email: string,
    password: string,
    displayName: string,
    username: string,
  ) {
    setAuthError('');
    const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
    if (displayName.trim()) {
      await updateProfile(cred.user, { displayName: displayName.trim() });
    }
    try {
      await sendEmailVerification(cred.user);
    } catch {
      // Verification email send handled gracefully
    }
    if (!cred.user.emailVerified) {
      setNeedsVerification(true);
    } else {
      await syncUserProfile(cred.user);
    }
    void username;
  }

  async function signInWithGoogle() {
    setAuthError('');
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const cred = await signInWithPopup(auth, provider);
    await syncUserProfile(cred.user);
  }

  async function signInWithGoogleRedirect() {
    setAuthError('');
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    await signInWithRedirect(auth, provider);
  }

  async function resendVerificationEmail() {
    if (auth.currentUser) {
      await sendEmailVerification(auth.currentUser);
    }
  }

  async function refreshVerificationStatus() {
    if (auth.currentUser) {
      await auth.currentUser.reload();
      await syncUserProfile(auth.currentUser);
    }
  }

  async function logout() {
    const uid = auth.currentUser?.uid;
    await signOut(auth);
    clearCachedProfile(uid);
    setProfile(null);
    setNeedsVerification(false);
    setIsDeactivated(false);
    setAuthError('');
  }

  const effectivePermissions = resolveEffectivePermissions(profile);

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        profile,
        effectivePermissions,
        settings,
        profileSynced,
        authReady,
        needsVerification,
        isDeactivated,
        authError,
        clearAuthError: () => setAuthError(''),
        retryProfileSync,
        signInWithEmail,
        registerWithEmail,
        signInWithGoogle,
        signInWithGoogleRedirect,
        resendVerificationEmail,
        refreshVerificationStatus,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
