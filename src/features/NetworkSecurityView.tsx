import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Eye, KeyRound, Laptop, Plus, RefreshCw, Shield, Sliders, Wifi } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch } from '../lib/api.ts';

interface NetworkProfile {
  id: number;
  code: string;
  name: string;
  description: string;
  allowedModules: string[];
  allowedRoles: string[];
  requiredMfaLevel: string;
  requireRegisteredDevice: boolean;
  isReadOnly: boolean;
}

interface TrustedNetwork {
  id: number;
  name: string;
  identifier: string;
  ssidLabel: string | null;
  publicIp: string;
  cidrRanges: string[];
  vpnGatewayId: string | null;
  description: string;
  category: string;
  status: string;
  allowedModules: string[];
  allowedRoles: string[];
  requiredMfaLevel: string;
  requireRegisteredDevice: boolean;
  isReadOnly?: boolean;
  lastVerifiedAt: string | null;
  createdAt: string;
  profile: NetworkProfile;
}

const ALL_MODULES: Array<{ id: string; label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'employees', label: 'Employees' },
  { id: 'attendance', label: 'Attendance' },
  { id: 'leaves', label: 'Leaves' },
  { id: 'onboarding', label: 'Onboarding' },
  { id: 'ai_assistant', label: 'AI Assistant' },
  { id: 'analytics', label: 'Analytics' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'network_security', label: 'WiFi & Network Security' },
  { id: 'settings', label: 'Settings' },
];

const VIEW_ONLY_DEFAULT_MODULES = ['dashboard', 'employees', 'attendance', 'leaves', 'analytics', 'notifications'];
const HR_OPS_MODULES = ['dashboard', 'employees', 'attendance', 'leaves', 'onboarding', 'ai_assistant', 'analytics', 'notifications'];
const ALL_ROLES = ['SUPER_ADMIN', 'HR_MANAGER', 'EMPLOYEE'] as const;

export function NetworkSecurityView() {
  const { session, refreshSession, browserNetwork } = useAuth();
  const orgId = session?.activeOrganization?.id ?? null;
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<'networks' | 'profiles' | 'devices' | 'sessions' | 'audit'>('networks');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [totpVerifyCode, setTotpVerifyCode] = useState('');
  const [detecting, setDetecting] = useState(false);

  const [showAddNetwork, setShowAddNetwork] = useState(false);
  const [cloneSourceId, setCloneSourceId] = useState<string>('');
  const [netName, setNetName] = useState('');
  const [netIdentifier, setNetIdentifier] = useState('');
  const [netSsid, setNetSsid] = useState('');
  const [netIp, setNetIp] = useState('');
  const [netCidrs, setNetCidrs] = useState('');
  const [netVpn, setNetVpn] = useState('');
  const [netDesc, setNetDesc] = useState('');
  const [netCategory, setNetCategory] = useState<'corporate_hq' | 'vpn_gateway' | 'branch_office' | 'monitoring_soc'>('branch_office');
  const [netProfileId, setNetProfileId] = useState<string>('');
  const [netViewOnly, setNetViewOnly] = useState(true);
  const [netModules, setNetModules] = useState<string[]>(VIEW_ONLY_DEFAULT_MODULES);
  const [netRoles, setNetRoles] = useState<Array<'SUPER_ADMIN' | 'HR_MANAGER' | 'EMPLOYEE'>>(['SUPER_ADMIN', 'HR_MANAGER', 'EMPLOYEE']);
  const [netMfaLevel, setNetMfaLevel] = useState<'none' | 'totp' | 'totp_reauth'>('none');
  const [netRequireDevice, setNetRequireDevice] = useState(true);

  // Inline edit controls for an existing network
  const [editingNetId, setEditingNetId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editSsid, setEditSsid] = useState('');
  const [editViewOnly, setEditViewOnly] = useState(false);
  const [editModules, setEditModules] = useState<string[]>([]);
  const [editRoles, setEditRoles] = useState<Array<'SUPER_ADMIN' | 'HR_MANAGER' | 'EMPLOYEE'>>([]);

  // Create custom profile form
  const [showCreateProfile, setShowCreateProfile] = useState(false);
  const [profCode, setProfCode] = useState('');
  const [profName, setProfName] = useState('');
  const [profDesc, setProfDesc] = useState('');
  const [profReadOnly, setProfReadOnly] = useState(true);
  const [profModules, setProfModules] = useState<string[]>(VIEW_ONLY_DEFAULT_MODULES);

  const [auditFilter, setAuditFilter] = useState('');

  const [lookingUpIp, setLookingUpIp] = useState(false);

  const { data: networksData } = useQuery({
    queryKey: ['networks', orgId],
    queryFn: () =>
      apiFetch<{
        currentVerifiedIp: string;
        currentNetworkIntel?: {
          ip: string;
          isp: string | null;
          org: string | null;
          city: string | null;
          country: string | null;
          detectedName: string;
        };
        observedSocketIp?: string;
        hasForwardingHeaders?: boolean;
        proxyMode?: 'unset' | 'configured' | 'invalid';
        enforceNetworkPolicy?: boolean;
        unregisteredNetworkMode?: 'block' | 'viewing_only';
        networks: TrustedNetwork[];
      }>('/api/networks'),
  });

  const { data: profilesData } = useQuery({
    queryKey: ['network-profiles', orgId],
    queryFn: () => apiFetch<{ profiles: NetworkProfile[] }>('/api/networks/profiles'),
  });

  const { data: devicesData } = useQuery({
    queryKey: ['devices', orgId],
    queryFn: () =>
      apiFetch<{
        devices: Array<{
          id: number;
          deviceName: string;
          credentialId: string;
          status: string;
          userEmail?: string;
          userDisplayName?: string;
          lastActiveAt: string | null;
          createdAt: string;
        }>;
      }>('/api/devices'),
  });

  const { data: sessionsData } = useQuery({
    queryKey: ['sessions', orgId],
    queryFn: () =>
      apiFetch<{
        sessions: Array<{
          id: number;
          userEmail: string;
          userRole: string;
          sourceIp: string;
          mfaVerified: boolean;
          revokedAt: string | null;
          createdAt: string;
        }>;
      }>('/api/sessions'),
  });

  const { data: auditData } = useQuery({
    queryKey: ['audit', orgId, auditFilter],
    queryFn: () =>
      apiFetch<{
        events: Array<{
          id: number;
          requestId: string;
          userEmail: string | null;
          action: string;
          resource: string;
          outcome: string;
          sourceIp: string;
          networkIdentifier: string | null;
          integrityHash: string;
          createdAt: string;
        }>;
      }>(`/api/audit${auditFilter ? `?outcome=${auditFilter}` : ''}`),
  });

  const syncAll = async () => {
    await queryClient.invalidateQueries({ queryKey: ['networks'] });
    await queryClient.invalidateQueries({ queryKey: ['network-profiles'] });
    await queryClient.invalidateQueries({ queryKey: ['devices'] });
    await queryClient.invalidateQueries({ queryKey: ['sessions'] });
    await queryClient.invalidateQueries({ queryKey: ['audit'] });
    await refreshSession();
  };

  const handleDetectNetworkNow = async () => {
    setDetecting(true);
    try {
      await syncAll();
      const linkSummary = [
        browserNetwork.isOnline ? 'Online' : 'Offline',
        browserNetwork.effectiveType ? browserNetwork.effectiveType.toUpperCase() : '',
      ]
        .filter(Boolean)
        .join(' · ');
      setFeedback({
        type: 'success',
        text: `Live check complete — Active Network: ${session?.network.matchedName || networksData?.currentNetworkIntel?.detectedName || 'Unregistered Network'} · Server-Verified IP: ${networksData?.currentVerifiedIp || session?.network.sourceIp} · Link: ${linkSummary}`,
      });
    } finally {
      setDetecting(false);
    }
  };

  const handleLookupTargetIp = async (ipOverride?: string) => {
    const targetIp = (ipOverride ?? netIp).trim();
    if (!targetIp) return;
    setLookingUpIp(true);
    try {
      const res = await apiFetch<{
        intel: {
          ip: string;
          isp: string | null;
          detectedName: string;
        };
      }>(`/api/networks/lookup?ip=${encodeURIComponent(targetIp)}`);
      if (res.intel) {
        if (!netName.trim()) {
          setNetName(res.intel.detectedName);
        } else {
          setNetName(res.intel.detectedName);
        }
        if (res.intel.isp) {
          setNetSsid(res.intel.isp);
        }
        if (!netIdentifier.trim()) {
          setNetIdentifier(`NET-WIFI-${Date.now().toString(36).toUpperCase().slice(-5)}`);
        }
        if (!netCidrs.trim()) {
          const suffix = targetIp.includes(':') ? '128' : '32';
          setNetCidrs(`${targetIp}/${suffix}`);
        }
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to detect network name for IP.',
      });
    } finally {
      setLookingUpIp(false);
    }
  };

  const updatePolicyModeMutation = useMutation({
    mutationFn: (payload: { enforceNetworkPolicy: boolean; unregisteredNetworkMode: 'block' | 'viewing_only' }) =>
      apiFetch('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    onSuccess: async () => {
      setFeedback({ type: 'success', text: 'Unregistered / Other WiFi policy updated.' });
      await syncAll();
    },
    onError: (err: Error) => {
      setFeedback({ type: 'error', text: err.message });
    },
  });

  const handleCloneSelectionChange = (networkIdStr: string) => {
    setCloneSourceId(networkIdStr);
    const src = networksData?.networks.find((n) => String(n.id) === networkIdStr);
    if (src) {
      setNetProfileId(String(src.profile.id));
      setNetViewOnly(Boolean(src.isReadOnly ?? src.profile.isReadOnly));
      setNetModules(src.allowedModules || VIEW_ONLY_DEFAULT_MODULES);
      setNetRoles(
        (src.allowedRoles || ['SUPER_ADMIN', 'HR_MANAGER', 'EMPLOYEE']) as Array<
          'SUPER_ADMIN' | 'HR_MANAGER' | 'EMPLOYEE'
        >,
      );
      setNetMfaLevel((src.requiredMfaLevel as 'none' | 'totp' | 'totp_reauth') || 'totp');
      setNetRequireDevice(Boolean(src.requireRegisteredDevice));
      setNetCategory(
        (src.category as 'corporate_hq' | 'vpn_gateway' | 'branch_office' | 'monitoring_soc') ||
          'branch_office',
      );
    }
  };

  const handleProfileSelectionChange = (profileIdStr: string) => {
    setNetProfileId(profileIdStr);
    const prof = profilesData?.profiles.find((p) => String(p.id) === profileIdStr);
    if (prof) {
      setNetViewOnly(prof.isReadOnly);
      if (prof.allowedModules.length > 0) {
        setNetModules(prof.allowedModules);
      }
      if (prof.allowedRoles.length > 0) {
        setNetRoles(prof.allowedRoles as Array<'SUPER_ADMIN' | 'HR_MANAGER' | 'EMPLOYEE'>);
      }
      setNetMfaLevel((prof.requiredMfaLevel as 'none' | 'totp' | 'totp_reauth') || 'totp');
    }
  };

  const registerNetMutation = useMutation({
    mutationFn: () => {
      const monitoringProf = profilesData?.profiles.find((p) => p.code === 'MONITORING');
      const hrOpsProf = profilesData?.profiles.find((p) => p.code === 'HR_OPERATIONS');
      const selectedProfile =
        profilesData?.profiles.find((p) => String(p.id) === netProfileId) ||
        (netViewOnly ? monitoringProf || hrOpsProf : hrOpsProf) ||
        profilesData?.profiles[0];
      const ipVal = netIp.trim() || networksData?.currentVerifiedIp || '';
      if (!ipVal) {
        throw new Error('Please enter the verified public IP address of the WiFi or network.');
      }
      const cidrSuffix = ipVal.includes(':') ? '128' : '32';
      return apiFetch('/api/networks', {
        method: 'POST',
        body: JSON.stringify({
          name: netName.trim(),
          identifier: netIdentifier.trim(),
          ssidLabel: netSsid.trim() || undefined,
          publicIp: ipVal,
          cidrRanges: (netCidrs.trim() || `${ipVal}/${cidrSuffix}`)
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          vpnGatewayId: netVpn.trim() || undefined,
          description: netDesc.trim() || (netViewOnly ? 'Viewing-only trusted WiFi network' : 'Registered trusted network'),
          category: netCategory,
          profileId: selectedProfile?.id || 1,
          allowedModules: netModules.length > 0 ? netModules : ['dashboard'],
          allowedRoles: netRoles.length > 0 ? netRoles : ['SUPER_ADMIN', 'HR_MANAGER'],
          requiredMfaLevel: netMfaLevel,
          requireRegisteredDevice: netRequireDevice,
          isReadOnly: netViewOnly,
        }),
      });
    },
    onSuccess: async () => {
      setShowAddNetwork(false);
      setNetName('');
      setNetIdentifier('');
      setNetSsid('');
      setNetDesc('');
      setFeedback({ type: 'success', text: 'WiFi / trusted network registered and policy rules applied.' });
      await syncAll();
    },
    onError: (err: Error) => {
      setFeedback({ type: 'error', text: err.message });
    },
  });

  const updateNetMutation = useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: Record<string, unknown> }) =>
      apiFetch(`/api/networks/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    onSuccess: async () => {
      setEditingNetId(null);
      setFeedback({ type: 'success', text: 'Network controls updated immediately.' });
      await syncAll();
    },
    onError: (err: Error) => {
      setFeedback({ type: 'error', text: err.message });
    },
  });

  const createProfileMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/networks/profiles', {
        method: 'POST',
        body: JSON.stringify({
          code: profCode.trim(),
          name: profName.trim(),
          description: profDesc.trim() || 'Custom network access profile',
          allowedModules: profModules,
          allowedRoles: ['SUPER_ADMIN', 'HR_MANAGER', 'EMPLOYEE'],
          requiredMfaLevel: profReadOnly ? 'none' : 'totp',
          requireRegisteredDevice: false,
          isReadOnly: profReadOnly,
        }),
      }),
    onSuccess: async () => {
      setShowCreateProfile(false);
      setProfCode('');
      setProfName('');
      setProfDesc('');
      setFeedback({ type: 'success', text: 'Network access profile created.' });
      await syncAll();
    },
    onError: (err: Error) => {
      setFeedback({ type: 'error', text: err.message });
    },
  });

  const deviceStatusMutation = useMutation({
    mutationFn: ({ id, status }: { id: number; status: 'approved' | 'revoked' }) =>
      apiFetch(`/api/devices/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      }),
    onSuccess: async () => {
      setFeedback({ type: 'success', text: 'Device status updated.' });
      await syncAll();
    },
    onError: (err: Error) => {
      setFeedback({ type: 'error', text: err.message });
    },
  });

  const revokeSessionMutation = useMutation({
    mutationFn: (id: number) =>
      apiFetch(`/api/sessions/${id}/revoke`, { method: 'POST', body: JSON.stringify({}) }),
    onSuccess: async () => {
      setFeedback({ type: 'success', text: 'Session revoked.' });
      await syncAll();
    },
    onError: (err: Error) => {
      setFeedback({ type: 'error', text: err.message });
    },
  });

  const verifyMfaMutation = useMutation({
    mutationFn: (code: string) =>
      apiFetch('/api/auth/mfa/verify', {
        method: 'POST',
        body: JSON.stringify({ code }),
      }),
    onSuccess: async () => {
      setTotpVerifyCode('');
      setFeedback({ type: 'success', text: 'TOTP MFA verified for this session. You can now manage WiFi & network settings.' });
      await syncAll();
    },
    onError: (err: Error) => {
      setFeedback({ type: 'error', text: err.message });
    },
  });

  const toggleItem = <T extends string>(list: T[], item: T, setList: (next: T[]) => void) => {
    if (list.includes(item)) {
      setList(list.filter((i) => i !== item));
    } else {
      setList([...list, item]);
    }
  };

  return (
    <div className="space-y-6">
      {/* Live WiFi & Network Detection Card */}
      <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-display font-semibold text-base">
              <Shield className="w-5 h-5 text-blue-500" />
              <span>WiFi & Zero-Trust Network Security Center</span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Register office WiFi / branch public IPs or VPN gateways, copy rules from your
              default WiFi, and restrict secondary networks to <strong>Viewing-Only</strong> or
              selected HR modules.
            </p>
          </div>
          <button
            type="button"
            disabled={detecting}
            onClick={handleDetectNetworkNow}
            className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium flex items-center gap-2 shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${detecting ? 'animate-spin' : ''}`} />
            <span>{detecting ? 'Detecting...' : 'Re-detect Current Network'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 space-y-1">
            <div className="text-slate-500 dark:text-slate-400">Active WiFi / Network Name</div>
            <div className="font-display font-semibold text-sm flex items-center gap-2 text-slate-900 dark:text-slate-100">
              <Wifi className="w-4 h-4 text-blue-500 shrink-0" />
              <span className="truncate">
                {session?.network.matchedName || 'Unregistered Network'}
              </span>
            </div>
            <div className="text-[11px] font-mono text-slate-500 flex flex-wrap items-center gap-2">
              {session?.network.matchedIdentifier && (
                <span>{session.network.matchedIdentifier}</span>
              )}
              <span
                className={
                  session?.network.accessAllowed === false
                    ? 'text-red-500 font-semibold'
                    : session?.network.isReadOnly
                      ? 'text-amber-500 font-semibold'
                      : 'text-emerald-500 font-semibold'
                }
              >
                {session?.network.accessAllowed === false
                  ? '· Blocked'
                  : session?.network.isReadOnly
                    ? '· Viewing-Only'
                    : '· Full Access'}
              </span>
            </div>
          </div>

          <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 space-y-1">
            <div className="text-slate-500 dark:text-slate-400">
              Live Active Check (Every 5s &amp; On Switch)
            </div>
            <div className="font-mono font-medium flex items-center gap-2">
              <span
                className={`w-2 h-2 rounded-full ${
                  browserNetwork.checkStatus === 'offline'
                    ? 'bg-red-500'
                    : browserNetwork.checkStatus === 'checking'
                      ? 'bg-blue-500 animate-pulse'
                      : browserNetwork.checkStatus === 'denied'
                        ? 'bg-amber-500'
                        : 'bg-emerald-500'
                }`}
              />
              <span>
                {browserNetwork.checkStatus === 'offline'
                  ? 'Offline · Workspace Paused'
                  : browserNetwork.checkStatus === 'checking'
                    ? 'Checking Network...'
                    : browserNetwork.checkStatus === 'denied'
                      ? 'Unregistered · Blocked'
                      : 'Live · Verified'}
              </span>
            </div>
            <div className="text-[11px] font-mono text-slate-500">
              {[
                browserNetwork.lastVerifiedAt
                  ? `Checked ${new Date(browserNetwork.lastVerifiedAt).toLocaleTimeString()}`
                  : null,
                browserNetwork.effectiveType
                  ? `Link: ${browserNetwork.effectiveType.toUpperCase()}`
                  : browserNetwork.isOnline
                    ? 'Link: Online'
                    : null,
                browserNetwork.downlinkMbps !== null ? `${browserNetwork.downlinkMbps} Mbps` : null,
                browserNetwork.rttMs !== null ? `${browserNetwork.rttMs} ms` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </div>

          <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 space-y-1">
            <div className="text-slate-500 dark:text-slate-400">
              Server-Verified Gateway IP &amp; Policy
            </div>
            <div className="font-mono font-medium text-slate-900 dark:text-slate-100">
              {networksData?.currentVerifiedIp || session?.network.sourceIp || '...'}
            </div>
            <select
              disabled={updatePolicyModeMutation.isPending}
              value={
                networksData?.enforceNetworkPolicy === false
                  ? 'disabled'
                  : networksData?.unregisteredNetworkMode || 'block'
              }
              onChange={(e) => {
                const v = e.target.value;
                if (v === 'disabled') {
                  updatePolicyModeMutation.mutate({
                    enforceNetworkPolicy: false,
                    unregisteredNetworkMode: 'block',
                  });
                } else {
                  updatePolicyModeMutation.mutate({
                    enforceNetworkPolicy: true,
                    unregisteredNetworkMode: v as 'block' | 'viewing_only',
                  });
                }
              }}
              className="w-full mt-0.5 px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-medium"
            >
              <option value="block">Strict Lockout (Block unregistered WiFi)</option>
              <option value="viewing_only">
                Viewing-Only Fallback (Browse only, block all edits)
              </option>
              <option value="disabled">Allow All Networks (Policy disabled)</option>
            </select>
          </div>
        </div>

        {networksData?.proxyMode === 'unset' &&
          (networksData.currentVerifiedIp === '127.0.0.1' ||
            networksData.currentVerifiedIp === '::1') && (
            <div className="p-3 rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/30 text-xs text-blue-800 dark:text-blue-200 leading-relaxed">
              <strong>Proxy Trust Notice:</strong> Observed proxy socket is{' '}
              <span className="font-mono">{networksData.observedSocketIp || '127.0.0.1'}</span>{' '}
              while <span className="font-mono">TRUSTED_PROXY_CIDRS</span> is unset. Proxied
              forwarding requests fail closed when network enforcement is active until{' '}
              <span className="font-mono">TRUSTED_PROXY_CIDRS</span> is configured with your
              verified reverse proxy CIDR ranges (e.g. Render or local Nginx proxy).
            </div>
          )}
      </div>

      {session?.mfa.enrolled && !session?.mfa.sessionVerified && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            verifyMfaMutation.mutate(totpVerifyCode);
          }}
          className="p-4 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
        >
          <div className="flex items-center gap-2 text-amber-800 dark:text-amber-200">
            <KeyRound className="w-4 h-4 shrink-0" />
            <span>
              <strong>Session TOTP MFA Verification Required:</strong> Enter your 6-digit
              authenticator code to register or edit WiFi & network rules in this browser session.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              required
              placeholder="6-digit code"
              value={totpVerifyCode}
              onChange={(e) => setTotpVerifyCode(e.target.value)}
              className="w-32 px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 font-mono text-xs"
            />
            <button
              type="submit"
              disabled={verifyMfaMutation.isPending || totpVerifyCode.trim().length < 6}
              className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-medium"
            >
              {verifyMfaMutation.isPending ? 'Verifying...' : 'Verify MFA'}
            </button>
          </div>
        </form>
      )}

      {feedback && (
        <div
          className={`p-3 rounded-lg border text-xs flex items-center justify-between gap-3 ${
            feedback.type === 'error'
              ? 'border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
              : 'border-emerald-300 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900 w-fit">
        {(
          [
            ['networks', 'Registered WiFi & Networks'],
            ['profiles', 'Access Profiles'],
            ['devices', 'Registered Devices'],
            ['sessions', 'Active Sessions'],
            ['audit', 'Audit Logs'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
              activeTab === id
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* TAB 1: Trusted Networks */}
      {activeTab === 'networks' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                const defaultIp = networksData?.currentVerifiedIp || '';
                if (!netIp && defaultIp) {
                  setNetIp(defaultIp);
                  setNetCidrs(`${defaultIp}/${defaultIp.includes(':') ? '128' : '32'}`);
                }
                if (!netName && networksData?.currentNetworkIntel?.detectedName) {
                  setNetName(networksData.currentNetworkIntel.detectedName);
                }
                if (!netSsid && networksData?.currentNetworkIntel?.isp) {
                  setNetSsid(networksData.currentNetworkIntel.isp);
                }
                if (!netIdentifier) {
                  setNetIdentifier(`NET-WIFI-${Date.now().toString(36).toUpperCase().slice(-5)}`);
                }
                if (!netProfileId && profilesData?.profiles) {
                  const mon = profilesData.profiles.find((p) => p.code === 'MONITORING');
                  if (mon) setNetProfileId(String(mon.id));
                }
                setShowAddNetwork(!showAddNetwork);
              }}
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium flex items-center gap-2"
            >
              <Plus className="w-4 h-4" />
              <span>Add WiFi / Network</span>
            </button>
          </div>

          {showAddNetwork && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setFeedback(null);
                registerNetMutation.mutate();
              }}
              className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm"
            >
              <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="font-display font-semibold text-base">Register New WiFi / Trusted Network</h3>
                  <p className="text-xs text-slate-500">
                    Add a secondary office WiFi, branch gateway, or viewing-only network — or copy
                    settings from your default/existing WiFi.
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setCloneSourceId('');
                      setNetViewOnly(true);
                      setNetModules(VIEW_ONLY_DEFAULT_MODULES);
                      setNetMfaLevel('none');
                      const mon = profilesData?.profiles.find((p) => p.code === 'MONITORING');
                      if (mon) setNetProfileId(String(mon.id));
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                      netViewOnly
                        ? 'bg-amber-500/15 border-amber-500/50 text-amber-600 dark:text-amber-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-500'
                    }`}
                  >
                    Viewing-Only Preset
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCloneSourceId('');
                      setNetViewOnly(false);
                      setNetModules(HR_OPS_MODULES);
                      setNetMfaLevel('totp');
                      const hr = profilesData?.profiles.find((p) => p.code === 'HR_OPERATIONS');
                      if (hr) setNetProfileId(String(hr.id));
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                      !netViewOnly
                        ? 'bg-blue-500/15 border-blue-500/50 text-blue-600 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-500'
                    }`}
                  >
                    Standard Read & Write
                  </button>
                </div>
              </div>

              {networksData && networksData.networks.length > 0 && (
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium mb-1">
                    Copy Controls From Existing / Default WiFi (Optional)
                  </label>
                  <select
                    value={cloneSourceId}
                    onChange={(e) => handleCloneSelectionChange(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs"
                  >
                    <option value="">Configure manually or choose preset above</option>
                    {networksData.networks.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.name} ({n.identifier}) — {n.isReadOnly ? 'Viewing-Only' : 'Read & Write'}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium mb-1">WiFi / Network Name</label>
                <input
                  required
                  placeholder="Enter your WiFi or network name"
                  value={netName}
                  onChange={(e) => setNetName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Network Identifier</label>
                <input
                  required
                  placeholder="Unique network ID (e.g. WIFI-MAIN-01)"
                  value={netIdentifier}
                  onChange={(e) => setNetIdentifier(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Public IP of this WiFi / Gateway</label>
                <div className="flex items-center gap-2">
                  <input
                    required
                    placeholder="Enter public IPv4 or IPv6 address"
                    value={netIp}
                    onChange={(e) => setNetIp(e.target.value)}
                    className="flex-1 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono"
                  />
                  <button
                    type="button"
                    disabled={lookingUpIp || !netIp.trim()}
                    onClick={() => void handleLookupTargetIp()}
                    className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium shrink-0"
                  >
                    {lookingUpIp ? 'Detecting...' : 'Auto-Detect Name'}
                  </button>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">
                  Approved CIDR Ranges (comma-separated)
                </label>
                <input
                  required
                  placeholder="Enter CIDR range (e.g. IP/32)"
                  value={netCidrs}
                  onChange={(e) => setNetCidrs(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Base Access Profile</label>
                <select
                  value={netProfileId || profilesData?.profiles[0]?.id || ''}
                  onChange={(e) => handleProfileSelectionChange(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                >
                  {profilesData?.profiles
                    .filter((p) => p.code !== 'UNREGISTERED_NETWORK')
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} {p.isReadOnly ? '(View-Only)' : ''}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Category</label>
                <select
                  value={netCategory}
                  onChange={(e) =>
                    setNetCategory(
                      e.target.value as
                        | 'corporate_hq'
                        | 'vpn_gateway'
                        | 'branch_office'
                        | 'monitoring_soc',
                    )
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                >
                  <option value="branch_office">Branch / Office WiFi</option>
                  <option value="corporate_hq">Corporate HQ</option>
                  <option value="vpn_gateway">WireGuard / VPN Gateway</option>
                  <option value="monitoring_soc">Viewing-Only / Monitoring</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">
                  WiFi SSID Label (Descriptive Only)
                </label>
                <input
                  placeholder="Optional WiFi SSID name"
                  value={netSsid}
                  onChange={(e) => setNetSsid(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">MFA Policy on this WiFi</label>
                <select
                  value={netMfaLevel}
                  onChange={(e) => setNetMfaLevel(e.target.value as 'none' | 'totp' | 'totp_reauth')}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                >
                  <option value="none">No extra MFA required</option>
                  <option value="totp">Require TOTP MFA</option>
                  <option value="totp_reauth">Require TOTP + Re-auth</option>
                </select>
              </div>

              <div className="sm:col-span-2 p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 space-y-3">
                <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={netViewOnly}
                    onChange={(e) => setNetViewOnly(e.target.checked)}
                  />
                  <Eye className="w-4 h-4 text-amber-500" />
                  <span>
                    Restrict controls to Viewing-Only (block creating, editing, approving, and deleting on this WiFi)
                  </span>
                </label>

                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-600 dark:text-slate-300">
                    Allowed Modules on this WiFi / Network:
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {ALL_MODULES.map((m) => (
                      <label
                        key={m.id}
                        className="flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1320] text-xs cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={netModules.includes(m.id)}
                          onChange={() => toggleItem(netModules, m.id, setNetModules)}
                        />
                        <span>{m.label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-slate-600 dark:text-slate-300">
                    Allowed Roles:
                  </div>
                  <div className="flex flex-wrap gap-3">
                    {ALL_ROLES.map((r) => (
                      <label key={r} className="flex items-center gap-1.5 text-xs cursor-pointer">
                        <input
                          type="checkbox"
                          checked={netRoles.includes(r)}
                          onChange={() => toggleItem(netRoles, r, setNetRoles)}
                        />
                        <span className="font-mono">{r}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-medium mb-1">Description</label>
                <input
                  required
                  value={netDesc}
                  onChange={(e) => setNetDesc(e.target.value)}
                  placeholder="e.g. Branch WiFi allowing employees to view attendance & schedules only"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <label className="sm:col-span-2 flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={netRequireDevice}
                  onChange={(e) => setNetRequireDevice(e.target.checked)}
                />
                <span>Require approved registered device credential on this network</span>
              </label>
              <div className="sm:col-span-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddNetwork(false)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={registerNetMutation.isPending}
                  className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium"
                >
                  {registerNetMutation.isPending ? 'Saving...' : 'Save WiFi / Network'}
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 gap-4">
            {networksData?.networks.map((net) => {
              const isReadOnly = Boolean(net.isReadOnly ?? net.profile.isReadOnly);
              const isEditing = editingNetId === net.id;
              return (
                <div
                  key={net.id}
                  className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] space-y-4"
                >
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <Wifi className="w-4 h-4 text-blue-500" />
                        <span className="font-display font-semibold text-sm">{net.name}</span>
                        {net.ssidLabel && (
                          <span className="font-mono text-xs text-slate-500">
                            SSID: {net.ssidLabel}
                          </span>
                        )}
                        <span className="font-mono text-xs text-slate-500">{net.identifier}</span>
                        <span
                          className={`text-xs font-medium capitalize ${
                            net.status === 'active'
                              ? 'text-emerald-500'
                              : net.status === 'disabled'
                                ? 'text-amber-500'
                                : 'text-red-500'
                          }`}
                        >
                          · {net.status}
                        </span>
                        <span
                          className={`text-xs font-medium px-2 py-0.5 rounded ${
                            isReadOnly
                              ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                              : 'bg-blue-500/10 text-blue-600 dark:text-blue-400'
                          }`}
                        >
                          {isReadOnly ? 'Viewing-Only' : 'Read & Write'}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                        IP: {net.publicIp} · CIDRs: {net.cidrRanges.join(', ')} · Profile:{' '}
                        {net.profile.name} · MFA: {net.requiredMfaLevel}
                        {net.requireRegisteredDevice ? ' · Registered Device Required' : ''}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        Allowed modules: {net.allowedModules.join(', ')}
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-300">{net.description}</p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={updateNetMutation.isPending}
                        onClick={() => {
                          if (isEditing) {
                            setEditingNetId(null);
                          } else {
                            setEditingNetId(net.id);
                            setEditName(net.name);
                            setEditSsid(net.ssidLabel || '');
                            setEditViewOnly(isReadOnly);
                            setEditModules(net.allowedModules || []);
                            setEditRoles(
                              (net.allowedRoles || ['SUPER_ADMIN', 'HR_MANAGER', 'EMPLOYEE']) as Array<
                                'SUPER_ADMIN' | 'HR_MANAGER' | 'EMPLOYEE'
                              >,
                            );
                          }
                        }}
                        className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1"
                      >
                        <Sliders className="w-3.5 h-3.5" />
                        <span>{isEditing ? 'Close Controls' : 'Edit Controls'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={updateNetMutation.isPending}
                        onClick={() =>
                          updateNetMutation.mutate({ id: net.id, payload: { verifyNow: true } })
                        }
                        className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Verify</span>
                      </button>
                      {net.status === 'active' ? (
                        <button
                          type="button"
                          disabled={updateNetMutation.isPending}
                          onClick={() =>
                            updateNetMutation.mutate({ id: net.id, payload: { status: 'disabled' } })
                          }
                          className="px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-900 text-amber-600 dark:text-amber-400 text-xs font-medium"
                        >
                          Disable
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={updateNetMutation.isPending}
                          onClick={() =>
                            updateNetMutation.mutate({ id: net.id, payload: { status: 'active' } })
                          }
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium"
                        >
                          Activate
                        </button>
                      )}
                      {net.status !== 'revoked' && (
                        <button
                          type="button"
                          disabled={updateNetMutation.isPending}
                          onClick={() =>
                            updateNetMutation.mutate({ id: net.id, payload: { status: 'revoked' } })
                          }
                          className="px-3 py-1.5 rounded-lg border border-red-300 dark:border-red-900 text-red-600 dark:text-red-400 text-xs font-medium"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  </div>

                  {isEditing && (
                    <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 space-y-3 text-xs">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block font-medium mb-1">WiFi / Network Name</label>
                          <input
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1320]"
                          />
                        </div>
                        <div>
                          <label className="block font-medium mb-1">WiFi SSID Label (Descriptive)</label>
                          <input
                            value={editSsid}
                            onChange={(e) => setEditSsid(e.target.value)}
                            placeholder="Optional WiFi SSID"
                            className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1320]"
                          />
                        </div>
                      </div>
                      <label className="flex items-center gap-2 font-medium cursor-pointer">
                        <input
                          type="checkbox"
                          checked={editViewOnly}
                          onChange={(e) => setEditViewOnly(e.target.checked)}
                        />
                        <span>Viewing-Only Mode (block edits, creations, approvals & deletes)</span>
                      </label>
                      <div className="flex flex-wrap gap-2">
                        {ALL_MODULES.map((m) => (
                          <label
                            key={m.id}
                            className="flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1320] cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={editModules.includes(m.id)}
                              onChange={() => toggleItem(editModules, m.id, setEditModules)}
                            />
                            <span>{m.label}</span>
                          </label>
                        ))}
                      </div>
                      <div className="flex flex-wrap gap-3">
                        {ALL_ROLES.map((r) => (
                          <label key={r} className="flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={editRoles.includes(r)}
                              onChange={() => toggleItem(editRoles, r, setEditRoles)}
                            />
                            <span className="font-mono">{r}</span>
                          </label>
                        ))}
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingNetId(null)}
                          className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={updateNetMutation.isPending}
                          onClick={() =>
                            updateNetMutation.mutate({
                              id: net.id,
                              payload: {
                                name: editName.trim() || net.name,
                                ssidLabel: editSsid.trim() || null,
                                isReadOnly: editViewOnly,
                                allowedModules: editModules,
                                allowedRoles: editRoles,
                              },
                            })
                          }
                          className="px-4 py-1.5 rounded-lg bg-blue-600 text-white font-medium"
                        >
                          {updateNetMutation.isPending ? 'Saving...' : 'Save Control Restrictions'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 2: Network Profiles */}
      {activeTab === 'profiles' && (
        <div className="space-y-4">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setShowCreateProfile(!showCreateProfile)}
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium flex items-center gap-2"
            >
              <Plus className="w-4 h-4" />
              <span>Create Access Profile</span>
            </button>
          </div>

          {showCreateProfile && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createProfileMutation.mutate();
              }}
              className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm"
            >
              <div>
                <label className="block text-xs font-medium mb-1">Profile Code</label>
                <input
                  required
                  placeholder="WIFI_VIEW_ONLY"
                  value={profCode}
                  onChange={(e) => setProfCode(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Profile Name</label>
                <input
                  required
                  placeholder="Branch WiFi Viewing Only"
                  value={profName}
                  onChange={(e) => setProfName(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium mb-1">Description</label>
                <input
                  required
                  placeholder="Allows viewing dashboards and directories without modifications"
                  value={profDesc}
                  onChange={(e) => setProfDesc(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <label className="sm:col-span-2 flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={profReadOnly}
                  onChange={(e) => setProfReadOnly(e.target.checked)}
                />
                <span>Viewing-Only Profile (Read-Only)</span>
              </label>
              <div className="sm:col-span-2 flex flex-wrap gap-2">
                {ALL_MODULES.map((m) => (
                  <label
                    key={m.id}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={profModules.includes(m.id)}
                      onChange={() => toggleItem(profModules, m.id, setProfModules)}
                    />
                    <span>{m.label}</span>
                  </label>
                ))}
              </div>
              <div className="sm:col-span-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateProfile(false)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createProfileMutation.isPending}
                  className="px-4 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium"
                >
                  {createProfileMutation.isPending ? 'Saving...' : 'Save Profile'}
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {profilesData?.profiles.map((prof) => (
              <div
                key={prof.id}
                className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] space-y-2.5"
              >
                <div className="flex items-center justify-between">
                  <h3 className="font-display font-semibold text-sm">{prof.name}</h3>
                  <span className="font-mono text-[11px] text-slate-500">{prof.code}</span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">{prof.description}</p>
                <div className="text-xs font-mono text-slate-600 dark:text-slate-300">
                  Modules: {prof.allowedModules.length > 0 ? prof.allowedModules.join(', ') : 'None (Denied)'}
                </div>
                <div className="text-xs text-slate-500">
                  MFA: {prof.requiredMfaLevel} · Read-only: {prof.isReadOnly ? 'Yes (Viewing-Only)' : 'No'}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: Registered Devices */}
      {activeTab === 'devices' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] divide-y divide-slate-200 dark:divide-slate-800">
          {(devicesData?.devices || []).length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No registered device credentials yet. Users can enroll devices from Profile.
            </div>
          ) : (
            devicesData?.devices.map((dev) => (
              <div
                key={dev.id}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm"
              >
                <div className="flex items-start gap-3">
                  <Laptop className="w-4 h-4 text-blue-500 mt-0.5 shrink-0" />
                  <div>
                    <div className="font-medium">
                      {dev.deviceName}{' '}
                      <span className="text-xs text-slate-500">· {dev.userEmail}</span>
                    </div>
                    <div className="font-mono text-xs text-slate-500">
                      Credential: {dev.credentialId.slice(0, 24)}... · Status: {dev.status}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {dev.status !== 'approved' && (
                    <button
                      type="button"
                      disabled={deviceStatusMutation.isPending}
                      onClick={() =>
                        deviceStatusMutation.mutate({ id: dev.id, status: 'approved' })
                      }
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium"
                    >
                      Approve
                    </button>
                  )}
                  {dev.status !== 'revoked' && (
                    <button
                      type="button"
                      disabled={deviceStatusMutation.isPending}
                      onClick={() =>
                        deviceStatusMutation.mutate({ id: dev.id, status: 'revoked' })
                      }
                      className="px-3 py-1.5 rounded-lg border border-red-300 dark:border-red-900 text-red-600 dark:text-red-400 text-xs font-medium"
                    >
                      Revoke
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 4: Active Sessions */}
      {activeTab === 'sessions' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                <th className="py-3 px-4 font-medium">User</th>
                <th className="py-3 px-4 font-medium">Role</th>
                <th className="py-3 px-4 font-medium">Source IP</th>
                <th className="py-3 px-4 font-medium">MFA</th>
                <th className="py-3 px-4 font-medium">State</th>
                <th className="py-3 px-4 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {sessionsData?.sessions.map((s) => (
                <tr key={s.id}>
                  <td className="py-3 px-4">{s.userEmail}</td>
                  <td className="py-3 px-4 font-mono text-xs">{s.userRole}</td>
                  <td className="py-3 px-4 font-mono text-xs">{s.sourceIp}</td>
                  <td className="py-3 px-4 text-xs">{s.mfaVerified ? 'Verified' : 'Pending'}</td>
                  <td className="py-3 px-4 text-xs">
                    {s.revokedAt ? (
                      <span className="text-red-500">Revoked</span>
                    ) : (
                      <span className="text-emerald-500">Active</span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right">
                    {!s.revokedAt && (
                      <button
                        type="button"
                        disabled={revokeSessionMutation.isPending}
                        onClick={() => revokeSessionMutation.mutate(s.id)}
                        className="px-2.5 py-1 rounded border border-red-300 dark:border-red-900 text-red-500 text-xs"
                      >
                        Revoke
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* TAB 5: Tamper-Evident Audit Logs */}
      {activeTab === 'audit' && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <select
              value={auditFilter}
              onChange={(e) => setAuditFilter(e.target.value)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] text-xs"
            >
              <option value="">All Outcomes</option>
              <option value="success">Success</option>
              <option value="denied">Denied / Blocked</option>
              <option value="error">Error</option>
            </select>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-3 px-4 font-medium">Timestamp</th>
                  <th className="py-3 px-4 font-medium">Actor</th>
                  <th className="py-3 px-4 font-medium">Action</th>
                  <th className="py-3 px-4 font-medium">Resource</th>
                  <th className="py-3 px-4 font-medium">Outcome</th>
                  <th className="py-3 px-4 font-medium">Source IP</th>
                  <th className="py-3 px-4 font-medium">Hash Chain</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {auditData?.events.map((ev) => (
                  <tr key={ev.id}>
                    <td className="py-2.5 px-4 font-mono whitespace-nowrap">
                      {new Date(ev.createdAt).toISOString().replace('T', ' ').slice(0, 19)}
                    </td>
                    <td className="py-2.5 px-4">{ev.userEmail || 'System'}</td>
                    <td className="py-2.5 px-4 font-mono">{ev.action}</td>
                    <td className="py-2.5 px-4 font-mono">{ev.resource}</td>
                    <td className="py-2.5 px-4">
                      <span
                        className={
                          ev.outcome === 'success'
                            ? 'text-emerald-500 font-medium'
                            : 'text-red-500 font-medium'
                        }
                      >
                        {ev.outcome}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 font-mono">{ev.sourceIp}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-400">
                      {ev.integrityHash.slice(0, 12)}...
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
