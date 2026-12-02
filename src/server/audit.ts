import { desc } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { auditEvents, notifications } from '../db/schema.ts';
import { sha256Hex } from './crypto.ts';

export interface AuditInput {
  requestId: string;
  organizationId?: number | null;
  userId?: number | null;
  userEmail?: string | null;
  action: string;
  resource: string;
  resourceId?: string | number | null;
  outcome: 'success' | 'denied' | 'error';
  sourceIp: string;
  networkIdentifier?: string | null;
  details?: Record<string, unknown>;
}

export async function recordAuditEvent(input: AuditInput): Promise<void> {
  try {
    const latest = await db
      .select({ integrityHash: auditEvents.integrityHash })
      .from(auditEvents)
      .orderBy(desc(auditEvents.id))
      .limit(1);

    const prevHash = latest[0]?.integrityHash ?? 'GENESIS';
    const timestamp = new Date().toISOString();
    const payload = JSON.stringify({
      prevHash,
      requestId: input.requestId,
      organizationId: input.organizationId ?? null,
      userId: input.userId ?? null,
      action: input.action,
      resource: input.resource,
      resourceId: input.resourceId ? String(input.resourceId) : null,
      outcome: input.outcome,
      sourceIp: input.sourceIp,
      timestamp,
    });

    const integrityHash = sha256Hex(payload);

    await db.insert(auditEvents).values({
      organizationId: input.organizationId ?? null,
      requestId: input.requestId,
      userId: input.userId ?? null,
      userEmail: input.userEmail ?? null,
      action: input.action,
      resource: input.resource,
      resourceId: input.resourceId ? String(input.resourceId) : null,
      outcome: input.outcome,
      sourceIp: input.sourceIp,
      networkIdentifier: input.networkIdentifier ?? null,
      detailsJson: input.details ?? null,
      integrityHash,
    });
  } catch (err) {
    console.error('Failed to record audit event:', err);
  }
}

export async function createNotification(params: {
  organizationId?: number | null;
  userId: number;
  title: string;
  message: string;
  category: 'leave' | 'attendance' | 'onboarding' | 'security' | 'announcement';
  linkModule?: string;
}): Promise<void> {
  try {
    await db.insert(notifications).values({
      organizationId: params.organizationId ?? null,
      userId: params.userId,
      title: params.title,
      message: params.message,
      category: params.category,
      linkModule: params.linkModule ?? null,
    });
  } catch (err) {
    console.error('Failed to create notification:', err);
  }
}
