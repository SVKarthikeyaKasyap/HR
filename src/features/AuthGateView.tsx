import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Building2,
  KeyRound,
  Laptop,
  Lock,
  LogIn,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch, generateDeviceKeyPair, setActiveDeviceCredentialId } from '../lib/api.ts';
import { ORGANIZATION_TIMEZONES } from '../lib/timezones.ts';

export function SignInView() {
  const { loginWithGoogle, loading, authError } = useAuth();
  const [orgCode, setOrgCode] = useState('');

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-slate-50 dark:bg-[#090D16] text-slate-900 dark:text-slate-100">
      <div className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] p-8 space-y-6">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-blue-600 flex items-center justify-center text-white font-display font-bold text-lg">
            A
          </div>
          <div>
            <h1 className="font-display font-semibold text-xl tracking-tight">AegisHR</h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              AI HR Operations & Zero-Trust Security Platform
            </p>
          </div>
        </div>

        <div className="space-y-1.5">
          <h2 className="font-display font-semibold text-lg">
            Log in to an existing organization or create a new one
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Every sign-in verifies your Google identity, requires your 6-digit authenticator code,
            and checks your organization&apos;s trusted WiFi/network rules.
          </p>
        </div>

        {authError && (
          <div className="p-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-sm text-red-700 dark:text-red-300">
            {authError}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Option 1: Log in to existing organization */}
          <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 flex flex-col justify-between space-y-4">
            <div className="space-y-3">
              <div className="flex items-center gap-2 font-display font-semibold text-sm">
                <LogIn className="w-4 h-4 text-blue-500" />
                <span>Log in to Existing Organization</span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Sign in with your Google account to access an organization you belong to.
              </p>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Organization Code (Optional)
                </label>
                <input
                  type="text"
                  placeholder="e.g. ORG-AEGIS-01"
                  value={orgCode}
                  onChange={(e) => setOrgCode(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xs uppercase"
                />
              </div>
            </div>
            <button
              type="button"
              onClick={() => loginWithGoogle('login', orgCode)}
              disabled={loading}
              className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-medium text-sm transition-colors flex items-center justify-center gap-2"
            >
              <Lock className="w-4 h-4" />
              <span>{loading ? 'Verifying...' : 'Sign in to Existing Org'}</span>
            </button>
          </div>

          {/* Option 2: Create new organization */}
          <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 flex flex-col justify-between space-y-4">
            <div className="space-y-3">
              <div className="flex items-center gap-2 font-display font-semibold text-sm">
                <Building2 className="w-4 h-4 text-emerald-500" />
                <span>Create a New Organization</span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Provision a new isolated company workspace as Super Administrator, set its timezone,
                and register its primary trusted network.
              </p>
            </div>
            <button
              type="button"
              onClick={() => loginWithGoogle('create')}
              disabled={loading}
              className="w-full py-2.5 px-4 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 font-medium text-sm transition-colors flex items-center justify-center gap-2"
            >
              <Plus className="w-4 h-4 text-emerald-500" />
              <span>{loading ? 'Verifying...' : 'Create New Organization'}</span>
            </button>
          </div>
        </div>

        <div className="pt-4 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
          <span>PostgreSQL · pgvector · Gemini RAG</span>
          <span>Per-Session TOTP MFA Enforced</span>
        </div>
      </div>
    </div>
  );
}

export function MfaGateView() {
  const { session, refreshSession, logout, networkSwitchLockReason } = useAuth();
  const isEnrolled = Boolean(session?.mfa.enrolled);

  const [mode, setMode] = useState<'totp' | 'recovery'>('totp');
  const [code, setCode] = useState('');
  const [recoveryInput, setRecoveryInput] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [manualSecret, setManualSecret] = useState<string | null>(null);
  const [generatedCodes, setGeneratedCodes] = useState<string[] | null>(null);
  const [enrolling, setEnrolling] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enrollStartedRef = useRef(false);

  const startEnrollment = useCallback(async () => {
    setEnrolling(true);
    setError(null);
    try {
      const res = await apiFetch<{ qrDataUrl: string; manualSecret: string }>('/api/auth/mfa/enroll', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setQrDataUrl(res.qrDataUrl);
      setManualSecret(res.manualSecret);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start MFA enrollment.');
    } finally {
      setEnrolling(false);
    }
  }, []);

  useEffect(() => {
    if (!isEnrolled && !qrDataUrl && !generatedCodes && !enrollStartedRef.current) {
      enrollStartedRef.current = true;
      void startEnrollment();
    }
  }, [isEnrolled, qrDataUrl, generatedCodes, startEnrollment]);

  const handleVerifyTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiFetch<{ verified: boolean; recoveryCodes: string[] | null }>(
        '/api/auth/mfa/verify',
        {
          method: 'POST',
          body: JSON.stringify({
            code: code.trim(),
            purpose: !session?.activeOrganization ? 'create_organization' : 'workspace_auth',
          }),
        },
      );
      setCode('');
      if (res.recoveryCodes && res.recoveryCodes.length > 0) {
        setGeneratedCodes(res.recoveryCodes);
      } else {
        await refreshSession();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid 6-digit authentication code.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyRecovery = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await apiFetch('/api/auth/mfa/recovery', {
        method: 'POST',
        body: JSON.stringify({ recoveryCode: recoveryInput.trim() }),
      });
      setRecoveryInput('');
      await refreshSession();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid or already used recovery code.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-slate-50 dark:bg-[#090D16] text-slate-900 dark:text-slate-100">
      <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] p-8 space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-blue-600/15 text-blue-500 flex items-center justify-center">
              <KeyRound className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-display font-semibold text-lg">
                {generatedCodes
                  ? 'Save Emergency Recovery Codes'
                  : isEnrolled
                    ? 'Two-Factor Authentication Required'
                    : 'Mandatory Authenticator Setup'}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {session?.user.email} · {session?.network.matchedName || session?.network.detectedNetworkName || 'Verified WiFi'} ·{' '}
                <span className="font-mono tabular-nums">{session?.network.sourceIp}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => logout()}
            className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-200"
          >
            Sign out
          </button>
        </div>

        {networkSwitchLockReason && (
          <div className="p-3.5 rounded-lg border border-amber-300 dark:border-amber-800/80 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-200 leading-relaxed flex items-start gap-2.5">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <div>
              <div className="font-semibold mb-0.5">Session Locked After Network Switch</div>
              <div>{networkSwitchLockReason}</div>
            </div>
          </div>
        )}

        {error && (
          <div className="p-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-sm text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        {generatedCodes ? (
          <div className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              MFA is now enrolled on your account. Store these single-use recovery codes in a safe
              place in case you lose access to your authenticator app.
            </p>
            <div className="grid grid-cols-2 gap-2 p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 font-mono text-xs">
              {generatedCodes.map((c) => (
                <div key={c} className="py-1">
                  {c}
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() => refreshSession()}
              className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium"
            >
              Continue
            </button>
          </div>
        ) : !isEnrolled ? (
          <form onSubmit={handleVerifyTotp} className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Scan this QR code in Google Authenticator, Authy, or 1Password, then enter the
              6-digit verification code to unlock your session.
            </p>
            {enrolling ? (
              <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-xs text-slate-500 dark:text-slate-400">
                Generating authenticator QR code and manual setup key...
              </div>
            ) : qrDataUrl ? (
              <div className="flex flex-col sm:flex-row items-center gap-5 p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60">
                <img
                  src={qrDataUrl}
                  alt="TOTP MFA QR Code"
                  className="w-36 h-36 rounded bg-white p-1.5"
                />
                <div className="space-y-2 text-xs">
                  <div className="font-medium text-slate-700 dark:text-slate-200">
                    Manual Setup Key
                  </div>
                  <div className="font-mono break-all p-2 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                    {manualSecret}
                  </div>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void startEnrollment()}
                className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Generate Authenticator QR Code
              </button>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                6-Digit Authenticator Code
              </label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                required
                autoFocus
                placeholder="000000"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                className="w-full px-3 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-base tracking-[0.35em] text-center"
              />
            </div>
            <button
              type="submit"
              disabled={submitting || code.length < 6}
              className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium transition-colors"
            >
              {submitting ? 'Verifying Code...' : 'Verify & Generate Recovery Codes'}
            </button>
          </form>
        ) : mode === 'totp' ? (
          <form onSubmit={handleVerifyTotp} className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Enter the current 6-digit code from your authenticator app to verify this login
              session.
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                6-Digit Authenticator Code
              </label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                required
                autoFocus
                placeholder="000000"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                className="w-full px-3 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-base tracking-[0.35em] text-center"
              />
            </div>
            <button
              type="submit"
              disabled={submitting || code.length < 6}
              className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium transition-colors"
            >
              {submitting ? 'Verifying...' : 'Verify & Continue'}
            </button>
            <div className="text-center">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setMode('recovery');
                }}
                className="text-xs text-blue-500 hover:underline"
              >
                Use a single-use recovery code instead
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleVerifyRecovery} className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Enter one of your saved single-use emergency recovery codes to verify this login
              session.
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                Recovery Code
              </label>
              <input
                type="text"
                required
                autoFocus
                placeholder="XXXX-XXXX"
                value={recoveryInput}
                onChange={(e) => setRecoveryInput(e.target.value)}
                className="w-full px-3 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-sm uppercase tracking-widest text-center"
              />
            </div>
            <button
              type="submit"
              disabled={submitting || recoveryInput.trim().length < 6}
              className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium transition-colors"
            >
              {submitting ? 'Verifying...' : 'Verify Recovery Code'}
            </button>
            <div className="text-center">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setMode('totp');
                }}
                className="text-xs text-blue-500 hover:underline"
              >
                Back to 6-digit authenticator code
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

export function OrganizationPortalView() {
  const {
    session,
    pendingAuthIntent,
    pendingOrgCode,
    switchingOrg,
    setSwitchingOrg,
    setPendingAuthIntent,
    refreshSession,
    logout,
  } = useAuth();

  const hasOrgs = (session?.organizations.length || 0) > 0;
  const [tab, setTab] = useState<'login' | 'create'>(
    pendingAuthIntent === 'create' || !hasOrgs ? 'create' : 'login',
  );

  const [codeInput, setCodeInput] = useState(pendingOrgCode || '');
  const [organizationName, setOrganizationName] = useState('');
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [createTotpCode, setCreateTotpCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const detectedName =
    session?.network.detectedNetworkName || `Office WiFi (${session?.network.sourceIp || '...'})`;
  const requiresInlineMfaForCreate = Boolean(
    session?.mfa.enrolled && !session?.mfa.sessionVerified,
  );

  useEffect(() => {
    if (pendingAuthIntent === 'create') {
      setTab('create');
    } else if (pendingAuthIntent === 'login' && hasOrgs) {
      setTab('login');
    }
  }, [pendingAuthIntent, hasOrgs]);

  const handleSelectOrg = async (params: { organizationId?: number; code?: string }) => {
    setSubmitting(true);
    setError(null);
    try {
      await apiFetch('/api/organizations/select', {
        method: 'POST',
        body: JSON.stringify(params),
      });
      setPendingAuthIntent(null);
      setSwitchingOrg(false);
      await refreshSession();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to log into organization.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      if (requiresInlineMfaForCreate) {
        await apiFetch('/api/auth/mfa/verify', {
          method: 'POST',
          body: JSON.stringify({
            code: createTotpCode.trim(),
            purpose: 'create_organization',
          }),
        });
      }
      await apiFetch('/api/organizations/create', {
        method: 'POST',
        body: JSON.stringify({
          organizationName,
          timezone,
        }),
      });
      setCreateTotpCode('');
      setPendingAuthIntent(null);
      setSwitchingOrg(false);
      await refreshSession();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create organization.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-slate-50 dark:bg-[#090D16] text-slate-900 dark:text-slate-100">
      <div className="w-full max-w-2xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] p-8 space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-blue-600/15 text-blue-500 flex items-center justify-center">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-display font-semibold text-xl">Organization Workspace Portal</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {session?.user.email} · {detectedName} ·{' '}
                <span className="font-mono tabular-nums">{session?.network.sourceIp}</span>
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {switchingOrg && session?.activeOrganization && (
              <button
                type="button"
                onClick={() => setSwitchingOrg(false)}
                className="text-xs text-blue-500 hover:underline flex items-center gap-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => logout()}
              className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-200"
            >
              Sign out
            </button>
          </div>
        </div>

        {/* Mode Switcher */}
        <div className="grid grid-cols-2 gap-2 p-1 rounded-lg bg-slate-100 dark:bg-slate-900">
          <button
            type="button"
            onClick={() => {
              setError(null);
              setTab('login');
            }}
            className={`py-2 px-3 rounded-md text-xs font-medium transition-colors flex items-center justify-center gap-2 ${
              tab === 'login'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <LogIn className="w-3.5 h-3.5" />
            <span>Log in to Existing Organization</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setTab('create');
            }}
            className={`py-2 px-3 rounded-md text-xs font-medium transition-colors flex items-center justify-center gap-2 ${
              tab === 'create'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create New Organization</span>
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-sm text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        {tab === 'login' ? (
          <div className="space-y-5">
            {hasOrgs ? (
              <div className="space-y-2.5">
                <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Your Organizations (WiFi Approval Checked First)
                </div>
                <div className="space-y-2">
                  {session?.organizations.map((org) => (
                    <div
                      key={org.id}
                      className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-1">
                        <div className="font-display font-semibold text-sm flex flex-wrap items-center gap-2">
                          <span>{org.name}</span>
                          <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                            · {org.code}
                          </span>
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                          {org.role} · {org.timezone}
                        </div>
                        <div
                          className={`text-xs font-medium ${
                            org.approvedOnCurrentWifi
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {org.approvedOnCurrentWifi
                            ? `Approved WiFi: ${org.matchedWifiName || 'Policy Verified'}`
                            : `Unapproved on current WiFi (${session.network.sourceIp})`}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleSelectOrg({ organizationId: org.id })}
                        className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium shrink-0"
                      >
                        {submitting ? 'Verifying WiFi...' : 'Log in to Organization'}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 text-xs text-slate-500 dark:text-slate-400">
                Your email ({session?.user.email}) is not a member of any organization yet. Switch to
                &ldquo;Create New Organization&rdquo; to set up your company workspace from scratch
                or enter an invited Organization Code below.
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (codeInput.trim()) {
                  handleSelectOrg({ code: codeInput.trim() });
                }
              }}
              className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2"
            >
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                Or Log in with Organization Code
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  required
                  placeholder="ORG-XXXXX-XXXX"
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value)}
                  className="flex-1 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-sm uppercase"
                />
                <button
                  type="submit"
                  disabled={submitting || codeInput.trim().length < 3}
                  className="px-4 py-2 rounded-lg bg-slate-900 dark:bg-blue-600 hover:opacity-90 disabled:opacity-50 text-white text-xs font-medium shrink-0"
                >
                  Connect
                </button>
              </div>
            </form>
          </div>
        ) : (
          <form onSubmit={handleCreateOrg} className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Create a new isolated organization from scratch. Your current connection is
              automatically detected and locked in as your primary Administrative Office WiFi with
              full control permissions.
            </p>

            {/* Auto-Detected Administrative WiFi Preview */}
            <div className="p-4 rounded-xl border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/50 dark:bg-emerald-950/20 space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                <Wifi className="w-4 h-4 shrink-0" />
                <span>Auto-Detected Administrative Office WiFi</span>
              </div>
              <div className="font-display font-semibold text-sm text-slate-900 dark:text-slate-100">
                {detectedName}
              </div>
              <div className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                Verified Gateway IP: {session?.network.sourceIp || '...'}
                {session?.network.detectedIsp ? ` · ISP: ${session.network.detectedIsp}` : ''}
                {session?.network.detectedLocation ? ` · ${session.network.detectedLocation}` : ''}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Saved automatically as Main Administration WiFi (browsers restrict hardware SSID
                names for privacy, so ISP network identity and verified public IP are recorded
                instead).
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                  Organization Name
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Acme India Operations"
                  value={organizationName}
                  onChange={(e) => setOrganizationName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                  Organization Timezone
                </label>
                <select
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm"
                >
                  {ORGANIZATION_TIMEZONES.map((tz) => (
                    <option key={tz.value} value={tz.value}>
                      {tz.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {requiresInlineMfaForCreate && (
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                  6-Digit Authenticator Code (Verify Identity to Create Organization)
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  placeholder="000000"
                  value={createTotpCode}
                  onChange={(e) =>
                    setCreateTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-sm tracking-[0.25em] text-center"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={
                submitting ||
                organizationName.trim().length < 2 ||
                (requiresInlineMfaForCreate && createTotpCode.length < 6)
              }
              className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium transition-colors"
            >
              {submitting
                ? 'Provisioning Organization & Locking Office WiFi...'
                : 'Create Organization & Save Current Office WiFi'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

export function UnapprovedNetworkBlockedGate({ reason }: { reason: string }) {
  const { session, refreshSession, logout, setSwitchingOrg } = useAuth();
  const [checking, setChecking] = useState(false);

  const handleRecheck = async () => {
    setChecking(true);
    try {
      await refreshSession();
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-slate-50 dark:bg-[#090D16] text-slate-900 dark:text-slate-100">
      <div className="w-full max-w-xl rounded-xl border border-red-300 dark:border-red-900/60 bg-white dark:bg-[#0D1320] p-8 space-y-5">
        <div className="flex items-center gap-3 text-red-600 dark:text-red-400">
          <ShieldAlert className="w-7 h-7 shrink-0" />
          <div>
            <h1 className="font-display font-semibold text-lg text-slate-900 dark:text-slate-100">
              Unapproved WiFi or Hotspot Blocked
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {session?.activeOrganization?.name} ·{' '}
              {session?.network.detectedNetworkName || 'Unregistered Network'} ·{' '}
              <span className="font-mono tabular-nums">{session?.network.sourceIp}</span>
            </p>
          </div>
        </div>

        <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">{reason}</p>

        <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 space-y-2 text-xs text-slate-600 dark:text-slate-300">
          <div className="font-semibold text-slate-900 dark:text-slate-100">
            6-Digit Authenticator &amp; Workspace Access Disabled on This Network
          </div>
          <p className="leading-relaxed">
            For zero-trust protection against stolen devices or unauthorized networks, 6-digit
            TOTP codes and recovery codes cannot be entered or verified from an unapproved WiFi or
            mobile hotspot. Reconnect to your approved Administrative Office WiFi, and approve new
            office/branch IPs only from inside that approved office session.
          </p>
          <div className="pt-1 font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
            Detected Connection: {session?.network.detectedNetworkName || 'Unknown'} ·{' '}
            {session?.network.sourceIp}
            {session?.network.detectedIsp ? ` · ${session.network.detectedIsp}` : ''}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <button
            type="button"
            disabled={checking}
            onClick={handleRecheck}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium flex items-center gap-2"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
            <span>{checking ? 'Checking WiFi...' : 'Re-check Approved WiFi'}</span>
          </button>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setSwitchingOrg(true)}
              className="text-xs text-blue-500 hover:underline"
            >
              Switch / Create Org
            </button>
            <button
              type="button"
              onClick={() => logout()}
              className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-200"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ProxyVerificationGate() {
  const { session, refreshSession, logout, setSwitchingOrg } = useAuth();
  const [checking, setChecking] = useState(false);

  const handleRecheck = async () => {
    setChecking(true);
    try {
      await refreshSession();
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-slate-50 dark:bg-[#090D16] text-slate-900 dark:text-slate-100">
      <div className="w-full max-w-xl rounded-xl border border-red-300 dark:border-red-900/60 bg-white dark:bg-[#0D1320] p-8 space-y-5">
        <div className="flex items-center gap-3 text-red-600 dark:text-red-400">
          <ShieldAlert className="w-7 h-7 shrink-0" />
          <div>
            <h1 className="font-display font-semibold text-lg text-slate-900 dark:text-slate-100">
              Proxy Client IP Verification Unavailable (Fail Closed)
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {session?.activeOrganization?.name} · Observed Socket:{' '}
              <span className="font-mono">{session?.network.sourceIp || 'UNVERIFIED'}</span>
            </p>
          </div>
        </div>

        <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
          Requests are arriving through a reverse proxy with forwarding headers while{' '}
          <span className="font-mono">TRUSTED_PROXY_CIDRS</span> is unset or does not match the
          proxy hop. Because all WiFi networks and hotspots appear as{' '}
          <span className="font-mono">{session?.network.sourceIp || '127.0.0.1'}</span> without
          verified proxy trust, workspace access fails closed so arbitrary WiFi connections cannot
          bypass your allowlist.
        </p>

        {session?.user.role === 'SUPER_ADMIN' && (
          <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-xs space-y-2 text-slate-600 dark:text-slate-300">
            <div className="font-semibold text-slate-800 dark:text-slate-200">
              Administrator Proxy Configuration Steps
            </div>
            <div>
              1. Verify the exact reverse-proxy socket hop in your deployment environment (observed
              peer socket:{' '}
              <span className="font-mono font-semibold">
                {session.network.observedSocketIp || session.network.sourceIp}
              </span>
              ).
            </div>
            <div>
              2. Set <span className="font-mono">TRUSTED_PROXY_CIDRS</span> in server environment
              variables / Secrets to your verified proxy CIDR ranges (never use{' '}
              <span className="font-mono">*</span> or <span className="font-mono">0.0.0.0/0</span>).
            </div>
            <div>
              3. Restart the server and re-check below to bind your real client WiFi public IP.
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <button
            type="button"
            disabled={checking}
            onClick={handleRecheck}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium flex items-center gap-2"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
            <span>{checking ? 'Checking...' : 'Re-check Network Verification'}</span>
          </button>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setSwitchingOrg(true)}
              className="text-xs text-blue-500 hover:underline"
            >
              Switch / Create Org
            </button>
            <button
              type="button"
              onClick={() => logout()}
              className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-200"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function DeviceBindingGate() {
  const { session, refreshSession, logout, setSwitchingOrg } = useAuth();
  const [deviceName, setDeviceName] = useState('Primary Corporate Browser');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const deviceStatus = session?.network.deviceStatus || 'missing';
  const isPending = deviceStatus === 'pending';

  const handleBindDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const { credentialId, publicKeySpki } = await generateDeviceKeyPair();
      await apiFetch('/api/devices/register', {
        method: 'POST',
        body: JSON.stringify({
          deviceName: deviceName.trim() || 'Authorized Browser',
          credentialId,
          publicKeySpki,
          transports: ['internal'],
        }),
      });
      setActiveDeviceCredentialId(credentialId);
      await refreshSession();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to register cryptographic device key.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-slate-50 dark:bg-[#090D16] text-slate-900 dark:text-slate-100">
      <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] p-8 space-y-5">
        <div className="flex items-center gap-3 text-blue-600 dark:text-blue-400">
          <Laptop className="w-7 h-7 shrink-0" />
          <div>
            <h1 className="font-display font-semibold text-lg text-slate-900 dark:text-slate-100">
              {isPending ? 'Device Pending Administrator Approval' : 'Cryptographic Device Key Required'}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {session?.activeOrganization?.name} · Network:{' '}
              {session?.network.matchedName || session?.network.sourceIp}
            </p>
          </div>
        </div>

        <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
          {isPending
            ? 'This browser has generated and bound a non-exportable ECDSA P-256 device key, and it is waiting for your organization Super Administrator to approve it in WiFi & Network Security.'
            : 'Access requires a hardware/browser-bound ECDSA P-256 cryptographic device key alongside your approved WiFi IP and 6-digit authenticator code.'}
        </p>

        {error && (
          <div className="p-3 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        {isPending ? (
          <button
            type="button"
            onClick={() => void refreshSession()}
            className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium flex items-center justify-center gap-2"
          >
            <RefreshCw className="w-4 h-4" />
            <span>Check Approval Status</span>
          </button>
        ) : (
          <form onSubmit={handleBindDevice} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5">
                Workstation / Browser Label
              </label>
              <input
                type="text"
                required
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="e.g. Office MacBook Chrome"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={submitting || deviceName.trim().length < 2}
              className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium"
            >
              {submitting ? 'Generating & Binding Key...' : 'Bind This Device Key & Verify'}
            </button>
          </form>
        )}

        <div className="flex items-center justify-between pt-2">
          <button
            type="button"
            onClick={() => setSwitchingOrg(true)}
            className="text-xs text-blue-500 hover:underline"
          >
            Switch / Create Organization
          </button>
          <button
            type="button"
            onClick={() => logout()}
            className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-200"
          >
            Sign out
          </button>
        </div>
      </div>
    </div>
  );
}
