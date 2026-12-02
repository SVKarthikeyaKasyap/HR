import crypto from 'crypto';
import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import multer from 'multer';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  aiConversations,
  aiMessages,
  attendanceRecords,
  employees,
  hrPolicyDocuments,
  leaveBalances,
  leaveRequests,
  leaveTypes,
  onboardingTasks,
  policyChunks,
} from '../../db/schema.ts';
import {
  chunkText,
  embedText,
  extractDocumentText,
  generateRagAnswer,
  searchPolicyChunksPgVector,
} from '../ai.ts';
import { recordAuditEvent } from '../audit.ts';
import { type AppRequest, rateLimit, requireAuthAndPolicy } from '../middleware.ts';

export const aiRouter = Router();

const policyUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

aiRouter.get(
  '/policies',
  requireAuthAndPolicy({ module: 'ai_assistant' }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    const allDocs = await db
      .select()
      .from(hrPolicyDocuments)
      .where(eq(hrPolicyDocuments.organizationId, ctx.organizationId!))
      .orderBy(desc(hrPolicyDocuments.createdAt));

    const authorizedDocs = allDocs.filter((d) => d.allowedRoles.includes(ctx.user.role));
    res.json({ policies: authorizedDocs });
  },
);

aiRouter.post(
  '/policies/upload',
  rateLimit(10, 60_000, 'policy_upload'),
  requireAuthAndPolicy({ module: 'ai_assistant', allowedRoles: ['SUPER_ADMIN', 'HR_MANAGER'], isWrite: true }),
  policyUpload.single('file'),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    if (!req.file) return res.status(400).json({ error: 'Policy document file is required.' });

    const title = typeof req.body.title === 'string' && req.body.title.trim() ? req.body.title.trim() : req.file.originalname;
    const category = typeof req.body.category === 'string' ? req.body.category : 'hr_operations';
    let allowedRoles: string[] = ['EMPLOYEE', 'HR_MANAGER', 'SUPER_ADMIN'];
    if (typeof req.body.allowedRoles === 'string') {
      try {
        const parsedRoles = JSON.parse(req.body.allowedRoles);
        if (Array.isArray(parsedRoles) && parsedRoles.length > 0) {
          allowedRoles = parsedRoles.filter((r) =>
            ['EMPLOYEE', 'HR_MANAGER', 'SUPER_ADMIN'].includes(String(r)),
          );
        }
      } catch {
        // Keep default
      }
    }

    try {
      const extractedText = await extractDocumentText({
        buffer: req.file.buffer,
        mimeType: req.file.mimetype,
        fileName: req.file.originalname,
      });

      if (!extractedText || extractedText.trim().length < 20) {
        return res.status(400).json({ error: 'Could not extract sufficient text from policy document.' });
      }

      const chunks = chunkText(extractedText);
      const embeddings: number[][] = [];
      for (const ch of chunks) {
        embeddings.push(await embedText(ch));
      }

      const doc = await db.transaction(async (tx) => {
        const [insertedDoc] = await tx
          .insert(hrPolicyDocuments)
          .values({
            organizationId: ctx.organizationId!,
            title,
            category,
            fileName: req.file!.originalname,
            mimeType: req.file!.mimetype,
            fileSize: req.file!.size,
            allowedRoles,
            isActive: true,
            uploadedByUserId: ctx.user.id,
            summary: extractedText.slice(0, 220).replace(/\s+/g, ' ').trim() + '...',
            chunkCount: chunks.length,
          })
          .returning();

        for (let i = 0; i < chunks.length; i++) {
          await tx.insert(policyChunks).values({
            documentId: insertedDoc.id,
            chunkIndex: i,
            content: chunks[i],
            embedding: embeddings[i],
          });
        }
        return insertedDoc;
      });

      await recordAuditEvent({
        requestId: req.requestId || crypto.randomUUID(),
        organizationId: ctx.organizationId,
        userId: ctx.user.id,
        userEmail: ctx.user.email,
        action: 'HR_POLICY_INGESTED',
        resource: 'hr_policy_documents',
        resourceId: doc.id,
        outcome: 'success',
        sourceIp: ctx.sourceIp,
        networkIdentifier: ctx.networkIdentifier,
        details: { title, chunks: chunks.length, allowedRoles },
      });

      res.status(201).json({ policy: doc });
    } catch (err: unknown) {
      console.error('Policy ingestion failed:', err);
      const msg = err instanceof Error ? err.message : 'Policy ingestion failed.';
      res.status(500).json({ error: msg });
    }
  },
);

aiRouter.delete(
  '/policies/:id',
  requireAuthAndPolicy({ module: 'ai_assistant', allowedRoles: ['SUPER_ADMIN', 'HR_MANAGER'], isWrite: true }),
  async (req: AppRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid policy ID.' });
    const ctx = req.authContext!;

    const [deleted] = await db
      .delete(hrPolicyDocuments)
      .where(
        and(
          eq(hrPolicyDocuments.id, id),
          eq(hrPolicyDocuments.organizationId, ctx.organizationId!),
        ),
      )
      .returning();
    if (!deleted) return res.status(404).json({ error: 'Policy document not found.' });

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'HR_POLICY_DELETED',
      resource: 'hr_policy_documents',
      resourceId: id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
    });

    res.json({ deleted: true });
  },
);

aiRouter.get(
  '/ai/conversations',
  requireAuthAndPolicy({ module: 'ai_assistant' }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    const convos = await db
      .select()
      .from(aiConversations)
      .where(
        and(
          eq(aiConversations.organizationId, ctx.organizationId!),
          eq(aiConversations.userId, ctx.user.id),
        ),
      )
      .orderBy(desc(aiConversations.updatedAt))
      .limit(20);

    const activeId = req.query.conversationId
      ? Number(req.query.conversationId)
      : convos[0]?.id ?? null;

    let messages: Array<typeof aiMessages.$inferSelect> = [];
    if (activeId && convos.some((c) => c.id === activeId)) {
      messages = await db
        .select()
        .from(aiMessages)
        .where(eq(aiMessages.conversationId, activeId))
        .orderBy(aiMessages.id);
    }

    res.json({ conversations: convos, activeConversationId: activeId, messages });
  },
);

aiRouter.post(
  '/ai/chat',
  rateLimit(20, 60_000, 'ai_chat'),
  requireAuthAndPolicy({ module: 'ai_assistant', isWrite: true }),
  async (req: AppRequest, res) => {
    const schema = z.object({
      question: z.string().min(2).max(2000),
      conversationId: z.number().int().positive().nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Valid question is required.' });

    const ctx = req.authContext!;
    const { question } = parsed.data;

    try {
      // 1. Ensure conversation ownership within active organization
      let convoId = parsed.data.conversationId ?? null;
      if (convoId) {
        const [owned] = await db
          .select()
          .from(aiConversations)
          .where(
            and(
              eq(aiConversations.id, convoId),
              eq(aiConversations.organizationId, ctx.organizationId!),
            ),
          )
          .limit(1);
        if (!owned || owned.userId !== ctx.user.id) {
          convoId = null;
        }
      }
      if (!convoId) {
        const [createdConvo] = await db
          .insert(aiConversations)
          .values({
            organizationId: ctx.organizationId!,
            userId: ctx.user.id,
            title: question.slice(0, 64),
          })
          .returning();
        convoId = createdConvo.id;
      }

      const priorMsgs = await db
        .select()
        .from(aiMessages)
        .where(eq(aiMessages.conversationId, convoId))
        .orderBy(aiMessages.id);

      // 2. Embed query and perform org + role filtered pgvector retrieval
      const queryEmbedding = await embedText(question);
      const retrievedChunks = await searchPolicyChunksPgVector({
        organizationId: ctx.organizationId!,
        queryEmbedding,
        userRole: ctx.user.role,
        limit: 5,
      });

      // 3. Build strictly authorized context summary based on role & active org
      let authorizedContextSummary = `Organization: ${ctx.organization!.name} (${ctx.organization!.code}). User: ${ctx.user.displayName} (${ctx.user.role}).`;
      if (ctx.employeeId) {
        const lts = await db
          .select()
          .from(leaveTypes)
          .where(eq(leaveTypes.organizationId, ctx.organizationId!));
        const ltMap = new Map(lts.map((t) => [t.id, t.name]));
        const ownBalances = await db
          .select()
          .from(leaveBalances)
          .where(eq(leaveBalances.employeeId, ctx.employeeId));
        const ownAttendance = await db
          .select()
          .from(attendanceRecords)
          .where(eq(attendanceRecords.employeeId, ctx.employeeId))
          .orderBy(desc(attendanceRecords.workDate))
          .limit(5);
        const ownTasks = await db
          .select()
          .from(onboardingTasks)
          .where(eq(onboardingTasks.employeeId, ctx.employeeId));

        const balSummary = ownBalances
          .map(
            (b) =>
              `${ltMap.get(b.leaveTypeId) || 'Leave'}: ${b.allocatedDays - b.usedDays - b.pendingDays} remaining (${b.usedDays} used, ${b.pendingDays} pending out of ${b.allocatedDays})`,
          )
          .join('; ');

        authorizedContextSummary += `\nOwn Leave Balances: ${balSummary || 'None allocated yet'}.`;
        authorizedContextSummary += `\nOwn Recent Attendance Records: ${ownAttendance.length} logged; latest date ${ownAttendance[0]?.workDate ?? 'none'} (${ownAttendance[0]?.status ?? 'n/a'}).`;
        authorizedContextSummary += `\nOwn Pending Onboarding Tasks: ${ownTasks.filter((t) => t.status !== 'completed' && t.status !== 'verified').length}.`;
      }

      if (ctx.user.role === 'HR_MANAGER' || ctx.user.role === 'SUPER_ADMIN') {
        const allEmps = await db
          .select()
          .from(employees)
          .where(eq(employees.organizationId, ctx.organizationId!));
        const pendingLeaves = await db
          .select()
          .from(leaveRequests)
          .where(
            and(
              eq(leaveRequests.organizationId, ctx.organizationId!),
              eq(leaveRequests.status, 'pending'),
            ),
          );
        const allTasks = await db
          .select()
          .from(onboardingTasks)
          .where(eq(onboardingTasks.organizationId, ctx.organizationId!));
        const completedTasks = allTasks.filter(
          (t) => t.status === 'completed' || t.status === 'verified',
        ).length;

        authorizedContextSummary += `\nAggregated Workforce Stats (Authorized for ${ctx.user.role}): Total employees=${allEmps.length}, Active=${allEmps.filter((e) => e.employmentStatus === 'active').length}, Pending leave approvals=${pendingLeaves.length}, Onboarding task completion=${allTasks.length > 0 ? Math.round((completedTasks / allTasks.length) * 100) : 100}%.`;
      }

      // 4. Generate grounded Gemini response
      const answer = await generateRagAnswer({
        question,
        userRole: ctx.user.role,
        userDisplayName: ctx.user.displayName,
        retrievedChunks,
        authorizedContextSummary,
        conversationHistory: priorMsgs.map((m) => ({
          role: m.role as 'user' | 'assistant',
          content: m.content,
        })),
      });

      const sources = retrievedChunks.map((c) => ({
        documentId: c.documentId,
        title: c.title,
        category: c.category,
        snippet: c.content.slice(0, 180) + (c.content.length > 180 ? '...' : ''),
        similarity: c.similarity,
      }));

      await db.transaction(async (tx) => {
        await tx.insert(aiMessages).values({
          conversationId: convoId!,
          role: 'user',
          content: question,
        });
        await tx.insert(aiMessages).values({
          conversationId: convoId!,
          role: 'assistant',
          content: answer,
          sourcesJson: sources,
        });
        await tx
          .update(aiConversations)
          .set({ updatedAt: new Date() })
          .where(eq(aiConversations.id, convoId!));
      });

      await recordAuditEvent({
        requestId: req.requestId || crypto.randomUUID(),
        organizationId: ctx.organizationId,
        userId: ctx.user.id,
        userEmail: ctx.user.email,
        action: 'AI_ASSISTANT_QUERY',
        resource: 'ai_conversations',
        resourceId: convoId,
        outcome: 'success',
        sourceIp: ctx.sourceIp,
        details: { retrievedChunkCount: retrievedChunks.length },
      });

      res.json({
        conversationId: convoId,
        answer,
        sources,
      });
    } catch (err: unknown) {
      console.error('AI RAG chat error:', err);
      const msg =
        err instanceof Error
          ? err.message
          : 'AI Assistant could not complete the request. Verify GEMINI_API_KEY configuration.';
      res.status(500).json({ error: msg });
    }
  },
);
