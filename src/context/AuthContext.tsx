import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { ApiError, apiFetch, rotateSessionInstanceId, setActiveDeviceCredentialId } from '../lib/api.ts';
import { findLocallyBoundDeviceCredentialId } from '../lib/deviceKeyStore.ts';
import { auth, googleAuthProvider } from '../lib/firebase.ts';

export type AuthIntent = 'login' | 'create' | null;

export interface OrganizationSummary {
  id: number;
  code: string;
  name: string;
  timezone: string;
  role: 'SUPER_ADMIN' | 'HR_MANAGER' | 'EMPLOYEE';
  approvedOnCurrentWifi?: boolean;
  matchedWifiName?: string | null;
}

export type NetworkCheckStatus = 'verified' | 'checking' | 'offline' | 'denied';

export interface BrowserNetworkState {
  isOnline: boolean;
  connectionType: string;
  effectiveType: string;
  downlinkMbps: number | null;
  rttMs: number | null;
  lastChangedAt: string | null;
  lastVerifiedAt: string | null;
  checkStatus: NetworkCheckStatus;
  reconnectingAfterSwitch: boolean;
}

export interface SessionInfo {
  user: {
    id: number;
    uid: string;
    email: string;
    displayName: string;
    role: 'SUPER_ADMIN' | 'HR_MANAGER' | 'EMPLOYEE';
    isActive: boolean;
    mfaEnabled: boolean;
  };
  employeeId: number | null;
  requiresOrganization: boolean;
  activeOrganization: OrganizationSummary | null;
  organizations: OrganizationSummary[];
  mfa: {
    enabled: boolean;
    enrolled: boolean;
    required: boolean;
    sessionVerified: boolean;
    reauthenticatedAt: string | null;
  };
  network: {
    sourceIp: string;
    proxyMode?: 'unset' | 'configured' | 'invalid';
    proxyVerified?: boolean;
    proxyVerificationBlocked?: boolean;
    observedSocketIp?: string;
    hasForwardingHeaders?: boolean;
    spoofAttemptDetected: boolean;
    networkSwitchDetected?: boolean;
    accessAllowed?: boolean;
    isApprovedWifi?: boolean;
    denialReason?: string | null;
    matchedName: string | null;
    matchedIdentifier: string | null;
    profileCode: string | null;
    isReadOnly?: boolean;
    allowedModules?: string[];
    detectedNetworkName?: string;
    detectedIsp?: string | null;
    detectedOrg?: string | null;
    detectedLocation?: string | null;
    deviceStatus?: 'verified' | 'not_required' | 'missing' | 'pending' | 'revoked' | 'signature_invalid';
    deviceRequired?: boolean;
    enforceNetworkPolicy: boolean;
    unregisteredNetworkMode?: 'block' | 'viewing_only';
  };
  networkTemplates?: Array<{
    id: number;
    name: string;
    identifier: string;
  }>;
  devices: Array<{
    id: number;
    deviceName: string;
    credentialId: string;
    status: string;
    lastActiveAt: string | null;
    createdAt: string;
  }>;
  organization: {
    id: number;
    code: string;
    organizationName: string;
    timezone: string;
  } | null;
}

interface NetworkInformationLike extends EventTarget {
  type?: string;
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
}

function readBrowserNetworkFields() {
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { connection?: NetworkInformationLike })
      : undefined;
  const conn = nav?.connection;
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
  return {
    isOnline,
    connectionType: conn?.type || '',
    effectiveType: conn?.effectiveType || '',
    downlinkMbps: typeof conn?.downlink === 'number' ? conn.downlink : null,
    rttMs: typeof conn?.rtt === 'number' ? conn.rtt : null,
  };
}

interface AuthContextValue {
  firebaseUser: User | null;
  session: SessionInfo | null;
  loading: boolean;
  authError: string | null;
  theme: 'dark' | 'light';
  pendingAuthIntent: AuthIntent;
  pendingOrgCode: string;
  switchingOrg: boolean;
  browserNetwork: BrowserNetworkState;
  networkSwitchLockReason: string | null;
  clearNetworkSwitchLockReason: () => void;
  setSwitchingOrg: (val: boolean) => void;
  setPendingAuthIntent: (intent: AuthIntent) => void;
  setPendingOrgCode: (code: string) => void;
  toggleTheme: () => void;
  loginWithGoogle: (intent?: 'login' | 'create', orgCode?: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [pendingAuthIntent, setPendingAuthIntent] = useState<AuthIntent>(null);
  const [pendingOrgCode, setPendingOrgCode] = useState<string>('');
  const [switchingOrg, setSwitchingOrg] = useState(false);
  const [networkSwitchLockReason, setNetworkSwitchLockReason] = useState<string | null>(null);
  const [browserNetwork, setBrowserNetwork] = useState<BrowserNetworkState>(() => {
    const snap = readBrowserNetworkFields();
    return {
      ...snap,
      lastChangedAt: null,
      lastVerifiedAt: null,
      checkStatus: snap.isOnline ? 'checking' : 'offline',
      reconnectingAfterSwitch: false,
    };
  });

  const sessionRef = React.useRef<SessionInfo | null>(null);
  const inFlightCheckRef = React.useRef<Promise<void> | null>(null);
  const retryTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSwitchLockRef = React.useRef<boolean>(false);
  const wasOfflineRef = React.useRef<boolean>(!readBrowserNetworkFields().isOnline);
  const lastConnTypeRef = React.useRef<string>(readBrowserNetworkFields().connectionType);

  const clearNetworkSwitchLockReason = useCallback(() => {
    setNetworkSwitchLockReason(null);
  }, []);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const runSessionCheck = useCallback(
    async (opts: { forceInvalidate?: boolean; retryOnNetworkError?: boolean } = {}) => {
      if (!auth.currentUser) {
        setSession(null);
        queryClient.clear();
        return;
      }
      if (inFlightCheckRef.current) {
        return inFlightCheckRef.current;
      }

      const task = (async () => {
        const snap = readBrowserNetworkFields();
        if (!snap.isOnline) {
          setBrowserNetwork((prev) => ({
            ...prev,
            ...snap,
            checkStatus: 'offline',
            reconnectingAfterSwitch: true,
          }));
          return;
        }

        try {
          setAuthError(null);

          if (pendingSwitchLockRef.current) {
            await apiFetch('/api/auth/session/lock-on-switch', {
              method: 'POST',
              timeoutMs: 5000,
              body: JSON.stringify({ trigger: 'wifi_or_hotspot_switch' }),
            });
            pendingSwitchLockRef.current = false;
          }

          let info = await apiFetch<SessionInfo>('/api/auth/me', { timeoutMs: 6000 });
          const localCredentialId = await findLocallyBoundDeviceCredentialId(info.devices);
          if (localCredentialId) {
            setActiveDeviceCredentialId(localCredentialId);
            // Re-fetch /api/auth/me with freshly attached ECDSA P-256 signature if device header wasn't loaded yet
            if (info.network.deviceStatus !== 'verified') {
              info = await apiFetch<SessionInfo>('/api/auth/me', { timeoutMs: 6000 });
            }
          } else {
            setActiveDeviceCredentialId(null);
          }

          const prev = sessionRef.current;
          const postureChanged =
            !prev ||
            prev.network.sourceIp !== info.network.sourceIp ||
            prev.network.accessAllowed !== info.network.accessAllowed ||
            prev.network.isApprovedWifi !== info.network.isApprovedWifi ||
            prev.network.proxyVerificationBlocked !== info.network.proxyVerificationBlocked ||
            prev.network.deviceStatus !== info.network.deviceStatus ||
            prev.network.matchedIdentifier !== info.network.matchedIdentifier ||
            prev.network.isReadOnly !== info.network.isReadOnly ||
            prev.activeOrganization?.id !== info.activeOrganization?.id ||
            prev.mfa.sessionVerified !== info.mfa.sessionVerified;

          if (info.network.networkSwitchDetected) {
            setNetworkSwitchLockReason(
              'Network IP change detected. Verify you are on an approved office WiFi before entering your 6-digit authenticator code.',
            );
          } else if (info.mfa.sessionVerified) {
            setNetworkSwitchLockReason(null);
          }

          const wifiDenied =
            Boolean(info.network.proxyVerificationBlocked) ||
            info.network.accessAllowed === false ||
            Boolean(
              info.activeOrganization &&
                info.network.enforceNetworkPolicy &&
                info.network.isApprovedWifi === false,
            );

          setSession(info);
          setBrowserNetwork((curr) => ({
            ...curr,
            ...readBrowserNetworkFields(),
            lastVerifiedAt: new Date().toISOString(),
            checkStatus: wifiDenied ? 'denied' : 'verified',
            reconnectingAfterSwitch: false,
          }));

          if (opts.forceInvalidate || postureChanged) {
            await queryClient.invalidateQueries();
          }
        } catch (err) {
          const isApiErr = err instanceof ApiError;
          if (isApiErr) {
            setAuthError(err.message);
            if (err.status === 401) {
              pendingSwitchLockRef.current = false;
              setSession(null);
            }
          } else {
            // Transient network error while switching WiFi/hotspot — pause/verify and auto-retry
            setBrowserNetwork((curr) => ({
              ...curr,
              ...readBrowserNetworkFields(),
              checkStatus: navigator.onLine ? 'checking' : 'offline',
              reconnectingAfterSwitch: true,
            }));
            if (opts.retryOnNetworkError !== false && navigator.onLine) {
              if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
              retryTimerRef.current = setTimeout(() => {
                void runSessionCheck({ forceInvalidate: true, retryOnNetworkError: true });
              }, 1500);
            }
          }
        } finally {
          inFlightCheckRef.current = null;
        }
      })();

      inFlightCheckRef.current = task;
      return task;
    },
    [queryClient],
  );

  const refreshSession = useCallback(async () => {
    const snap = readBrowserNetworkFields();
    setBrowserNetwork((curr) => ({
      ...curr,
      ...snap,
      checkStatus: snap.isOnline ? 'checking' : 'offline',
    }));
    await runSessionCheck({ forceInvalidate: true, retryOnNetworkError: true });
  }, [runSessionCheck]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      if (user) {
        await runSessionCheck({ forceInvalidate: true });
      } else {
        setSession(null);
        setSwitchingOrg(false);
      }
      setLoading(false);
    });
    return () => unsub();
  }, [runSessionCheck]);

  // Continuous live checking: offline/online, connection change, focus, visibility, and 5s heartbeat
  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const handleOffline = () => {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (debounceTimer) clearTimeout(debounceTimer);
      wasOfflineRef.current = true;
      if (auth.currentUser) {
        pendingSwitchLockRef.current = true;
        setNetworkSwitchLockReason(
          'WiFi or mobile network disconnected. Once reconnected to an approved office WiFi, re-verify your 6-digit authenticator code.',
        );
        queryClient.clear();
      }
      setBrowserNetwork((prev) => ({
        ...prev,
        ...readBrowserNetworkFields(),
        isOnline: false,
        lastChangedAt: new Date().toISOString(),
        checkStatus: 'offline',
        reconnectingAfterSwitch: true,
      }));
    };

    const handleNetworkRecoverOrChange = (source: 'online' | 'connection_change') => {
      const snap = readBrowserNetworkFields();
      const nowIso = new Date().toISOString();
      const typeChanged =
        Boolean(snap.connectionType && lastConnTypeRef.current) &&
        snap.connectionType !== lastConnTypeRef.current;
      if (snap.connectionType) {
        lastConnTypeRef.current = snap.connectionType;
      }

      const isConfirmedSwitch =
        source === 'online' || wasOfflineRef.current || !snap.isOnline || typeChanged;
      if (snap.isOnline) {
        wasOfflineRef.current = false;
      }

      if (auth.currentUser && isConfirmedSwitch) {
        pendingSwitchLockRef.current = true;
        setNetworkSwitchLockReason(
          'WiFi or mobile network change detected. Verify you are on an approved office WiFi before re-entering your 6-digit authenticator code.',
        );
        queryClient.clear();
      }

      setBrowserNetwork((prev) => ({
        ...prev,
        ...snap,
        lastChangedAt: isConfirmedSwitch ? nowIso : prev.lastChangedAt,
        checkStatus: !snap.isOnline
          ? 'offline'
          : isConfirmedSwitch
            ? 'checking'
            : prev.checkStatus,
        reconnectingAfterSwitch: Boolean(auth.currentUser) && isConfirmedSwitch,
      }));

      if (snap.isOnline && auth.currentUser) {
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          void runSessionCheck({ forceInvalidate: true, retryOnNetworkError: true });
        }, isConfirmedSwitch ? 450 : 150);
      }
    };

    const onOnlineEvent = () => handleNetworkRecoverOrChange('online');
    const onConnectionChangeEvent = () => handleNetworkRecoverOrChange('connection_change');

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible' && navigator.onLine && auth.currentUser) {
        void runSessionCheck({ forceInvalidate: false, retryOnNetworkError: true });
      }
    };

    const heartbeat = setInterval(() => {
      if (document.visibilityState === 'visible' && auth.currentUser) {
        if (navigator.onLine) {
          void runSessionCheck({ forceInvalidate: false, retryOnNetworkError: true });
        } else {
          wasOfflineRef.current = true;
          setBrowserNetwork((prev) => ({
            ...prev,
            isOnline: false,
            checkStatus: 'offline',
            reconnectingAfterSwitch: true,
          }));
        }
      }
    }, 5000);

    window.addEventListener('online', onOnlineEvent);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    const nav = navigator as Navigator & { connection?: NetworkInformationLike };
    nav.connection?.addEventListener?.('change', onConnectionChangeEvent);

    return () => {
      clearInterval(heartbeat);
      if (debounceTimer) clearTimeout(debounceTimer);
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      window.removeEventListener('online', onOnlineEvent);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      nav.connection?.removeEventListener?.('change', onConnectionChangeEvent);
    };
  }, [runSessionCheck, queryClient]);

  const loginWithGoogle = useCallback(
    async (intent: 'login' | 'create' = 'login', orgCode = '') => {
      setAuthError(null);
      setPendingAuthIntent(intent);
      setPendingOrgCode(orgCode.trim().toUpperCase());
      setLoading(true);
      try {
        if (!auth.currentUser) {
          rotateSessionInstanceId();
        }
        await signInWithPopup(auth, googleAuthProvider);
        await refreshSession();
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Google Sign-In failed.');
      } finally {
        setLoading(false);
      }
    },
    [refreshSession],
  );

  const logout = useCallback(async () => {
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    pendingSwitchLockRef.current = false;
    try {
      if (auth.currentUser) {
        await apiFetch('/api/auth/logout', { method: 'POST', body: JSON.stringify({}) });
      }
    } catch {
      // Proceed with local sign-out even if session already expired
    }
    rotateSessionInstanceId();
    await signOut(auth);
    setSession(null);
    setPendingAuthIntent(null);
    setPendingOrgCode('');
    setSwitchingOrg(false);
    setNetworkSwitchLockReason(null);
    setBrowserNetwork((prev) => ({
      ...prev,
      reconnectingAfterSwitch: false,
      checkStatus: navigator.onLine ? 'verified' : 'offline',
    }));
    queryClient.clear();
  }, [queryClient]);

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        session,
        loading,
        authError,
        theme,
        pendingAuthIntent,
        pendingOrgCode,
        switchingOrg,
        browserNetwork,
        networkSwitchLockReason,
        clearNetworkSwitchLockReason,
        setSwitchingOrg,
        setPendingAuthIntent,
        setPendingOrgCode,
        toggleTheme,
        loginWithGoogle,
        logout,
        refreshSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
