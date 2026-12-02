import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiFetch } from '../lib/api.ts';

interface AnalyticsPayload {
  summary: {
    totalEmployees: number;
    activeEmployees: number;
    probationEmployees: number;
    pendingLeaves: number;
    onboardingCompletionRate: number;
    totalAttendanceLogs: number;
    lateRate: number;
  };
  departmentDistribution: Array<{ department: string; code: string; count: number }>;
  attendanceTrends: Array<{ date: string; present: number; late: number; absent: number }>;
  leaveUtilization: Array<{
    category: string;
    code: string;
    approvedDays: number;
    pendingDays: number;
  }>;
  joiningTrends: Array<{ month: string; hires: number }>;
}

const CHART_COLORS = ['#3B82F6', '#06B6D4', '#8B5CF6', '#10B981', '#F59E0B'];

export function AnalyticsView() {
  const [deptId, setDeptId] = useState('');

  const { data: deptData } = useQuery({
    queryKey: ['departments'],
    queryFn: () =>
      apiFetch<{ departments: Array<{ id: number; name: string }> }>('/api/departments'),
  });

  const { data } = useQuery({
    queryKey: ['analytics', deptId],
    queryFn: () =>
      apiFetch<AnalyticsPayload>(
        `/api/analytics${deptId ? `?departmentId=${deptId}` : ''}`,
      ),
  });

  const handleDownloadCsv = () => {
    if (!data) return;
    const rows = [
      ['Metric', 'Value'],
      ['Total Employees', String(data.summary.totalEmployees)],
      ['Active Employees', String(data.summary.activeEmployees)],
      ['Probation Employees', String(data.summary.probationEmployees)],
      ['Pending Leave Requests', String(data.summary.pendingLeaves)],
      ['Onboarding Completion %', String(data.summary.onboardingCompletionRate)],
      ['Attendance Late Rate %', String(data.summary.lateRate)],
      [],
      ['Department', 'Headcount'],
      ...data.departmentDistribution.map((d) => [d.department, String(d.count)]),
    ];
    const csv = rows.map((r) => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aegishr-workforce-analytics-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-display font-semibold text-lg">
            Aggregated Workforce & Operational Analytics
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Privacy-preserving organizational metrics without exposing employee PII
          </p>
        </div>

        <div className="flex items-center gap-3">
          <select
            value={deptId}
            onChange={(e) => setDeptId(e.target.value)}
            className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] text-sm"
          >
            <option value="">All Departments</option>
            {deptData?.departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={handleDownloadCsv}
            className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium flex items-center gap-2 whitespace-nowrap"
          >
            <Download className="w-4 h-4" />
            <span>Export CSV</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320]">
          <div className="text-xs text-slate-500">Total Employees</div>
          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums">
            {data?.summary.totalEmployees ?? 0}
          </div>
        </div>
        <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320]">
          <div className="text-xs text-slate-500">Active Workforce</div>
          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums">
            {data?.summary.activeEmployees ?? 0}
          </div>
        </div>
        <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320]">
          <div className="text-xs text-slate-500">Pending Leaves</div>
          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums">
            {data?.summary.pendingLeaves ?? 0}
          </div>
        </div>
        <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320]">
          <div className="text-xs text-slate-500">Onboarding Completion</div>
          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums">
            {data?.summary.onboardingCompletionRate ?? 0}%
          </div>
        </div>
      </div>

      {/* Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] space-y-4">
          <h3 className="font-display font-semibold text-sm">Department Distribution</h3>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={data?.departmentDistribution || []}
                  dataKey="count"
                  nameKey="department"
                  cx="50%"
                  cy="50%"
                  outerRadius={85}
                  label
                >
                  {(data?.departmentDistribution || []).map((_, idx) => (
                    <Cell key={idx} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip />
                <Legend />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] space-y-4">
          <h3 className="font-display font-semibold text-sm">Daily Attendance Trends</h3>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data?.attendanceTrends || []}>
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.25} />
                <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend />
                <Bar dataKey="present" name="Present" fill="#3B82F6" radius={[4, 4, 0, 0]} />
                <Bar dataKey="late" name="Late" fill="#F59E0B" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] space-y-4">
          <h3 className="font-display font-semibold text-sm">Leave Utilization by Category</h3>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data?.leaveUtilization || []}>
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.25} />
                <XAxis dataKey="code" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend />
                <Bar dataKey="approvedDays" name="Approved Days" fill="#06B6D4" radius={[4, 4, 0, 0]} />
                <Bar dataKey="pendingDays" name="Pending Days" fill="#8B5CF6" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] space-y-4">
          <h3 className="font-display font-semibold text-sm">Employee Joining Velocity</h3>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data?.joiningTrends || []}>
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.25} />
                <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Line
                  type="monotone"
                  dataKey="hires"
                  name="Hires"
                  stroke="#3B82F6"
                  strokeWidth={2}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </div>
  );
}
