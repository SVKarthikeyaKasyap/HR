import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch } from '../lib/api.ts';

interface AttendanceResponse {
  records: Array<{
    id: number;
    employeeName: string;
    workDate: string;
    checkInAt: string | null;
    checkOutAt: string | null;
    workedMinutes: number;
    status: string;
    isLate: boolean;
    lateMinutes: number;
    isEarlyDeparture: boolean;
    earlyDepartureMinutes: number;
    notes: string | null;
  }>;
  corrections: Array<{
    id: number;
    employeeName: string;
    workDate: string;
    requestedCheckIn: string;
    requestedCheckOut: string;
    reason: string;
    status: string;
  }>;
  shifts: Array<{
    id: number;
    name: string;
    startTime: string;
    endTime: string;
    graceMinutes: number;
    weeklyOffDays: string[];
  }>;
  holidays: Array<{
    id: number;
    name: string;
    holidayDate: string;
    region: string;
  }>;
  timezone: string;
}

export function AttendanceView() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const isPrivileged =
    session?.user.role === 'SUPER_ADMIN' || session?.user.role === 'HR_MANAGER';

  const [corrDate, setCorrDate] = useState(new Date().toISOString().slice(0, 10));
  const [corrIn, setCorrIn] = useState('09:00');
  const [corrOut, setCorrOut] = useState('18:00');
  const [corrReason, setCorrReason] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['attendance'],
    queryFn: () => apiFetch<AttendanceResponse>('/api/attendance'),
  });

  const checkInMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/attendance/check-in', { method: 'POST', body: JSON.stringify({}) }),
    onSuccess: () => {
      setFeedback('Checked in with verified server timestamp.');
      queryClient.invalidateQueries({ queryKey: ['attendance'] });
    },
    onError: (err: Error) => setFeedback(err.message),
  });

  const checkOutMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/attendance/check-out', { method: 'POST', body: JSON.stringify({}) }),
    onSuccess: () => {
      setFeedback('Checked out and working hours calculated.');
      queryClient.invalidateQueries({ queryKey: ['attendance'] });
    },
    onError: (err: Error) => setFeedback(err.message),
  });

  const corrMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/attendance/corrections', {
        method: 'POST',
        body: JSON.stringify({
          workDate: corrDate,
          requestedCheckIn: corrIn,
          requestedCheckOut: corrOut,
          reason: corrReason,
        }),
      }),
    onSuccess: () => {
      setCorrReason('');
      setFeedback('Attendance correction request submitted for HR review.');
      queryClient.invalidateQueries({ queryKey: ['attendance'] });
    },
    onError: (err: Error) => setFeedback(err.message),
  });

  const reviewCorrMutation = useMutation({
    mutationFn: ({ id, decision }: { id: number; decision: 'approved' | 'rejected' }) =>
      apiFetch(`/api/attendance/corrections/${id}/review`, {
        method: 'PATCH',
        body: JSON.stringify({ decision }),
      }),
    onSuccess: async () => {
      setFeedback('Attendance correction decision recorded.');
      await queryClient.invalidateQueries({ queryKey: ['attendance'] });
    },
    onError: (err: Error) => setFeedback(err.message),
  });

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 font-display font-semibold text-lg">
            <Clock className="w-5 h-5 text-blue-500" />
            <span>Attendance & Shift Monitor</span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
            Org Timezone: {data?.timezone || 'America/Los_Angeles'} · Shift:{' '}
            {data?.shifts[0]?.startTime || '09:00'}–{data?.shifts[0]?.endTime || '18:00'} (Grace:{' '}
            {data?.shifts[0]?.graceMinutes ?? 15}m)
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => checkInMutation.mutate()}
            disabled={checkInMutation.isPending}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium"
          >
            Check In
          </button>
          <button
            type="button"
            onClick={() => checkOutMutation.mutate()}
            disabled={checkOutMutation.isPending}
            className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium"
          >
            Check Out
          </button>
        </div>
      </div>

      {feedback && (
        <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1320] text-sm">
          {feedback}
        </div>
      )}

      {/* Attendance History Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 font-display font-semibold text-sm">
          Attendance Logs
        </div>
        {isLoading ? (
          <div className="p-6 text-sm text-slate-500">Loading attendance logs...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                  <th className="py-3 px-4 font-medium">Employee</th>
                  <th className="py-3 px-4 font-medium">Date</th>
                  <th className="py-3 px-4 font-medium">Check In (UTC)</th>
                  <th className="py-3 px-4 font-medium">Check Out (UTC)</th>
                  <th className="py-3 px-4 font-medium text-right">Worked</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800/80">
                {data?.records.map((r) => (
                  <tr key={r.id}>
                    <td className="py-3 px-4 font-medium">{r.employeeName}</td>
                    <td className="py-3 px-4 font-mono text-xs tabular-nums">{r.workDate}</td>
                    <td className="py-3 px-4 font-mono text-xs tabular-nums">
                      {r.checkInAt ? new Date(r.checkInAt).toISOString().slice(11, 16) : '—'}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs tabular-nums">
                      {r.checkOutAt ? new Date(r.checkOutAt).toISOString().slice(11, 16) : '—'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">
                      {Math.floor(r.workedMinutes / 60)}h {r.workedMinutes % 60}m
                    </td>
                    <td className="py-3 px-4 text-xs font-medium">
                      <span
                        className={
                          r.status === 'present' || r.status === 'corrected'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : r.status === 'late' || r.status === 'early_departure'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-red-500'
                        }
                      >
                        {r.status.replace('_', ' ')}
                        {r.isLate ? ` (+${r.lateMinutes}m late)` : ''}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Corrections & Holidays */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] space-y-4">
          <h3 className="font-display font-semibold text-base">Request Attendance Correction</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              corrMutation.mutate();
            }}
            className="space-y-3 text-sm"
          >
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium mb-1">Work Date</label>
                <input
                  type="date"
                  required
                  value={corrDate}
                  onChange={(e) => setCorrDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Check In</label>
                <input
                  type="time"
                  required
                  value={corrIn}
                  onChange={(e) => setCorrIn(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Check Out</label>
                <input
                  type="time"
                  required
                  value={corrOut}
                  onChange={(e) => setCorrOut(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono text-xs"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Reason</label>
              <input
                required
                minLength={5}
                value={corrReason}
                onChange={(e) => setCorrReason(e.target.value)}
                placeholder="Explain missed badge or system sync issue..."
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
              />
            </div>
            <button
              type="submit"
              disabled={corrMutation.isPending}
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium"
            >
              Submit Correction
            </button>
          </form>

          {data && data.corrections.length > 0 && (
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <div className="text-xs font-medium text-slate-500">Correction Requests</div>
              {data.corrections.map((c) => (
                <div key={c.id} className="flex items-center justify-between gap-3 text-xs py-1.5">
                  <div>
                    <div className="font-medium">
                      {c.employeeName} · {c.workDate}
                    </div>
                    <div className="text-slate-500">
                      {c.requestedCheckIn}–{c.requestedCheckOut} · {c.reason}
                    </div>
                  </div>
                  {c.status === 'pending' && isPrivileged ? (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          reviewCorrMutation.mutate({ id: c.id, decision: 'approved' })
                        }
                        className="px-2 py-1 rounded bg-emerald-600 text-white"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          reviewCorrMutation.mutate({ id: c.id, decision: 'rejected' })
                        }
                        className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700"
                      >
                        Reject
                      </button>
                    </div>
                  ) : (
                    <span className="capitalize font-medium">{c.status}</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] space-y-4">
          <h3 className="font-display font-semibold text-base">Official Holidays & Weekly Offs</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Weekly Off Days: {(data?.shifts[0]?.weeklyOffDays || ['Saturday', 'Sunday']).join(', ')}
          </p>
          <div className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
            {data?.holidays.map((h) => (
              <div key={h.id} className="py-2.5 flex items-center justify-between">
                <span>{h.name}</span>
                <span className="font-mono text-xs text-slate-500">
                  {h.holidayDate} · {h.region}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
