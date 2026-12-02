import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Circle, Plus } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch } from '../lib/api.ts';

interface OnboardingResponse {
  templates: Array<{
    id: number;
    name: string;
    description: string;
    tasksJson: Array<{ title: string; category: string }>;
  }>;
  tasks: Array<{
    id: number;
    employeeId: number;
    employeeName: string;
    title: string;
    description: string;
    category: string;
    assignedToRole: string;
    dueDate: string;
    status: string;
    requiresDocument: boolean;
  }>;
}

export function OnboardingView() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const isPrivileged =
    session?.user.role === 'SUPER_ADMIN' || session?.user.role === 'HR_MANAGER';

  const [showNewTask, setShowNewTask] = useState(false);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDesc, setTaskDesc] = useState('');
  const [taskEmpId, setTaskEmpId] = useState('');
  const [taskCategory, setTaskCategory] = useState('documents');
  const [taskDue, setTaskDue] = useState(new Date().toISOString().slice(0, 10));
  const [taskError, setTaskError] = useState<string | null>(null);

  const { data } = useQuery({
    queryKey: ['onboarding'],
    queryFn: () => apiFetch<OnboardingResponse>('/api/onboarding'),
  });

  const { data: empData } = useQuery({
    queryKey: ['employees-mini'],
    enabled: isPrivileged,
    queryFn: () =>
      apiFetch<{ employees: Array<{ id: number; firstName: string; lastName: string }> }>(
        '/api/employees?pageSize=50',
      ),
  });

  const updateTaskMutation = useMutation({
    mutationFn: ({ id, status }: { id: number; status: string }) =>
      apiFetch(`/api/onboarding/tasks/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      }),
    onSuccess: async () => {
      setTaskError(null);
      await queryClient.invalidateQueries({ queryKey: ['onboarding'] });
      await queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
    onError: (err: Error) => setTaskError(err.message),
  });

  const createTaskMutation = useMutation({
    mutationFn: () =>
      apiFetch('/api/onboarding/tasks', {
        method: 'POST',
        body: JSON.stringify({
          employeeId: Number(taskEmpId || empData?.employees[0]?.id),
          title: taskTitle,
          description: taskDesc,
          category: taskCategory,
          dueDate: taskDue,
        }),
      }),
    onSuccess: async () => {
      setTaskError(null);
      setShowNewTask(false);
      setTaskTitle('');
      setTaskDesc('');
      await queryClient.invalidateQueries({ queryKey: ['onboarding'] });
      await queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
    onError: (err: Error) => setTaskError(err.message),
  });

  const tasks = data?.tasks || [];
  const completedCount = tasks.filter(
    (t) => t.status === 'completed' || t.status === 'verified',
  ).length;
  const pct = tasks.length > 0 ? Math.round((completedCount / tasks.length) * 100) : 100;

  return (
    <div className="space-y-6">
      {/* Progress Header */}
      <div className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-2 flex-1 max-w-xl">
          <div className="flex items-center justify-between text-sm">
            <span className="font-display font-semibold">Onboarding Completion Progress</span>
            <span className="font-mono font-semibold tabular-nums">{pct}%</span>
          </div>
          <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-blue-600 transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
            {completedCount} of {tasks.length} checklist items completed or verified
          </p>
        </div>

        {isPrivileged && (
          <button
            type="button"
            onClick={() => setShowNewTask(!showNewTask)}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium flex items-center gap-2 shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>Assign Task</span>
          </button>
        )}
      </div>

      {taskError && (
        <div className="p-3 rounded-lg border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-sm text-red-700 dark:text-red-300">
          {taskError}
        </div>
      )}

      {showNewTask && isPrivileged && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createTaskMutation.mutate();
          }}
          className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm"
        >
          <div>
            <label className="block text-xs font-medium mb-1">Employee</label>
            <select
              value={taskEmpId || empData?.employees[0]?.id || ''}
              onChange={(e) => setTaskEmpId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
            >
              {empData?.employees.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.firstName} {emp.lastName}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Category</label>
            <select
              value={taskCategory}
              onChange={(e) => setTaskCategory(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
            >
              <option value="profile">Profile</option>
              <option value="documents">Documents</option>
              <option value="it_security">IT & Security</option>
              <option value="orientation">Orientation</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Task Title</label>
            <input
              required
              value={taskTitle}
              onChange={(e) => setTaskTitle(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
            />
          </div>
          <div>
            <label className="block text-xs font-medium mb-1">Due Date</label>
            <input
              type="date"
              required
              value={taskDue}
              onChange={(e) => setTaskDue(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 font-mono"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium mb-1">Description</label>
            <input
              required
              value={taskDesc}
              onChange={(e) => setTaskDesc(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900"
            />
          </div>
          <div className="sm:col-span-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowNewTask(false)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium"
            >
              Create Task
            </button>
          </div>
        </form>
      )}

      {/* Tasks List */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] divide-y divide-slate-200 dark:divide-slate-800">
        {tasks.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No onboarding tasks assigned yet.
          </div>
        ) : (
          tasks.map((task) => {
            const done = task.status === 'completed' || task.status === 'verified';
            return (
              <div
                key={task.id}
                className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div className="flex items-start gap-3">
                  {done ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-500 mt-0.5 shrink-0" />
                  ) : (
                    <Circle className="w-5 h-5 text-slate-400 mt-0.5 shrink-0" />
                  )}
                  <div className="space-y-1">
                    <div className="font-medium text-sm">{task.title}</div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">{task.description}</p>
                    <div className="text-xs text-slate-500 font-mono">
                      {task.employeeName} · {task.category} · Due {task.dueDate} · Assigned to{' '}
                      {task.assignedToRole}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {task.status !== 'completed' && task.status !== 'verified' && (
                    <button
                      type="button"
                      onClick={() =>
                        updateTaskMutation.mutate({
                          id: task.id,
                          status: task.requiresDocument ? 'submitted' : 'completed',
                        })
                      }
                      className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium"
                    >
                      {task.requiresDocument ? 'Mark Submitted' : 'Mark Complete'}
                    </button>
                  )}
                  {isPrivileged && task.status !== 'verified' && (
                    <button
                      type="button"
                      onClick={() =>
                        updateTaskMutation.mutate({ id: task.id, status: 'verified' })
                      }
                      className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium"
                    >
                      HR Verify
                    </button>
                  )}
                  <span className="text-xs font-medium capitalize text-slate-500 dark:text-slate-300 ml-1">
                    {task.status.replace('_', ' ')}
                  </span>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
