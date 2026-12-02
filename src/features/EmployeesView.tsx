import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, Plus, Search, Upload, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch } from '../lib/api.ts';

interface EmployeeRow {
  id: number;
  employeeCode: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  departmentId: number | null;
  departmentName: string;
  designationId: number | null;
  designationTitle: string;
  managerName: string | null;
  employmentStatus: string;
  joiningDate: string;
  location: string;
  avatarUrl: string | null;
  salaryAmount: string | null;
  salaryCurrency: string | null;
  emergencyContactName: string;
  emergencyContactPhone: string;
  emergencyContactRelation: string;
  isDemo: boolean;
}

interface DepartmentItem {
  id: number;
  name: string;
  code: string;
}

interface DesignationItem {
  id: number;
  title: string;
  level: string;
}

export function EmployeesView({ initialSearch = '' }: { initialSearch?: string }) {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const isPrivileged =
    session?.user.role === 'SUPER_ADMIN' || session?.user.role === 'HR_MANAGER';

  const [search, setSearch] = useState(initialSearch);
  const [deptFilter, setDeptFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sortBy, setSortBy] = useState('employeeCode');
  const [page, setPage] = useState(1);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [selectedEmpId, setSelectedEmpId] = useState<number | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [newEmp, setNewEmp] = useState({
    firstName: '',
    lastName: '',
    email: '',
    phone: '+1 (415) 555-0190',
    emergencyContactName: '',
    emergencyContactPhone: '',
    emergencyContactRelation: 'Spouse',
    departmentId: '',
    designationId: '',
    employmentStatus: 'active',
    joiningDate: new Date().toISOString().slice(0, 10),
    location: 'San Francisco, CA',
    salaryAmount: '125000',
    salaryCurrency: 'USD',
  });

  const { data: metaData } = useQuery({
    queryKey: ['departments'],
    queryFn: () =>
      apiFetch<{ departments: DepartmentItem[]; designations: DesignationItem[] }>(
        '/api/departments',
      ),
  });

  const { data, isLoading, error } = useQuery({
    queryKey: ['employees', search, deptFilter, statusFilter, sortBy, page],
    queryFn: () => {
      const params = new URLSearchParams({
        search,
        status: statusFilter,
        sort: sortBy,
        page: String(page),
        pageSize: '12',
      });
      if (deptFilter) params.set('departmentId', deptFilter);
      return apiFetch<{ employees: EmployeeRow[]; total: number }>(`/api/employees?${params}`);
    },
  });

  const { data: detailData, refetch: refetchDetail } = useQuery({
    queryKey: ['employee-detail', selectedEmpId],
    enabled: selectedEmpId !== null,
    queryFn: () =>
      apiFetch<{
        employee: EmployeeRow;
        history: Array<{
          id: number;
          fieldName: string;
          previousValue: string;
          newValue: string;
          changedAt: string;
        }>;
        documents: Array<{
          id: number;
          title: string;
          category: string;
          fileName: string;
          verified: boolean;
          scanStatus: string;
        }>;
      }>(`/api/employees/${selectedEmpId}`),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/employees', {
        method: 'POST',
        body: JSON.stringify({
          ...newEmp,
          departmentId: newEmp.departmentId ? Number(newEmp.departmentId) : null,
          designationId: newEmp.designationId ? Number(newEmp.designationId) : null,
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['employees'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      setShowCreateModal(false);
      setFormError(null);
    },
    onError: (err: Error) => setFormError(err.message),
  });

  const updateStatusMutation = useMutation({
    mutationFn: ({ id, employmentStatus }: { id: number; employmentStatus: string }) =>
      apiFetch(`/api/employees/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ employmentStatus }),
      }),
    onSuccess: async () => {
      setFormError(null);
      await queryClient.invalidateQueries({ queryKey: ['employees'] });
      await queryClient.invalidateQueries({ queryKey: ['analytics'] });
      await refetchDetail();
    },
    onError: (err: Error) => setFormError(err.message),
  });

  const verifyDocMutation = useMutation({
    mutationFn: ({ empId, docId }: { empId: number; docId: number }) =>
      apiFetch(`/api/employees/${empId}/documents/${docId}/verify`, {
        method: 'PATCH',
        body: JSON.stringify({}),
      }),
    onSuccess: async () => {
      setFormError(null);
      await refetchDetail();
    },
    onError: (err: Error) => setFormError(err.message),
  });

  const handleUploadDoc = async (empId: number, file: File) => {
    try {
      setFormError(null);
      const fd = new FormData();
      fd.append('file', file);
      fd.append('title', file.name);
      fd.append('category', 'identity');
      await apiFetch(`/api/employees/${empId}/documents`, {
        method: 'POST',
        body: fd,
      });
      await refetchDetail();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Document upload failed.');
    }
  };

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Filter by name, ID, email, role..."
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] text-sm"
            />
          </div>

          <select
            value={deptFilter}
            onChange={(e) => {
              setDeptFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] text-sm"
          >
            <option value="">All Departments</option>
            {metaData?.departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] text-sm"
          >
            <option value="">All Statuses</option>
            <option value="active">Active</option>
            <option value="probation">Probation</option>
            <option value="on_leave">On Leave</option>
            <option value="deactivated">Deactivated</option>
          </select>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
            className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] text-sm"
          >
            <option value="employeeCode">Sort: Employee ID</option>
            <option value="name">Sort: Name</option>
            <option value="joiningDate">Sort: Joining Date</option>
          </select>
        </div>

        {isPrivileged && (
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium flex items-center gap-2 shrink-0 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Register Employee</span>
          </button>
        )}
      </div>

      {/* Directory Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] overflow-hidden">
        {error ? (
          <div className="p-6 text-sm text-red-500">{(error as Error).message}</div>
        ) : isLoading ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="h-10 rounded bg-slate-100 dark:bg-slate-800/50 animate-pulse" />
            ))}
          </div>
        ) : (data?.employees || []).length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <div className="text-sm font-medium">No matching employee records</div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Adjust your search filters or register a new employee.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4 font-medium">Employee</th>
                  <th className="py-3 px-4 font-medium">ID</th>
                  <th className="py-3 px-4 font-medium">Department & Role</th>
                  <th className="py-3 px-4 font-medium">Location</th>
                  <th className="py-3 px-4 font-medium">Status</th>
                  <th className="py-3 px-4 font-medium text-right">Compensation</th>
                  <th className="py-3 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800/80">
                {data?.employees.map((emp) => (
                  <tr
                    key={emp.id}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/30 transition-colors"
                  >
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-3">
                        {emp.avatarUrl ? (
                          <img
                            src={emp.avatarUrl}
                            alt={`${emp.firstName} ${emp.lastName}`}
                            referrerPolicy="no-referrer"
                            className="w-8 h-8 rounded-full object-cover shrink-0 border border-slate-200 dark:border-slate-700"
                          />
                        ) : (
                          <div className="w-8 h-8 rounded-full bg-blue-600/15 text-blue-500 flex items-center justify-center text-xs font-semibold shrink-0">
                            {emp.firstName[0]}
                            {emp.lastName[0]}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="font-medium truncate">
                            {emp.firstName} {emp.lastName}
                            {emp.isDemo && (
                              <span className="ml-2 text-xs text-slate-400 font-normal">
                                · Demo Record
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                            {emp.email}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs tabular-nums">
                      {emp.employeeCode}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium">{emp.departmentName}</div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {emp.designationTitle}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                      {emp.location}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`text-xs font-medium capitalize ${
                          emp.employmentStatus === 'active'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : emp.employmentStatus === 'deactivated'
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {emp.employmentStatus.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">
                      {emp.salaryAmount
                        ? `${emp.salaryCurrency} ${Number(emp.salaryAmount).toLocaleString()}`
                        : 'Restricted'}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => setSelectedEmpId(emp.id)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Profile</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Register Employee Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-semibold text-lg">Register New Employee</h3>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {formError && (
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 text-sm text-red-600 dark:text-red-300">
                {formError}
              </div>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createMutation.mutate();
              }}
              className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm"
            >
              <div>
                <label className="block text-xs font-medium mb-1">First Name</label>
                <input
                  required
                  value={newEmp.firstName}
                  onChange={(e) => setNewEmp({ ...newEmp, firstName: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Last Name</label>
                <input
                  required
                  value={newEmp.lastName}
                  onChange={(e) => setNewEmp({ ...newEmp, lastName: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Work Email</label>
                <input
                  type="email"
                  required
                  value={newEmp.email}
                  onChange={(e) => setNewEmp({ ...newEmp, email: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Phone</label>
                <input
                  required
                  value={newEmp.phone}
                  onChange={(e) => setNewEmp({ ...newEmp, phone: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Department</label>
                <select
                  value={newEmp.departmentId}
                  onChange={(e) => setNewEmp({ ...newEmp, departmentId: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                >
                  <option value="">Select Department</option>
                  {metaData?.departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Designation</label>
                <select
                  value={newEmp.designationId}
                  onChange={(e) => setNewEmp({ ...newEmp, designationId: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                >
                  <option value="">Select Designation</option>
                  {metaData?.designations.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title} ({d.level})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Joining Date</label>
                <input
                  type="date"
                  required
                  value={newEmp.joiningDate}
                  onChange={(e) => setNewEmp({ ...newEmp, joiningDate: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Location</label>
                <input
                  required
                  value={newEmp.location}
                  onChange={(e) => setNewEmp({ ...newEmp, location: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">
                  Annual Salary (Encrypted at Rest)
                </label>
                <input
                  type="number"
                  required
                  value={newEmp.salaryAmount}
                  onChange={(e) => setNewEmp({ ...newEmp, salaryAmount: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Emergency Contact Name</label>
                <input
                  required
                  value={newEmp.emergencyContactName}
                  onChange={(e) =>
                    setNewEmp({ ...newEmp, emergencyContactName: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Emergency Contact Phone</label>
                <input
                  required
                  value={newEmp.emergencyContactPhone}
                  onChange={(e) =>
                    setNewEmp({ ...newEmp, emergencyContactPhone: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">Emergency Relation</label>
                <input
                  required
                  value={newEmp.emergencyContactRelation}
                  onChange={(e) =>
                    setNewEmp({ ...newEmp, emergencyContactRelation: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
                />
              </div>

              <div className="sm:col-span-2 flex justify-end gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createMutation.isPending}
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium"
                >
                  {createMutation.isPending ? 'Saving...' : 'Create Employee & Onboarding'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Employee Detail Drawer */}
      {selectedEmpId !== null && detailData && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/60 backdrop-blur-xs">
          <div className="w-full max-w-xl bg-white dark:bg-[#0D1320] border-l border-slate-200 dark:border-slate-800 h-full overflow-y-auto p-6 space-y-6">
            <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h3 className="font-display font-semibold text-xl">
                  {detailData.employee.firstName} {detailData.employee.lastName}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                  {detailData.employee.employeeCode} · {detailData.employee.email}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedEmpId(null)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <div className="text-xs text-slate-500">Status</div>
                <div className="font-medium capitalize">
                  {detailData.employee.employmentStatus.replace('_', ' ')}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Joining Date</div>
                <div className="font-mono">{detailData.employee.joiningDate}</div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Encrypted Salary</div>
                <div className="font-mono font-medium">
                  {detailData.employee.salaryAmount
                    ? `${detailData.employee.salaryCurrency} ${Number(detailData.employee.salaryAmount).toLocaleString()}`
                    : 'Restricted'}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Emergency Contact</div>
                <div>
                  {detailData.employee.emergencyContactName} (
                  {detailData.employee.emergencyContactRelation})
                </div>
              </div>
            </div>

            {isPrivileged && (
              <div className="flex items-center gap-2 pt-2">
                {detailData.employee.employmentStatus !== 'deactivated' ? (
                  <button
                    type="button"
                    onClick={() =>
                      updateStatusMutation.mutate({
                        id: detailData.employee.id,
                        employmentStatus: 'deactivated',
                      })
                    }
                    className="px-3 py-1.5 rounded-lg border border-red-300 dark:border-red-900 text-red-600 dark:text-red-400 text-xs font-medium"
                  >
                    Deactivate Employee
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      updateStatusMutation.mutate({
                        id: detailData.employee.id,
                        employmentStatus: 'active',
                      })
                    }
                    className="px-3 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-900 text-emerald-600 dark:text-emerald-400 text-xs font-medium"
                  >
                    Reactivate Employee
                  </button>
                )}
              </div>
            )}

            {/* Documents */}
            <div className="space-y-3 pt-4 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between">
                <h4 className="font-display font-semibold text-sm">Employee Documents</h4>
                <label className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800">
                  <Upload className="w-3.5 h-3.5" />
                  <span>Upload File</span>
                  <input
                    type="file"
                    className="hidden"
                    accept=".pdf,.docx,.png,.jpg,.jpeg,.txt"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleUploadDoc(detailData.employee.id, f);
                    }}
                  />
                </label>
              </div>
              {detailData.documents.length === 0 ? (
                <p className="text-xs text-slate-500">No documents uploaded yet.</p>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {detailData.documents.map((doc) => (
                    <div key={doc.id} className="py-2.5 flex items-center justify-between text-xs">
                      <div>
                        <div className="font-medium">{doc.title}</div>
                        <div className="text-slate-500">
                          {doc.category} · Scan: {doc.scanStatus}
                        </div>
                      </div>
                      {doc.verified ? (
                        <span className="text-emerald-500 font-medium">Verified</span>
                      ) : isPrivileged ? (
                        <button
                          type="button"
                          onClick={() =>
                            verifyDocMutation.mutate({
                              empId: detailData.employee.id,
                              docId: doc.id,
                            })
                          }
                          className="px-2.5 py-1 rounded bg-blue-600 text-white font-medium"
                        >
                          Verify
                        </button>
                      ) : (
                        <span className="text-amber-500">Pending HR</span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Profile History */}
            <div className="space-y-3 pt-4 border-t border-slate-200 dark:border-slate-800">
              <h4 className="font-display font-semibold text-sm">Profile Modification History</h4>
              {detailData.history.length === 0 ? (
                <p className="text-xs text-slate-500">No modifications recorded.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  {detailData.history.map((h) => (
                    <div key={h.id} className="flex items-center justify-between">
                      <span>
                        Updated <strong className="font-medium">{h.fieldName}</strong>:{' '}
                        <span className="font-mono text-slate-500">{h.previousValue || '—'}</span>{' '}
                        → <span className="font-mono">{h.newValue}</span>
                      </span>
                      <span className="font-mono text-slate-500">
                        {new Date(h.changedAt).toLocaleDateString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
