import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Clock, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch } from '../lib/api.ts';
import type { NavSection } from '../components/LayoutShell.tsx';

interface AnalyticsData {
  summary: {
    totalEmployees: number;
    activeEmployees: number;
    probationEmployees: number;
    pendingLeaves: number;
    onboardingCompletionRate: number;
    totalAttendanceLogs: number;
    lateRate: number;
  };
}

interface LeaveResponse {
  requests: Array<{
    id: number;
    employeeName: string;
    leaveTypeName: string;
    startDate: string;
    endDate: string;
    totalDays: number;
    status: string;
  }>;
  balances: Array<{
    id: number;
    leaveTypeName: string;
    leaveTypeCode: string;
    remainingDays: number;
    allocatedDays: number;
  }>;
}

interface OnboardingResponse {
  tasks: Array<{
    id: number;
    employeeName: string;
    title: string;
    dueDate: string;
    status: string;
  }>;
}

export function DashboardView({
  onNavigate,
}: {
  onNavigate: (section: NavSection) => void;
}) {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const role = session?.user.role || 'EMPLOYEE';
  const isPrivileged = role === 'SUPER_ADMIN' || role === 'HR_MANAGER';

  const { data: analytics } = useQuery({
    queryKey: ['analytics'],
    queryFn: () => apiFetch<AnalyticsData>('/api/analytics'),
  });

  const { data: leaves } = useQuery({
    queryKey: ['leaves'],
    queryFn: () => apiFetch<LeaveResponse>('/api/leaves'),
  });

  const { data: onboarding } = useQuery({
    queryKey: ['onboarding'],
    queryFn: () => apiFetch<OnboardingResponse>('/api/onboarding'),
  });

  const checkInMutation = useMutation({
    mutationFn: () => apiFetch('/api/attendance/check-in', { method: 'POST', body: JSON.stringify({}) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['attendance'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
  });

  const checkOutMutation = useMutation({
    mutationFn: () => apiFetch('/api/attendance/check-out', { method: 'POST', body: JSON.stringify({}) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['attendance'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
  });

  const pendingLeaveList = (leaves?.requests || []).filter((r) => r.status === 'pending').slice(0, 5);
  const openTasks = (onboarding?.tasks || [])
    .filter((t) => t.status !== 'completed' && t.status !== 'verified')
    .slice(0, 5);

  return (
    <div className="space-y-8">
      {/* Header Summary */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-6 border-b border-slate-200 dark:border-slate-800">
        <div className="space-y-1">
          <h2 className="font-display font-semibold text-2xl tracking-tight">
            Welcome back, {session?.user.displayName}
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            <span>Role: {role.replace('_', ' ')}</span>
            <span className="mx-2" aria-hidden="true">·</span>
            <span>
              Network: {session?.network.matchedName || 'Policy Enforced'} (
              <span className="font-mono">{session?.network.sourceIp}</span>)
            </span>
            <span className="mx-2" aria-hidden="true">·</span>
            <span>MFA: {session?.mfa.enrolled ? 'TOTP Verified' : 'Pending Enrollment'}</span>
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {session?.employeeId && (
            <>
              <button
                type="button"
                onClick={() => checkInMutation.mutate()}
                disabled={checkInMutation.isPending}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium transition-colors whitespace-nowrap"
              >
                {checkInMutation.isPending ? 'Recording...' : 'Check In Now'}
              </button>
              <button
                type="button"
                onClick={() => checkOutMutation.mutate()}
                disabled={checkOutMutation.isPending}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium transition-colors whitespace-nowrap"
              >
                Check Out
              </button>
            </>
          )}
          {role === 'SUPER_ADMIN' && (
            <button
              type="button"
              onClick={() => onNavigate('network_security')}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium transition-colors whitespace-nowrap"
            >
              WiFi & Networks
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('ai_assistant')}
            className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium transition-colors whitespace-nowrap"
          >
            Ask AI Assistant
          </button>
        </div>
      </div>

      {(checkInMutation.error || checkOutMutation.error) && (
        <div className="p-3 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-sm text-amber-800 dark:text-amber-300">
          {(checkInMutation.error || checkOutMutation.error)?.message}
        </div>
      )}
      {(checkInMutation.isSuccess || checkOutMutation.isSuccess) && (
        <div className="p-3 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-sm text-emerald-800 dark:text-emerald-300">
          Server-side attendance timestamp recorded in Cloud SQL.
        </div>
      )}

      {/* Role-Specific Key Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {isPrivileged ? (
          <>
            <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320]">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Total Workforce
              </div>
              <div className="mt-2 font-mono text-2xl font-semibold tabular-nums">
                {analytics?.summary.totalEmployees ?? 0}
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {analytics?.summary.activeEmployees ?? 0} active ·{' '}
                {analytics?.summary.probationEmployees ?? 0} probation
              </div>
            </div>
            <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320]">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Pending Leave Approvals
              </div>
              <div className="mt-2 font-mono text-2xl font-semibold tabular-nums">
                {analytics?.summary.pendingLeaves ?? 0}
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Requires manager or HR evaluation
              </div>
            </div>
            <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320]">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Onboarding Completion
              </div>
              <div className="mt-2 font-mono text-2xl font-semibold tabular-nums">
                {analytics?.summary.onboardingCompletionRate ?? 0}%
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Across assigned checklists
              </div>
            </div>
            <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320]">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Attendance Late Rate
              </div>
              <div className="mt-2 font-mono text-2xl font-semibold tabular-nums">
                {analytics?.summary.lateRate ?? 0}%
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                From {analytics?.summary.totalAttendanceLogs ?? 0} server-timestamped logs
              </div>
            </div>
          </>
        ) : (
          <>
            {(leaves?.balances || []).slice(0, 3).map((bal) => (
              <div
                key={bal.id}
                className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320]"
              >
                <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  {bal.leaveTypeName} Balance
                </div>
                <div className="mt-2 font-mono text-2xl font-semibold tabular-nums">
                  {bal.remainingDays} days
                </div>
                <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {bal.allocatedDays} annual allowance
                </div>
              </div>
            ))}
            <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320]">
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Open Onboarding Tasks
              </div>
              <div className="mt-2 font-mono text-2xl font-semibold tabular-nums">
                {openTasks.length}
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Pending verification or submission
              </div>
            </div>
          </>
        )}
      </div>

      {/* Operational Queues */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-display font-semibold text-base">
              {isPrivileged ? 'Pending Leave Approvals' : 'Your Recent Leave Requests'}
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('leaves')}
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline flex items-center gap-1"
            >
              <span>Manage leaves</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {pendingLeaveList.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400 py-4">
              No pending leave requests in queue.
            </p>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {pendingLeaveList.map((item) => (
                <div key={item.id} className="py-3 flex items-center justify-between gap-4 text-sm">
                  <div className="min-w-0">
                    <div className="font-medium truncate">{item.employeeName}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                      {item.leaveTypeName} · {item.startDate} to {item.endDate} ({item.totalDays}d)
                    </div>
                  </div>
                  <span className="text-xs font-medium text-amber-600 dark:text-amber-400 shrink-0">
                    Pending Review
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-display font-semibold text-base">Onboarding Checklist Queue</h3>
            <button
              type="button"
              onClick={() => onNavigate('onboarding')}
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline flex items-center gap-1"
            >
              <span>Open checklists</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {openTasks.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400 py-4">
              All assigned onboarding tasks are verified or completed.
            </p>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {openTasks.map((task) => (
                <div key={task.id} className="py-3 flex items-center justify-between gap-4 text-sm">
                  <div className="min-w-0">
                    <div className="font-medium truncate">{task.title}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {task.employeeName} · Due <span className="font-mono">{task.dueDate}</span>
                    </div>
                  </div>
                  <span className="text-xs font-medium text-blue-600 dark:text-blue-400 capitalize shrink-0">
                    {task.status.replace('_', ' ')}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Security & Demonstration Data Transparency Note */}
      <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="w-4 h-4 text-blue-500 shrink-0" />
          <span>
            Baseline demonstration employee records are labeled <strong className="font-medium text-slate-700 dark:text-slate-200">Demo Record</strong> in the Employee Directory to separate preview entries from production hires.
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0 font-mono">
          <Clock className="w-3.5 h-3.5" />
          <span>{session?.organization?.timezone || 'America/Los_Angeles'}</span>
        </div>
      </div>
    </div>
  );
}
