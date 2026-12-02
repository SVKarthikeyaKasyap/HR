import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Send, Trash2, Upload } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch } from '../lib/api.ts';

interface PolicyDoc {
  id: number;
  title: string;
  category: string;
  fileName: string;
  allowedRoles: string[];
  chunkCount: number;
  summary: string | null;
  createdAt: string;
}

interface AiMessageItem {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  sourcesJson?: Array<{
    documentId: number;
    title: string;
    category: string;
    snippet: string;
    similarity: number;
  }> | null;
}

export function AiAssistantView() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const isPrivileged =
    session?.user.role === 'SUPER_ADMIN' || session?.user.role === 'HR_MANAGER';

  const [question, setQuestion] = useState('');
  const [conversationId, setConversationId] = useState<number | null>(null);
  const [policyTitle, setPolicyTitle] = useState('');
  const [policyCategory, setPolicyCategory] = useState('leave');
  const [restrictedToHr, setRestrictedToHr] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);

  const { data: policiesData } = useQuery({
    queryKey: ['policies'],
    queryFn: () => apiFetch<{ policies: PolicyDoc[] }>('/api/policies'),
  });

  const { data: convoData } = useQuery({
    queryKey: ['ai-conversations', conversationId],
    queryFn: () =>
      apiFetch<{
        conversations: Array<{ id: number; title: string }>;
        activeConversationId: number | null;
        messages: AiMessageItem[];
      }>(`/api/ai/conversations${conversationId ? `?conversationId=${conversationId}` : ''}`),
  });

  const chatMutation = useMutation({
    mutationFn: (q: string) =>
      apiFetch<{
        conversationId: number;
        answer: string;
        sources: Array<{
          documentId: number;
          title: string;
          category: string;
          snippet: string;
          similarity: number;
        }>;
      }>('/api/ai/chat', {
        method: 'POST',
        body: JSON.stringify({
          question: q,
          conversationId: conversationId ?? convoData?.activeConversationId ?? null,
        }),
      }),
    onSuccess: (res) => {
      setConversationId(res.conversationId);
      setQuestion('');
      queryClient.invalidateQueries({ queryKey: ['ai-conversations'] });
    },
  });

  const deletePolicyMutation = useMutation({
    mutationFn: (id: number) =>
      apiFetch(`/api/policies/${id}`, { method: 'DELETE', body: JSON.stringify({}) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['policies'] }),
  });

  const handleUploadPolicy = async (file: File) => {
    setUploadStatus('Extracting text, chunking, and generating Gemini embeddings...');
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('title', policyTitle.trim() || file.name);
      fd.append('category', policyCategory);
      fd.append(
        'allowedRoles',
        JSON.stringify(
          restrictedToHr
            ? ['HR_MANAGER', 'SUPER_ADMIN']
            : ['EMPLOYEE', 'HR_MANAGER', 'SUPER_ADMIN'],
        ),
      );
      await apiFetch('/api/policies/upload', { method: 'POST', body: fd });
      setPolicyTitle('');
      setUploadStatus('Policy indexed into pgvector successfully.');
      queryClient.invalidateQueries({ queryKey: ['policies'] });
    } catch (err) {
      setUploadStatus(err instanceof Error ? err.message : 'Policy upload failed.');
    }
  };

  const quickPrompts = isPrivileged
    ? [
        'Summarize our Global Leave & PTO Policy for new hires.',
        'Draft an attendance policy reminder about grace periods.',
        'Provide a workforce and pending leave summary.',
      ]
    : [
        'What is the company leave policy and how many days are available?',
        'What are our standard working hours and grace window?',
        'What documents are needed for onboarding?',
      ];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      {/* Chat Interface */}
      <div className="lg:col-span-2 flex flex-col h-[700px] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div>
            <h3 className="font-display font-semibold text-base">
              Gemini RAG HR Policy Assistant
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Permission-filtered pgvector retrieval · Grounded answers with policy citations
            </p>
          </div>
          <button
            type="button"
            onClick={() => setConversationId(null)}
            className="text-xs px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            New Thread
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {(!convoData?.messages || convoData.messages.length === 0) && (
            <div className="space-y-4 py-6">
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Ask questions about company leave policies, attendance rules, onboarding checklists,
                or your personal balances. Every retrieval filters strictly by your{' '}
                <strong className="font-medium text-slate-700 dark:text-slate-200">
                  {session?.user.role}
                </strong>{' '}
                permissions.
              </p>
              <div className="flex flex-wrap gap-2">
                {quickPrompts.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => chatMutation.mutate(p)}
                    className="text-left text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
          )}

          {convoData?.messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[85%] rounded-xl px-4 py-3 text-sm whitespace-pre-wrap leading-relaxed ${
                  msg.role === 'user'
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-800/80 text-slate-900 dark:text-slate-100'
                }`}
              >
                {msg.content}
              </div>
              {msg.role === 'assistant' && msg.sourcesJson && msg.sourcesJson.length > 0 && (
                <div className="mt-2 max-w-[85%] space-y-1">
                  <div className="text-[11px] font-medium text-slate-500">
                    Retrieved Policy Sources
                  </div>
                  {msg.sourcesJson.map((src, i) => (
                    <div
                      key={`${msg.id}-${i}`}
                      className="text-xs p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60"
                    >
                      <span className="font-medium">{src.title}</span>
                      <span className="mx-1.5 text-slate-400">·</span>
                      <span className="font-mono text-[11px] text-blue-500">
                        {Math.round(src.similarity * 100)}% match
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}

          {chatMutation.isPending && (
            <div className="text-xs text-slate-500 font-mono">
              Searching pgvector index and generating grounded response...
            </div>
          )}
          {chatMutation.error && (
            <div className="p-3 rounded-lg border border-red-200 dark:border-red-900 text-xs text-red-600 dark:text-red-300">
              {(chatMutation.error as Error).message}
            </div>
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (question.trim()) chatMutation.mutate(question.trim());
          }}
          className="p-4 border-t border-slate-200 dark:border-slate-800 flex items-center gap-3"
        >
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask an HR policy or operations question..."
            className="flex-1 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40"
          />
          <button
            type="submit"
            disabled={chatMutation.isPending || !question.trim()}
            className="px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium flex items-center gap-2"
          >
            <Send className="w-4 h-4" />
            <span>Send</span>
          </button>
        </form>
      </div>

      {/* Authorized Policy Knowledge Base */}
      <div className="space-y-6">
        {isPrivileged && (
          <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] space-y-3 text-sm">
            <h3 className="font-display font-semibold text-base">Ingest HR Policy Document</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Upload PDF, DOCX, Markdown, or TXT policies. Text is chunked and embedded with Gemini
              into pgvector.
            </p>
            <input
              placeholder="Policy title (optional)"
              value={policyTitle}
              onChange={(e) => setPolicyTitle(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs"
            />
            <select
              value={policyCategory}
              onChange={(e) => setPolicyCategory(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs"
            >
              <option value="leave">Leave Policy</option>
              <option value="attendance">Attendance Policy</option>
              <option value="onboarding">Onboarding Policy</option>
              <option value="hr_operations">HR Operations</option>
              <option value="security">Security Policy</option>
            </select>
            <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={restrictedToHr}
                onChange={(e) => setRestrictedToHr(e.target.checked)}
              />
              <span>Restrict retrieval to HR Managers & Super Admins only</span>
            </label>
            <label className="cursor-pointer w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium flex items-center justify-center gap-2">
              <Upload className="w-4 h-4" />
              <span>Upload & Embed Policy</span>
              <input
                type="file"
                className="hidden"
                accept=".pdf,.docx,.txt,.md,.csv"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleUploadPolicy(f);
                }}
              />
            </label>
            {uploadStatus && (
              <div className="text-xs text-slate-500 dark:text-slate-400">{uploadStatus}</div>
            )}
          </div>
        )}

        <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1320] space-y-3">
          <div className="flex items-center gap-2 font-display font-semibold text-sm">
            <BookOpen className="w-4 h-4 text-blue-500" />
            <span>Authorized Policy Corpus</span>
          </div>
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {policiesData?.policies.map((doc) => (
              <div key={doc.id} className="py-3 space-y-1">
                <div className="flex items-start justify-between gap-2">
                  <div className="text-xs font-medium">{doc.title}</div>
                  {isPrivileged && (
                    <button
                      type="button"
                      onClick={() => deletePolicyMutation.mutate(doc.id)}
                      className="text-slate-400 hover:text-red-500"
                      aria-label={`Delete ${doc.title}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <div className="text-[11px] text-slate-500 font-mono">
                  {doc.category} · {doc.chunkCount} chunks · Roles: {doc.allowedRoles.join(', ')}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
