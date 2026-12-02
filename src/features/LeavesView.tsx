import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch } from '../lib/api.ts';

interface LeavesResponse {
  leaveTypes: Array<{
    id: number;
    code: string;
    name: string;
    annualAllowance: number;
  }>;
  requests: Array<{
    id: number;
    employeeId: number;
    employeeName: string;
    leaveTypeName: string;
    leaveTypeCode: string;
    startDate: string;
    endDate: string;
    totalDays: number;
    reason: string;
    status: string;
    approvals: Array<{ decision: string; comment: string | null; decidedAt: string }>;
  }>;
  balances: Array<{
    id: number;
    employeeName: string;
    leaveTypeName: string;
    leaveTypeCode: string;
    allocatedDays: number;
    usedDays: number;
    pendingDays: number;
    remainingDays: number;
  }>;
}

export function LeavesView() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const isPrivileged =
    session?.user.role === 'SUPER_ADMIN' || session?.user.role === 'HR_MANAGER';

  const [leaveTypeId, setLeaveTypeId] = useState<string>('');
  const [startDate, setStartDate] = useState(new Date().toISOString().slice(0, 10));
  const [endDate, setEndDate] = useState(new Date().toISOString().slice(0, 10));
  const [reason, setReason] = useState('');
  const [reviewComment, setReviewComment] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const [newTypeCode, setNewTypeCode] = useState('');
  const [newTypeName, setNewTypeName] = useState('');
  const [newTypeAllowance, setNewTypeAllowance] = useState(10);

  const { data } = useQuery({
    queryKey: ['leaves'],
    queryFn: () => apiFetch<LeavesResponse>('/api/leaves'),
  });

  const applyMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/leaves/apply', {
        method: 'POST',
        body: JSON.stringify({
          leaveTypeId: Number(leaveTypeId || data?.leaveTypes[0]?.id),
          startDate,
          endDate,
          reason,
        }),
      }),
    onSuccess: () => {
      setReason('');
      setMessage('Leave request submitted and pending balance updated.');
      queryClient.invalidateQueries({ queryKey: ['leaves'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
    onError: (err: Error) => setMessage(err.message),
  });

  const reviewMutation = useMutation({
    mutationFn: ({ id, decision }: { id: number; decision: 'approved' | 'rejected' }) =>
      apiFetch(`/api/leaves/${id}/review`, {
        method: 'PATCH',
        body: JSON.stringify({ decision, comment: reviewComment }),
      }),
    onSuccess: async () => {
      setReviewComment('');
      setMessage('Leave decision saved.');
      await queryClient.invalidateQueries({ queryKey: ['leaves'] });
      await queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
    onError: (err: Error) => setMessage(err.message),
  });

  const cancelMutation = useMutation({
    mutationFn: (id: number) =>
      apiFetch(`/api/leaves/${id}/cancel`, { method: 'PATCH', body: JSON.stringify({}) }),
    onSuccess: async () => {
      setMessage('Leave request cancelled.');
      await queryClient.invalidateQueries({ queryKey: ['leaves'] });
    },
    onError: (err: Error) => setMessage(err.message),
  });

  const addTypeMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/leaves/types', {
        method: 'POST',
        body: JSON.stringify({
          code: newTypeCode,
          name: newTypeName,
          annualAllowance: Number(newTypeAllowance),
        }),
      }),
    onSuccess: async () => {
      setNewTypeCode('');
      setNewTypeName('');
      setMessage('Leave type created.');
      await queryClient.invalidateQueries({ queryKey: ['leaves'] });
    },
    onError: (err: Error) => setMessage(err.message),
  });

  return (
    <div className="space-y-6">
      {/* Balances Overview */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {data?.leaveTypes.map((lt) => {
          const ownBal = data.balances.find((b) => b.leaveTypeCode === lt.code);
          return (
            <div
              key={lt.id}
              className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320]"
            >
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {lt.name} ({lt.code})
              </div>
              <div className="mt-2 font-mono text-2xl font-semibold tabular-nums">
                {ownBal ? `${ownBal.remainingDays}d` : `${lt.annualAllowance}d`}
              </div>
              <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {ownBal
                  ? `${ownBal.usedDays} used · ${ownBal.pendingDays} pending`
                  : `Annual policy allowance`}
              </div>
            </div>
          );
        })}
      </div>

      {message && (
        <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1320] text-sm">
          {message}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Apply Leave Form */}
        <div className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] space-y-4">
          <h3 className="font-display font-semibold text-base">Apply for Leave</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              applyMutation.mutate();
            }}
            className="space-y-3 text-sm"
          >
            <div>
              <label className="block text-xs font-medium mb-1">Leave Category</label>
              <select
                value={leaveTypeId || data?.leaveTypes[0]?.id || ''}
                onChange={(e) => setLeaveTypeId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
              >
                {data?.leaveTypes.map((lt) => (
                  <option key={lt.id} value={lt.id}>
                    {lt.name} ({lt.code})
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium mb-1">Start Date</label>
                <input
                  type="date"
                  required
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">End Date</label>
                <input
                  type="date"
                  required
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-xs"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Reason</label>
              <textarea
                rows={3}
                required
                minLength={4}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Provide brief context for manager review..."
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
              />
            </div>
            <button
              type="submit"
              disabled={applyMutation.isPending}
              className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium"
            >
              {applyMutation.isPending ? 'Submitting...' : 'Submit Leave Request'}
            </button>
          </form>

          {isPrivileged && (
            <div className="pt-5 border-t border-slate-200 dark:border-slate-800 space-y-3">
              <div className="text-xs font-semibold text-slate-500">Configure Additional Leave Type</div>
              <div className="grid grid-cols-3 gap-2 text-xs">
                <input
                  placeholder="Code (e.g. BL)"
                  value={newTypeCode}
                  onChange={(e) => setNewTypeCode(e.target.value)}
                  className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono"
                />
                <input
                  placeholder="Name"
                  value={newTypeName}
                  onChange={(e) => setNewTypeName(e.target.value)}
                  className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
                <input
                  type="number"
                  value={newTypeAllowance}
                  onChange={(e) => setNewTypeAllowance(Number(e.target.value))}
                  className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono"
                />
              </div>
              <button
                type="button"
                onClick={() => addTypeMutation.mutate()}
                disabled={!newTypeCode || !newTypeName}
                className="px-3 py-1.5 rounded border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Add Leave Category
              </button>
            </div>
          )}
        </div>

        {/* Leave Requests & Approvals */}
        <div className="lg:col-span-2 p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h3 className="font-display font-semibold text-base">Leave Requests & Calendar</h3>
            {isPrivileged && (
              <input
                type="text"
                value={reviewComment}
                onChange={(e) => setReviewComment(e.target.value)}
                placeholder="Optional approval/rejection comment..."
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs w-full sm:w-64"
              />
            )}
          </div>

          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {data?.requests.length === 0 ? (
              <p className="text-sm text-slate-500 py-6">No leave requests recorded.</p>
            ) : (
              data?.requests.map((r) => (
                <div
                  key={r.id}
                  className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm"
                >
                  <div className="space-y-1">
                    <div className="font-medium">
                      {r.employeeName} · {r.leaveTypeName} ({r.totalDays} days)
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                      {r.startDate} → {r.endDate} · {r.reason}
                    </div>
                    {r.approvals[0]?.comment && (
                      <div className="text-xs text-slate-500">
                        Reviewer note: {r.approvals[0].comment}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {r.status === 'pending' && isPrivileged && (
                      <>
                        <button
                          type="button"
                          onClick={() => reviewMutation.mutate({ id: r.id, decision: 'approved' })}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => reviewMutation.mutate({ id: r.id, decision: 'rejected' })}
                          className="px-3 py-1.5 rounded-lg border border-red-300 dark:border-red-900 text-red-600 dark:text-red-400 text-xs font-medium"
                        >
                          Reject
                        </button>
                      </>
                    )}
                    {r.status === 'pending' && r.employeeId === session?.employeeId && (
                      <button
                        type="button"
                        onClick={() => cancelMutation.mutate(r.id)}
                        className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs"
                      >
                        Cancel
                      </button>
                    )}
                    {r.status !== 'pending' && (
                      <span
                        className={`text-xs font-medium capitalize ${
                          r.status === 'approved'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : r.status === 'rejected'
                              ? 'text-red-500'
                              : 'text-slate-500'
                        }`}
                      >
                        {r.status}
                      </span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
