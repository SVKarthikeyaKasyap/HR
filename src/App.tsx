import React, { useState } from 'react';
import { MutationCache, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { RefreshCw, WifiOff } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { LayoutShell, type NavSection } from './components/LayoutShell.tsx';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { AiAssistantView } from './features/AiAssistantView.tsx';
import { AnalyticsView } from './features/AnalyticsView.tsx';
import { AttendanceView } from './features/AttendanceView.tsx';
import {
  DeviceBindingGate,
  MfaGateView,
  OrganizationPortalView,
  ProxyVerificationGate,
  SignInView,
  UnapprovedNetworkBlockedGate,
} from './features/AuthGateView.tsx';
import { DashboardView } from './features/DashboardView.tsx';
import { EmployeesView } from './features/EmployeesView.tsx';
import { LeavesView } from './features/LeavesView.tsx';
import { NetworkSecurityView } from './features/NetworkSecurityView.tsx';
import {
  NotificationsView,
  ProfileSecurityView,
  SettingsView,
} from './features/NotificationsSettingsProfileView.tsx';
import { OnboardingView } from './features/OnboardingView.tsx';
import { ApiError, apiFetch } from './lib/api.ts';

const queryClient = new QueryClient({
  mutationCache: new MutationCache({
    onSuccess: () => {
      void queryClient.invalidateQueries();
    },
  }),
  defaultOptions: {
    queries: {
      retry: (failureCount, error) => {
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          return false;
        }
        return failureCount < 1;
      },
      staleTime: 0,
      refetchOnWindowFocus: true,
    },
  },
});

function WorkspaceRouter() {
  const { firebaseUser, session, loading, switchingOrg, browserNetwork, refreshSession, logout } =
    useAuth();
  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const [globalSearch, setGlobalSearch] = useState('');

  const allowedModules = session?.network.allowedModules || [];
  const notificationsAllowed =
    allowedModules.length === 0 || allowedModules.includes('notifications');

  const { data: notifData, error: notifError } = useQuery({
    queryKey: ['notifications', session?.activeOrganization?.id ?? null],
    enabled: Boolean(
      session?.activeOrganization &&
        !switchingOrg &&
        (!session.mfa.required || session.mfa.sessionVerified) &&
        !browserNetwork.reconnectingAfterSwitch &&
        browserNetwork.checkStatus === 'verified' &&
        !session.network.proxyVerificationBlocked &&
        session.network.accessAllowed !== false &&
        (!session.network.enforceNetworkPolicy || session.network.isApprovedWifi !== false) &&
        (!session.network.matchedName ||
          !session.network.deviceStatus ||
          session.network.deviceStatus === 'verified' ||
          session.network.deviceStatus === 'not_required') &&
        notificationsAllowed,
    ),
    queryFn: () =>
      apiFetch<{ notifications: Array<{ id: number; isRead: boolean }> }>('/api/notifications'),
  });

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#090D16] text-slate-500 text-sm">
        Verifying security context...
      </div>
    );
  }

  if (!firebaseUser || !session) {
    return <SignInView />;
  }

  if (browserNetwork.checkStatus === 'offline' || browserNetwork.reconnectingAfterSwitch) {
    const isOffline = !browserNetwork.isOnline || browserNetwork.checkStatus === 'offline';
    return (
      <div className="min-h-screen flex items-center justify-center p-6 bg-slate-50 dark:bg-[#090D16] text-slate-900 dark:text-slate-100">
        <div className="w-full max-w-md rounded-xl border border-blue-200 dark:border-blue-900/60 bg-white dark:bg-[#0D1320] p-8 space-y-5">
          <div className="flex items-center gap-3 text-blue-600 dark:text-blue-400">
            {isOffline ? (
              <WifiOff className="w-7 h-7 shrink-0 text-amber-500" />
            ) : (
              <RefreshCw className="w-7 h-7 shrink-0 animate-spin" />
            )}
            <div>
              <h1 className="font-display font-semibold text-lg text-slate-900 dark:text-slate-100">
                {isOffline ? 'Connection Lost — Workspace Paused' : 'Verifying Network & WiFi Access...'}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {session.activeOrganization
                  ? `${session.activeOrganization.name} (${session.activeOrganization.code})`
                  : session.user.email}
              </p>
            </div>
          </div>

          <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            {isOffline
              ? 'Your browser went offline (for example while switching WiFi or mobile hotspot). Workspace access stays paused until internet connectivity returns and the new network is verified.'
              : 'Connectivity restored. Actively checking with the server whether your current WiFi or hotspot gateway is approved before authentication...'}
          </p>

          <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-xs font-mono space-y-1 text-slate-600 dark:text-slate-300">
            <div>
              Browser Status: {browserNetwork.isOnline ? 'Online' : 'Offline'}
              {browserNetwork.effectiveType ? ` (${browserNetwork.effectiveType})` : ''}
            </div>
            <div>
              Detected Network: {session.network.matchedName || session.network.detectedNetworkName || 'Unregistered'} (
              {session.network.sourceIp})
            </div>
            {browserNetwork.lastVerifiedAt && (
              <div>
                Last Verified At: {new Date(browserNetwork.lastVerifiedAt).toLocaleTimeString()}
              </div>
            )}
          </div>

          <div className="flex items-center justify-between gap-3 pt-1">
            <button
              type="button"
              onClick={() => void refreshSession()}
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium flex items-center gap-2"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Re-check Network Now</span>
            </button>
            <button
              type="button"
              onClick={() => void logout()}
              className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-200"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (session.network.proxyVerificationBlocked) {
    return <ProxyVerificationGate />;
  }

  if (!session.activeOrganization || switchingOrg) {
    return <OrganizationPortalView />;
  }

  // 1. WiFi-First Gate: block unapproved WiFi/hotspots BEFORE showing 6-digit TOTP entry
  const isUnapprovedWifi =
    session.network.accessAllowed === false ||
    browserNetwork.checkStatus === 'denied' ||
    (session.network.enforceNetworkPolicy && session.network.isApprovedWifi === false);

  if (isUnapprovedWifi) {
    return (
      <UnapprovedNetworkBlockedGate
        reason={
          session.network.denialReason ||
          `Unapproved WiFi or hotspot detected (${session.network.sourceIp}). Connect to an approved office WiFi before entering your 6-digit code.`
        }
      />
    );
  }

  if (
    notifError instanceof ApiError &&
    (notifError.code === 'UNAPPROVED_NETWORK_BLOCKED' ||
      (notifError.code === 'NETWORK_ACCESS_DENIED' && session.network.isApprovedWifi === false))
  ) {
    return <UnapprovedNetworkBlockedGate reason={notifError.message} />;
  }

  // 2. MFA Verification Gate (only reachable from an approved WiFi)
  if (session.mfa.required && !session.mfa.sessionVerified) {
    return <MfaGateView />;
  }

  if (notifError instanceof ApiError && notifError.code === 'MFA_REQUIRED') {
    return <MfaGateView />;
  }

  if (notifError instanceof ApiError && notifError.code === 'ORGANIZATION_REQUIRED') {
    return <OrganizationPortalView />;
  }

  // 3. Cryptographic ECDSA P-256 Device Key Gate
  if (
    session.network.matchedName &&
    session.network.deviceStatus &&
    ['missing', 'pending', 'revoked', 'signature_invalid'].includes(session.network.deviceStatus)
  ) {
    return <DeviceBindingGate />;
  }

  const unreadCount = (notifData?.notifications || []).filter((n) => !n.isRead).length;

  const effectiveSection: NavSection =
    activeSection === 'profile' ||
    allowedModules.length === 0 ||
    allowedModules.includes(activeSection)
      ? activeSection
      : ((allowedModules.find((m) => m !== 'network_security' && m !== 'settings') ||
          'profile') as NavSection);

  const renderSection = () => {
    switch (effectiveSection) {
      case 'dashboard':
        return <DashboardView onNavigate={setActiveSection} />;
      case 'employees':
        return <EmployeesView initialSearch={globalSearch} />;
      case 'attendance':
        return <AttendanceView />;
      case 'leaves':
        return <LeavesView />;
      case 'onboarding':
        return <OnboardingView />;
      case 'ai_assistant':
        return <AiAssistantView />;
      case 'analytics':
        return <AnalyticsView />;
      case 'network_security':
        return session.user.role === 'SUPER_ADMIN' ? (
          <NetworkSecurityView />
        ) : (
          <DashboardView onNavigate={setActiveSection} />
        );
      case 'notifications':
        return <NotificationsView />;
      case 'settings':
        return <SettingsView />;
      case 'profile':
        return <ProfileSecurityView />;
      default:
        return <DashboardView onNavigate={setActiveSection} />;
    }
  };

  return (
    <LayoutShell
      activeSection={effectiveSection}
      onSelectSection={setActiveSection}
      globalSearch={globalSearch}
      onGlobalSearchChange={setGlobalSearch}
      unreadNotifications={unreadCount}
    >
      <AnimatePresence mode="wait">
        <motion.div
          key={effectiveSection}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
        >
          {renderSection()}
        </motion.div>
      </AnimatePresence>
    </LayoutShell>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <WorkspaceRouter />
      </AuthProvider>
    </QueryClientProvider>
  );
}
