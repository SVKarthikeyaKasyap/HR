import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, CheckCircle2, KeyRound, Laptop, Shield, Users } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch, generateDeviceKeyPair, setActiveDeviceCredentialId } from '../lib/api.ts';
import { ORGANIZATION_TIMEZONES } from '../lib/timezones.ts';

export function NotificationsView() {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ['notifications'],
    queryFn: () =>
      apiFetch<{
        notifications: Array<{
          id: number;
          title: string;
          message: string;
          category: string;
          isRead: boolean;
          createdAt: string;
        }>;
      }>('/api/notifications'),
  });

  const markReadMutation = useMutation({
    mutationFn: (id: number) =>
      apiFetch(`/api/notifications/${id}/read`, { method: 'PATCH', body: JSON.stringify({}) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['notifications'] }),
  });

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] divide-y divide-slate-200 dark:divide-slate-800">
      <div className="p-5 flex items-center gap-2 font-display font-semibold text-base">
        <Bell className="w-4 h-4 text-blue-500" />
        <span>Notifications & Security Alerts</span>
      </div>
      {(data?.notifications || []).length === 0 ? (
        <div className="p-8 text-center text-sm text-slate-500">No notifications yet.</div>
      ) : (
        data?.notifications.map((n) => (
          <div
            key={n.id}
            className="p-4 flex items-center justify-between gap-4 text-sm"
          >
            <div className="space-y-1">
              <div className="font-medium">
                {n.title}{' '}
                <span className="text-xs font-mono text-slate-400">
                  · {n.category} · {new Date(n.createdAt).toLocaleString()}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">{n.message}</p>
            </div>
            {!n.isRead && (
              <button
                type="button"
                onClick={() => markReadMutation.mutate(n.id)}
                className="px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs shrink-0"
              >
                Mark Read
              </button>
            )}
          </div>
        ))
      )}
    </div>
  );
}

export function SettingsView() {
  const { session, refreshSession } = useAuth();
  const queryClient = useQueryClient();
  const isAdmin = session?.user.role === 'SUPER_ADMIN';

  const { data: settingsData } = useQuery({
    queryKey: ['settings', session?.activeOrganization?.id ?? null],
    queryFn: () =>
      apiFetch<{
        settings: {
          id: number;
          code: string;
          organizationName: string;
          timezone: string;
          workStartTime: string;
          workEndTime: string;
          graceMinutes: number;
          enforceNetworkPolicy: boolean;
          unregisteredNetworkMode: 'block' | 'viewing_only';
          requireMfaForAdmins: boolean;
          requireMfaForAll: boolean;
        };
      }>('/api/settings'),
  });

  const { data: usersData } = useQuery({
    queryKey: ['users', session?.activeOrganization?.id ?? null],
    enabled: isAdmin,
    queryFn: () =>
      apiFetch<{
        users: Array<{
          id: number;
          email: string;
          displayName: string;
          role: string;
          mfaEnabled: boolean;
        }>;
        invitations: Array<{
          id: number;
          email: string;
          role: string;
          createdAt: string;
        }>;
      }>('/api/users'),
  });

  const [orgName, setOrgName] = useState('');
  const [timezone, setTimezone] = useState('');
  const [enforceNet, setEnforceNet] = useState<boolean | null>(null);
  const [unregisteredMode, setUnregisteredMode] = useState<'block' | 'viewing_only' | null>(null);
  const [requireMfaAdmins, setRequireMfaAdmins] = useState<boolean | null>(null);
  const [requireMfaAll, setRequireMfaAll] = useState<boolean | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'SUPER_ADMIN' | 'HR_MANAGER' | 'EMPLOYEE'>('EMPLOYEE');
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [settingsErr, setSettingsErr] = useState<string | null>(null);

  const saveSettingsMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          organizationName: orgName || settingsData?.settings.organizationName,
          timezone: timezone || settingsData?.settings.timezone,
          enforceNetworkPolicy:
            enforceNet !== null ? enforceNet : settingsData?.settings.enforceNetworkPolicy,
          unregisteredNetworkMode:
            unregisteredMode || settingsData?.settings.unregisteredNetworkMode,
          requireMfaForAdmins:
            requireMfaAdmins !== null
              ? requireMfaAdmins
              : settingsData?.settings.requireMfaForAdmins,
          requireMfaForAll:
            requireMfaAll !== null ? requireMfaAll : settingsData?.settings.requireMfaForAll,
        }),
      }),
    onSuccess: async () => {
      setSettingsErr(null);
      setOrgName('');
      setTimezone('');
      setEnforceNet(null);
      setUnregisteredMode(null);
      setRequireMfaAdmins(null);
      setRequireMfaAll(null);
      setSavedMsg('Organization settings saved to Cloud SQL.');
      await queryClient.invalidateQueries({ queryKey: ['settings'] });
      await refreshSession();
    },
    onError: (err: Error) => {
      setSavedMsg(null);
      setSettingsErr(err.message);
    },
  });

  const addMemberMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ added: boolean; pendingInvite: boolean; email: string; role: string }>(
        '/api/users/memberships',
        {
          method: 'POST',
          body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole }),
        },
      ),
    onSuccess: async (res) => {
      setSettingsErr(null);
      setInviteEmail('');
      setSavedMsg(
        res.pendingInvite
          ? `Invitation queued for ${res.email} (${res.role}). Access activates on next Google sign-in.`
          : `${res.email} added to organization as ${res.role}.`,
      );
      await queryClient.invalidateQueries({ queryKey: ['users'] });
    },
    onError: (err: Error) => {
      setSavedMsg(null);
      setSettingsErr(err.message);
    },
  });

  const updateRoleMutation = useMutation({
    mutationFn: ({ id, role }: { id: number; role: string }) =>
      apiFetch(`/api/users/${id}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      }),
    onSuccess: async () => {
      setSettingsErr(null);
      setSavedMsg('User role updated.');
      await queryClient.invalidateQueries({ queryKey: ['users'] });
      await refreshSession();
    },
    onError: (err: Error) => {
      setSavedMsg(null);
      setSettingsErr(err.message);
    },
  });

  const s = settingsData?.settings;

  return (
    <div className="space-y-6">
      <div className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h3 className="font-display font-semibold text-base">Organization & Policy Settings</h3>
          {s?.code && (
            <div className="text-xs font-mono px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900">
              Org Code: <span className="font-semibold text-blue-500">{s.code}</span>
            </div>
          )}
        </div>
        {!isAdmin && (
          <p className="text-xs text-slate-500">
            Only Super Administrators can modify organization-wide policy settings.
          </p>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          <div>
            <label className="block text-xs font-medium mb-1">Organization Name</label>
            <input
              disabled={!isAdmin}
              value={orgName || s?.organizationName || ''}
              onChange={(e) => setOrgName(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
            />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Organization Timezone</label>
            <select
              disabled={!isAdmin}
              value={timezone || s?.timezone || 'America/Los_Angeles'}
              onChange={(e) => setTimezone(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
            >
              {ORGANIZATION_TIMEZONES.map((tz) => (
                <option key={tz.value} value={tz.value}>
                  {tz.label}
                </option>
              ))}
              {s?.timezone && !ORGANIZATION_TIMEZONES.some((tz) => tz.value === s.timezone) && (
                <option value={s.timezone}>{s.timezone}</option>
              )}
            </select>
          </div>
        </div>

        <div className="space-y-2.5 pt-1">
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              disabled={!isAdmin}
              checked={enforceNet !== null ? enforceNet : s?.enforceNetworkPolicy ?? true}
              onChange={(e) => setEnforceNet(e.target.checked)}
            />
            <span>Enforce Zero-Trust Trusted Network IP/CIDR policy on protected API modules</span>
          </label>
          <div className="text-xs max-w-md">
            <label className="block font-medium mb-1">
              Behavior When Connecting From Unregistered / Other WiFi
            </label>
            <select
              disabled={!isAdmin}
              value={unregisteredMode || s?.unregisteredNetworkMode || 'block'}
              onChange={(e) => setUnregisteredMode(e.target.value as 'block' | 'viewing_only')}
              className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
            >
              <option value="block">Strict Lockout (Block unregistered WiFi until registered)</option>
              <option value="viewing_only">
                Viewing-Only Fallback (Allow read-only viewing, block all edits)
              </option>
            </select>
          </div>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              disabled={!isAdmin}
              checked={
                requireMfaAdmins !== null ? requireMfaAdmins : s?.requireMfaForAdmins ?? true
              }
              onChange={(e) => setRequireMfaAdmins(e.target.checked)}
            />
            <span>Require TOTP 2FA verification on every session for Super Administrators</span>
          </label>
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              disabled={!isAdmin}
              checked={requireMfaAll !== null ? requireMfaAll : s?.requireMfaForAll ?? true}
              onChange={(e) => setRequireMfaAll(e.target.checked)}
            />
            <span>Require TOTP 2FA verification on every session for all organization members</span>
          </label>
        </div>

        {isAdmin && (
          <button
            type="button"
            disabled={saveSettingsMutation.isPending}
            onClick={() => saveSettingsMutation.mutate()}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium"
          >
            {saveSettingsMutation.isPending ? 'Saving...' : 'Save Settings'}
          </button>
        )}
        {savedMsg && <div className="text-xs text-emerald-500">{savedMsg}</div>}
        {settingsErr && <div className="text-xs text-red-500">{settingsErr}</div>}
      </div>

      {isAdmin && usersData && (
        <div className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] space-y-5">
          <div className="flex items-center gap-2 font-display font-semibold text-base">
            <Users className="w-4 h-4 text-blue-500" />
            <span>Organization Members & Role-Based Access Control</span>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (inviteEmail.trim()) {
                addMemberMutation.mutate();
              }
            }}
            className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 space-y-2.5"
          >
            <div className="text-xs font-medium text-slate-600 dark:text-slate-300">
              Add or Invite User to Organization
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="email"
                required
                placeholder="colleague@company.com"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                className="flex-1 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
              <select
                value={inviteRole}
                onChange={(e) =>
                  setInviteRole(e.target.value as 'SUPER_ADMIN' | 'HR_MANAGER' | 'EMPLOYEE')
                }
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
              >
                <option value="EMPLOYEE">EMPLOYEE</option>
                <option value="HR_MANAGER">HR_MANAGER</option>
                <option value="SUPER_ADMIN">SUPER_ADMIN</option>
              </select>
              <button
                type="submit"
                disabled={addMemberMutation.isPending}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-medium whitespace-nowrap"
              >
                {addMemberMutation.isPending ? 'Adding...' : 'Add / Invite Member'}
              </button>
            </div>
          </form>

          <div className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
            {usersData.users.map((u) => (
              <div
                key={u.id}
                className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div>
                  <div className="font-medium">{u.displayName}</div>
                  <div className="text-xs text-slate-500 font-mono">
                    {u.email} · MFA: {u.mfaEnabled ? 'Enabled' : 'Not enrolled'}
                  </div>
                </div>
                <select
                  value={u.role}
                  onChange={(e) => updateRoleMutation.mutate({ id: u.id, role: e.target.value })}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs font-mono"
                >
                  <option value="SUPER_ADMIN">SUPER_ADMIN</option>
                  <option value="HR_MANAGER">HR_MANAGER</option>
                  <option value="EMPLOYEE">EMPLOYEE</option>
                </select>
              </div>
            ))}
          </div>

          {usersData.invitations && usersData.invitations.length > 0 && (
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Pending Invitations
              </div>
              <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                {usersData.invitations.map((inv) => (
                  <div key={inv.id} className="py-2 flex items-center justify-between">
                    <span className="font-mono">{inv.email}</span>
                    <span className="font-mono text-amber-500">{inv.role} (Pending sign-in)</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ProfileSecurityView() {
  const { session, refreshSession } = useAuth();
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [manualSecret, setManualSecret] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [deviceName, setDeviceName] = useState('Corporate Workstation');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const handleEnrollMfa = async () => {
    try {
      setStatusMsg(null);
      const res = await apiFetch<{ qrDataUrl: string; manualSecret: string }>(
        '/api/auth/mfa/enroll',
        { method: 'POST', body: JSON.stringify({}) },
      );
      setQrDataUrl(res.qrDataUrl);
      setManualSecret(res.manualSecret);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Unable to start TOTP enrollment.');
    }
  };

  const handleVerifyMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ verified: boolean; recoveryCodes: string[] | null }>(
        '/api/auth/mfa/verify',
        { method: 'POST', body: JSON.stringify({ code: totpCode }) },
      );
      if (res.recoveryCodes) setRecoveryCodes(res.recoveryCodes);
      setTotpCode('');
      setQrDataUrl(null);
      setStatusMsg('TOTP MFA verified for this session.');
      await refreshSession();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'MFA verification failed.');
    }
  };

  const handleRegisterDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const { credentialId, publicKeySpki } = await generateDeviceKeyPair();
      await apiFetch('/api/devices/register', {
        method: 'POST',
        body: JSON.stringify({
          deviceName,
          credentialId,
          publicKeySpki,
          transports: ['internal'],
        }),
      });
      setActiveDeviceCredentialId(credentialId);
      setStatusMsg('Cryptographic ECDSA P-256 device key registered.');
      await refreshSession();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Device registration failed.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] space-y-2">
        <h3 className="font-display font-semibold text-lg">{session?.user.displayName}</h3>
        <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
          {session?.user.email} · Role: {session?.user.role} · Verified IP:{' '}
          {session?.network.sourceIp}
        </div>
      </div>

      {statusMsg && (
        <div className="p-3 rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50 dark:bg-blue-950/30 text-sm">
          {statusMsg}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* TOTP MFA Management */}
        <div className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 font-display font-semibold text-base">
              <KeyRound className="w-4 h-4 text-blue-500" />
              <span>Multi-Factor Authentication (TOTP)</span>
            </div>
            <span className="text-xs font-medium text-emerald-500">
              {session?.mfa.enrolled ? 'Enrolled' : 'Not Enrolled'}
            </span>
          </div>

          {!qrDataUrl && (
            <button
              type="button"
              onClick={handleEnrollMfa}
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium"
            >
              {session?.mfa.enrolled ? 'Re-enroll / Rotate TOTP Secret' : 'Enroll TOTP Authenticator'}
            </button>
          )}

          {qrDataUrl && (
            <div className="space-y-3">
              <img src={qrDataUrl} alt="MFA QR" className="w-36 h-36 rounded bg-white p-1.5" />
              <div className="font-mono text-xs break-all p-2 rounded bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                {manualSecret}
              </div>
              <form onSubmit={handleVerifyMfa} className="flex items-center gap-2">
                <input
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="6-digit code"
                  maxLength={6}
                  className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-sm w-36"
                />
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-medium"
                >
                  Verify Code
                </button>
              </form>
            </div>
          )}

          {recoveryCodes && (
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 space-y-2">
              <div className="text-xs font-medium flex items-center gap-1.5 text-emerald-500">
                <CheckCircle2 className="w-4 h-4" />
                <span>Single-Use Recovery Codes</span>
              </div>
              <div className="grid grid-cols-2 gap-1 font-mono text-xs">
                {recoveryCodes.map((c) => (
                  <div key={c}>{c}</div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Cryptographic Device Registration */}
        <div className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] space-y-4">
          <div className="flex items-center gap-2 font-display font-semibold text-base">
            <Laptop className="w-4 h-4 text-blue-500" />
            <span>Registered Devices</span>
          </div>

          <form onSubmit={handleRegisterDevice} className="flex items-center gap-2">
            <input
              required
              value={deviceName}
              onChange={(e) => setDeviceName(e.target.value)}
              placeholder="Device label"
              className="flex-1 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium whitespace-nowrap"
            >
              Register This Browser Key
            </button>
          </form>

          <div className="divide-y divide-slate-200 dark:divide-slate-800 text-xs">
            {session?.devices.map((d) => (
              <div key={d.id} className="py-2.5 flex items-center justify-between">
                <div>
                  <div className="font-medium">{d.deviceName}</div>
                  <div className="font-mono text-slate-500">{d.credentialId.slice(0, 22)}...</div>
                </div>
                <span
                  className={`font-medium capitalize ${
                    d.status === 'approved'
                      ? 'text-emerald-500'
                      : d.status === 'revoked'
                        ? 'text-red-500'
                        : 'text-amber-500'
                  }`}
                >
                  {d.status}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] flex items-center gap-3 text-xs text-slate-500">
        <Shield className="w-4 h-4 text-blue-500 shrink-0" />
        <span>
          Sessions use short-lived in-memory Firebase tokens verified server-side. No long-lived
          authentication tokens are stored in browser localStorage.
        </span>
      </div>
    </div>
  );
}
