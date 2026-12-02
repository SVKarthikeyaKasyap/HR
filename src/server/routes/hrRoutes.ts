import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import multer from 'multer';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  attendanceCorrections,
  attendanceRecords,
  attendanceShifts,
  departments,
  designations,
  employeeDocuments,
  employeeProfileHistory,
  employees,
  holidays,
  leaveApprovals,
  leaveBalances,
  leaveRequests,
  leaveTypes,
  onboardingTasks,
  onboardingTemplates,
  organizationInvitations,
  organizationMemberships,
  users,
} from '../../db/schema.ts';
import { createNotification, recordAuditEvent } from '../audit.ts';
import { decryptField, encryptField } from '../crypto.ts';
import { type AppRequest, requireAuthAndPolicy } from '../middleware.ts';

export const hrRouter = Router();

const UPLOADS_ROOT = path.resolve(process.cwd(), 'private_uploads');
if (!fs.existsSync(UPLOADS_ROOT)) {
  fs.mkdirSync(UPLOADS_ROOT, { recursive: true });
}

const docUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
});

function formatTimeInTimezone(
  date: Date,
  timeZone: string,
): { dateStr: string; timeStr: string; minutesSinceMidnight: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  const dateStr = `${get('year')}-${get('month')}-${get('day')}`;
  const hour = Number(get('hour')) % 24;
  const minute = Number(get('minute'));
  return {
    dateStr,
    timeStr: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    minutesSinceMidnight: hour * 60 + minute,
  };
}

function parseHHMM(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

// ==========================================
// MODULE 1: EMPLOYEE MANAGEMENT
// ==========================================
hrRouter.get(
  '/departments',
  requireAuthAndPolicy({ module: 'employees' }),
  async (req: AppRequest, res) => {
    const orgId = req.authContext!.organizationId!;
    const depts = await db
      .select()
      .from(departments)
      .where(eq(departments.organizationId, orgId))
      .orderBy(departments.name);
    const desigs = await db
      .select()
      .from(designations)
      .where(eq(designations.organizationId, orgId))
      .orderBy(designations.title);
    res.json({ departments: depts, designations: desigs });
  },
);

hrRouter.post(
  '/departments',
  requireAuthAndPolicy({ module: 'employees', allowedRoles: ['SUPER_ADMIN', 'HR_MANAGER'], isWrite: true }),
  async (req: AppRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(80),
      code: z.string().min(2).max(16),
      description: z.string().max(240).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid department fields.' });

    const ctx = req.authContext!;
    const [created] = await db
      .insert(departments)
      .values({
        organizationId: ctx.organizationId!,
        name: parsed.data.name,
        code: parsed.data.code.toUpperCase(),
        description: parsed.data.description || null,
      })
      .returning();

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'DEPARTMENT_CREATED',
      resource: 'departments',
      resourceId: created.id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
    });

    res.status(201).json({ department: created });
  },
);

hrRouter.get(
  '/employees',
  requireAuthAndPolicy({ module: 'employees' }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    const orgId = ctx.organizationId!;
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const deptFilter = req.query.departmentId ? Number(req.query.departmentId) : null;
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : '';
    const sortBy = typeof req.query.sort === 'string' ? req.query.sort : 'employeeCode';
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(req.query.pageSize) || 20));

    const allEmps = await db.select().from(employees).where(eq(employees.organizationId, orgId));
    const allDepts = await db.select().from(departments).where(eq(departments.organizationId, orgId));
    const allDesigs = await db.select().from(designations).where(eq(designations.organizationId, orgId));

    const deptMap = new Map(allDepts.map((d) => [d.id, d.name]));
    const desigMap = new Map(allDesigs.map((d) => [d.id, d.title]));
    const empNameMap = new Map(allEmps.map((e) => [e.id, `${e.firstName} ${e.lastName}`]));

    const isPrivileged = ctx.user.role === 'SUPER_ADMIN' || ctx.user.role === 'HR_MANAGER';
    const maskSensitiveOnUnregistered = ctx.networkProfileCode === 'UNREGISTERED_VIEW_ONLY';

    let visible = allEmps.map((e) => {
      const canSeeSalary =
        !maskSensitiveOnUnregistered &&
        (isPrivileged || e.userId === ctx.user.id || e.id === ctx.employeeId);
      const canSeePrivateContact =
        !maskSensitiveOnUnregistered && (isPrivileged || e.id === ctx.employeeId);
      return {
        id: e.id,
        userId: e.userId,
        employeeCode: e.employeeCode,
        firstName: e.firstName,
        lastName: e.lastName,
        email: e.email,
        phone: canSeePrivateContact ? e.phone : 'Restricted',
        departmentId: e.departmentId,
        departmentName: e.departmentId ? deptMap.get(e.departmentId) || 'Unassigned' : 'Unassigned',
        designationId: e.designationId,
        designationTitle: e.designationId ? desigMap.get(e.designationId) || 'Member' : 'Member',
        managerId: e.managerId,
        managerName: e.managerId ? empNameMap.get(e.managerId) || null : null,
        employmentStatus: e.employmentStatus,
        joiningDate: e.joiningDate,
        location: e.location,
        workTimezone: e.workTimezone,
        avatarUrl: e.avatarUrl,
        salaryAmount: canSeeSalary ? decryptField(e.salaryEncrypted) : null,
        salaryCurrency: canSeeSalary ? e.salaryCurrency : null,
        emergencyContactName: canSeePrivateContact ? e.emergencyContactName : 'Restricted',
        emergencyContactPhone: canSeePrivateContact ? e.emergencyContactPhone : 'Restricted',
        emergencyContactRelation: canSeePrivateContact ? e.emergencyContactRelation : 'Restricted',
        isDemo: e.isDemo,
        createdAt: e.createdAt,
      };
    });

    if (search) {
      visible = visible.filter(
        (e) =>
          `${e.firstName} ${e.lastName}`.toLowerCase().includes(search) ||
          e.employeeCode.toLowerCase().includes(search) ||
          e.email.toLowerCase().includes(search) ||
          e.departmentName.toLowerCase().includes(search) ||
          e.designationTitle.toLowerCase().includes(search),
      );
    }
    if (deptFilter) {
      visible = visible.filter((e) => e.departmentId === deptFilter);
    }
    if (statusFilter) {
      visible = visible.filter((e) => e.employmentStatus === statusFilter);
    }

    visible.sort((a, b) => {
      if (sortBy === 'name') return `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`);
      if (sortBy === 'joiningDate') return b.joiningDate.localeCompare(a.joiningDate);
      return a.employeeCode.localeCompare(b.employeeCode);
    });

    const total = visible.length;
    const paged = visible.slice((page - 1) * pageSize, page * pageSize);

    res.json({ employees: paged, total, page, pageSize });
  },
);

hrRouter.get(
  '/employees/:id',
  requireAuthAndPolicy({ module: 'employees' }),
  async (req: AppRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid employee ID.' });
    const ctx = req.authContext!;

    const [emp] = await db
      .select()
      .from(employees)
      .where(and(eq(employees.id, id), eq(employees.organizationId, ctx.organizationId!)))
      .limit(1);
    if (!emp) return res.status(404).json({ error: 'Employee not found.' });

    const isPrivileged = ctx.user.role === 'SUPER_ADMIN' || ctx.user.role === 'HR_MANAGER';
    const isSelf = emp.userId === ctx.user.id || emp.id === ctx.employeeId;

    if (!isPrivileged && !isSelf) {
      return res.status(403).json({ error: 'Access denied to confidential employee profile.' });
    }

    const history = await db
      .select()
      .from(employeeProfileHistory)
      .where(eq(employeeProfileHistory.employeeId, id))
      .orderBy(desc(employeeProfileHistory.changedAt));

    const docs = await db
      .select()
      .from(employeeDocuments)
      .where(eq(employeeDocuments.employeeId, id))
      .orderBy(desc(employeeDocuments.uploadedAt));

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'EMPLOYEE_SENSITIVE_PROFILE_VIEWED',
      resource: 'employees',
      resourceId: id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
      networkIdentifier: ctx.networkIdentifier,
    });

    const maskSensitiveOnUnregistered = ctx.networkProfileCode === 'UNREGISTERED_VIEW_ONLY';
    res.json({
      employee: {
        ...emp,
        salaryAmount: maskSensitiveOnUnregistered ? null : decryptField(emp.salaryEncrypted),
        salaryCurrency: maskSensitiveOnUnregistered ? null : emp.salaryCurrency,
      },
      history,
      documents: maskSensitiveOnUnregistered ? [] : docs,
    });
  },
);

const createEmployeeSchema = z.object({
  firstName: z.string().min(1).max(60),
  lastName: z.string().min(1).max(60),
  email: z.string().email(),
  phone: z.string().min(5).max(40),
  emergencyContactName: z.string().min(2).max(80),
  emergencyContactPhone: z.string().min(5).max(40),
  emergencyContactRelation: z.string().min(2).max(40),
  departmentId: z.number().int().positive().nullable().optional(),
  designationId: z.number().int().positive().nullable().optional(),
  managerId: z.number().int().positive().nullable().optional(),
  employmentStatus: z.enum(['active', 'probation', 'on_leave', 'deactivated']).default('active'),
  joiningDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  location: z.string().min(2).max(100),
  workTimezone: z.string().min(3).max(80).default('America/Los_Angeles'),
  salaryAmount: z.string().regex(/^\d+(\.\d{1,2})?$/),
  salaryCurrency: z.string().length(3).default('USD'),
  assignOnboarding: z.boolean().default(true),
});

hrRouter.post(
  '/employees',
  requireAuthAndPolicy({ module: 'employees', allowedRoles: ['SUPER_ADMIN', 'HR_MANAGER'], isWrite: true }),
  async (req: AppRequest, res) => {
    const parsed = createEmployeeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid employee payload.', details: parsed.error.flatten() });
    }
    const ctx = req.authContext!;
    const orgId = ctx.organizationId!;
    const data = parsed.data;
    const lowerEmail = data.email.trim().toLowerCase();

    try {
      const created = await db.transaction(async (tx) => {
        const existingCount = await tx
          .select({ id: employees.id })
          .from(employees)
          .where(eq(employees.organizationId, orgId));
        const code = `EMP-${1001 + existingCount.length + Math.floor(Math.random() * 50)}`;

        const [linkedUser] = await tx
          .select()
          .from(users)
          .where(eq(users.email, lowerEmail))
          .limit(1);

        const [emp] = await tx
          .insert(employees)
          .values({
            organizationId: orgId,
            userId: linkedUser?.id ?? null,
            employeeCode: code,
            firstName: data.firstName,
            lastName: data.lastName,
            email: lowerEmail,
            phone: data.phone,
            emergencyContactName: data.emergencyContactName,
            emergencyContactPhone: data.emergencyContactPhone,
            emergencyContactRelation: data.emergencyContactRelation,
            departmentId: data.departmentId ?? null,
            designationId: data.designationId ?? null,
            managerId: data.managerId ?? null,
            employmentStatus: data.employmentStatus,
            joiningDate: data.joiningDate,
            location: data.location,
            workTimezone: data.workTimezone,
            salaryEncrypted: encryptField(data.salaryAmount),
            salaryCurrency: data.salaryCurrency.toUpperCase(),
            isDemo: false,
          })
          .returning();

        // Grant EMPLOYEE organization membership or pending invite if not yet a member
        if (linkedUser) {
          await tx
            .insert(organizationMemberships)
            .values({
              organizationId: orgId,
              userId: linkedUser.id,
              role: 'EMPLOYEE',
              isActive: true,
            })
            .onConflictDoNothing();
        } else {
          await tx
            .insert(organizationInvitations)
            .values({
              organizationId: orgId,
              email: lowerEmail,
              role: 'EMPLOYEE',
              invitedByUserId: ctx.user.id,
            })
            .onConflictDoNothing();
        }

        // Initialize annual leave balances
        const lts = await tx
          .select()
          .from(leaveTypes)
          .where(and(eq(leaveTypes.organizationId, orgId), eq(leaveTypes.isActive, true)));
        const year = new Date().getFullYear();
        for (const lt of lts) {
          await tx.insert(leaveBalances).values({
            employeeId: emp.id,
            leaveTypeId: lt.id,
            year,
            allocatedDays: lt.annualAllowance,
            usedDays: 0,
            pendingDays: 0,
          });
        }

        // Assign standard onboarding template if requested
        if (data.assignOnboarding) {
          const [tmpl] = await tx
            .select()
            .from(onboardingTemplates)
            .where(eq(onboardingTemplates.organizationId, orgId))
            .limit(1);
          if (tmpl) {
            for (const td of tmpl.tasksJson) {
              const due = new Date();
              due.setDate(due.getDate() + td.dueOffsetDays);
              await tx.insert(onboardingTasks).values({
                organizationId: orgId,
                employeeId: emp.id,
                templateId: tmpl.id,
                title: td.title,
                description: td.description,
                category: td.category,
                assignedToRole: td.assignedToRole,
                dueDate: due.toISOString().slice(0, 10),
                status: 'pending',
                requiresDocument: td.requiresDocument,
              });
            }
          }
        }

        return emp;
      });

      await recordAuditEvent({
        requestId: req.requestId || crypto.randomUUID(),
        organizationId: orgId,
        userId: ctx.user.id,
        userEmail: ctx.user.email,
        action: 'EMPLOYEE_REGISTERED',
        resource: 'employees',
        resourceId: created.id,
        outcome: 'success',
        sourceIp: ctx.sourceIp,
        networkIdentifier: ctx.networkIdentifier,
        details: { employeeCode: created.employeeCode },
      });

      res.status(201).json({ employee: created });
    } catch (err) {
      console.error('Employee registration failed:', err);
      res.status(400).json({ error: 'Failed to register employee. Email may already exist in this organization.' });
    }
  },
);

hrRouter.patch(
  '/employees/:id',
  requireAuthAndPolicy({ module: 'employees', allowedRoles: ['SUPER_ADMIN', 'HR_MANAGER'], isWrite: true }),
  async (req: AppRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid employee ID.' });

    const schema = z.object({
      phone: z.string().min(5).max(40).optional(),
      location: z.string().min(2).max(100).optional(),
      employmentStatus: z.enum(['active', 'probation', 'on_leave', 'deactivated']).optional(),
      departmentId: z.number().int().positive().nullable().optional(),
      designationId: z.number().int().positive().nullable().optional(),
      managerId: z.number().int().positive().nullable().optional(),
      salaryAmount: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid update payload.' });

    const ctx = req.authContext!;
    const [existing] = await db
      .select()
      .from(employees)
      .where(and(eq(employees.id, id), eq(employees.organizationId, ctx.organizationId!)))
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'Employee not found.' });

    const updates: Record<string, unknown> = { updatedAt: new Date() };
    const historyEntries: Array<{ fieldName: string; previousValue: string; newValue: string }> = [];

    if (parsed.data.phone && parsed.data.phone !== existing.phone) {
      updates.phone = parsed.data.phone;
      historyEntries.push({ fieldName: 'phone', previousValue: existing.phone, newValue: parsed.data.phone });
    }
    if (parsed.data.location && parsed.data.location !== existing.location) {
      updates.location = parsed.data.location;
      historyEntries.push({ fieldName: 'location', previousValue: existing.location, newValue: parsed.data.location });
    }
    if (parsed.data.employmentStatus && parsed.data.employmentStatus !== existing.employmentStatus) {
      updates.employmentStatus = parsed.data.employmentStatus;
      historyEntries.push({
        fieldName: 'employmentStatus',
        previousValue: existing.employmentStatus,
        newValue: parsed.data.employmentStatus,
      });
    }
    if (parsed.data.departmentId !== undefined && parsed.data.departmentId !== existing.departmentId) {
      updates.departmentId = parsed.data.departmentId;
      historyEntries.push({
        fieldName: 'departmentId',
        previousValue: String(existing.departmentId ?? ''),
        newValue: String(parsed.data.departmentId ?? ''),
      });
    }
    if (parsed.data.designationId !== undefined && parsed.data.designationId !== existing.designationId) {
      updates.designationId = parsed.data.designationId;
      historyEntries.push({
        fieldName: 'designationId',
        previousValue: String(existing.designationId ?? ''),
        newValue: String(parsed.data.designationId ?? ''),
      });
    }
    if (parsed.data.managerId !== undefined && parsed.data.managerId !== existing.managerId) {
      updates.managerId = parsed.data.managerId;
      historyEntries.push({
        fieldName: 'managerId',
        previousValue: String(existing.managerId ?? ''),
        newValue: String(parsed.data.managerId ?? ''),
      });
    }
    if (parsed.data.salaryAmount) {
      updates.salaryEncrypted = encryptField(parsed.data.salaryAmount);
      historyEntries.push({
        fieldName: 'salary',
        previousValue: '[REDACTED]',
        newValue: '[UPDATED_ENCRYPTED]',
      });
    }

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx.update(employees).set(updates).where(eq(employees.id, id)).returning();
      for (const h of historyEntries) {
        await tx.insert(employeeProfileHistory).values({
          employeeId: id,
          changedByUserId: ctx.user.id,
          fieldName: h.fieldName,
          previousValue: h.previousValue,
          newValue: h.newValue,
        });
      }
      return row;
    });

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'EMPLOYEE_PROFILE_UPDATED',
      resource: 'employees',
      resourceId: id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
      networkIdentifier: ctx.networkIdentifier,
      details: { changedFields: historyEntries.map((h) => h.fieldName) },
    });

    res.json({ employee: updated });
  },
);

hrRouter.post(
  '/employees/:id/documents',
  requireAuthAndPolicy({ module: 'employees', isWrite: true }),
  docUpload.single('file'),
  async (req: AppRequest, res) => {
    const id = Number(req.params.id);
    const ctx = req.authContext!;
    const [targetEmp] = await db
      .select()
      .from(employees)
      .where(and(eq(employees.id, id), eq(employees.organizationId, ctx.organizationId!)))
      .limit(1);
    if (!targetEmp) return res.status(404).json({ error: 'Employee not found.' });

    const isPrivileged = ctx.user.role === 'SUPER_ADMIN' || ctx.user.role === 'HR_MANAGER';
    if (!isPrivileged && id !== ctx.employeeId) {
      return res.status(403).json({ error: 'Not authorized to upload documents for another employee.' });
    }
    if (!req.file) return res.status(400).json({ error: 'File upload is required.' });

    const allowedExts = ['.pdf', '.docx', '.png', '.jpg', '.jpeg', '.txt'];
    const ext = path.extname(req.file.originalname).toLowerCase();
    if (!allowedExts.includes(ext)) {
      return res.status(400).json({ error: 'Unsupported document extension.' });
    }

    const sampleText = req.file.buffer.slice(0, 4096).toString('utf8');
    if (sampleText.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE') || /<script[\s>]/i.test(sampleText)) {
      return res.status(400).json({ error: 'Document rejected by security malware scan.' });
    }

    const storageKey = `${id}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}${ext}`;
    const resolvedTarget = path.resolve(UPLOADS_ROOT, storageKey);
    if (!resolvedTarget.startsWith(UPLOADS_ROOT + path.sep)) {
      return res.status(400).json({ error: 'Invalid file destination.' });
    }
    fs.writeFileSync(resolvedTarget, req.file.buffer);

    const title = typeof req.body.title === 'string' && req.body.title.trim() ? req.body.title.trim() : req.file.originalname;
    const category = typeof req.body.category === 'string' ? req.body.category : 'identity';

    const [doc] = await db
      .insert(employeeDocuments)
      .values({
        employeeId: id,
        title,
        category,
        fileName: req.file.originalname,
        mimeType: req.file.mimetype,
        fileSize: req.file.size,
        storageKey,
        scanStatus: 'clean',
        verified: false,
      })
      .returning();

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'EMPLOYEE_DOCUMENT_UPLOADED',
      resource: 'employee_documents',
      resourceId: doc.id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
    });

    res.status(201).json({ document: doc });
  },
);

hrRouter.patch(
  '/employees/:id/documents/:docId/verify',
  requireAuthAndPolicy({ module: 'employees', allowedRoles: ['SUPER_ADMIN', 'HR_MANAGER'], isWrite: true }),
  async (req: AppRequest, res) => {
    const id = Number(req.params.id);
    const docId = Number(req.params.docId);
    const ctx = req.authContext!;
    const [targetEmp] = await db
      .select()
      .from(employees)
      .where(and(eq(employees.id, id), eq(employees.organizationId, ctx.organizationId!)))
      .limit(1);
    if (!targetEmp) return res.status(404).json({ error: 'Employee not found.' });

    const [updated] = await db
      .update(employeeDocuments)
      .set({ verified: true, verifiedByUserId: ctx.user.id, verifiedAt: new Date() })
      .where(and(eq(employeeDocuments.id, docId), eq(employeeDocuments.employeeId, id)))
      .returning();

    if (!updated) return res.status(404).json({ error: 'Document not found.' });

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'EMPLOYEE_DOCUMENT_VERIFIED',
      resource: 'employee_documents',
      resourceId: docId,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
    });

    res.json({ document: updated });
  },
);

// ==========================================
// MODULE 2: ATTENDANCE MANAGEMENT
// ==========================================
hrRouter.get(
  '/attendance',
  requireAuthAndPolicy({ module: 'attendance' }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    const orgId = ctx.organizationId!;
    const isPrivileged = ctx.user.role === 'SUPER_ADMIN' || ctx.user.role === 'HR_MANAGER';

    const allEmps = await db.select().from(employees).where(eq(employees.organizationId, orgId));
    const empMap = new Map(allEmps.map((e) => [e.id, `${e.firstName} ${e.lastName} (${e.employeeCode})`]));

    const records = isPrivileged
      ? await db
          .select()
          .from(attendanceRecords)
          .where(eq(attendanceRecords.organizationId, orgId))
          .orderBy(desc(attendanceRecords.workDate))
      : ctx.employeeId
        ? await db
            .select()
            .from(attendanceRecords)
            .where(
              and(
                eq(attendanceRecords.organizationId, orgId),
                eq(attendanceRecords.employeeId, ctx.employeeId),
              ),
            )
            .orderBy(desc(attendanceRecords.workDate))
        : [];

    const corrections = isPrivileged
      ? await db
          .select()
          .from(attendanceCorrections)
          .where(eq(attendanceCorrections.organizationId, orgId))
          .orderBy(desc(attendanceCorrections.createdAt))
      : ctx.employeeId
        ? await db
            .select()
            .from(attendanceCorrections)
            .where(
              and(
                eq(attendanceCorrections.organizationId, orgId),
                eq(attendanceCorrections.employeeId, ctx.employeeId),
              ),
            )
            .orderBy(desc(attendanceCorrections.createdAt))
        : [];

    const shifts = await db
      .select()
      .from(attendanceShifts)
      .where(eq(attendanceShifts.organizationId, orgId));
    const holidayList = await db
      .select()
      .from(holidays)
      .where(eq(holidays.organizationId, orgId))
      .orderBy(holidays.holidayDate);

    res.json({
      records: records.map((r) => ({ ...r, employeeName: empMap.get(r.employeeId) || 'Unknown' })),
      corrections: corrections.map((c) => ({ ...c, employeeName: empMap.get(c.employeeId) || 'Unknown' })),
      shifts,
      holidays: holidayList,
      timezone: ctx.organization?.timezone || 'America/Los_Angeles',
    });
  },
);

hrRouter.post(
  '/attendance/check-in',
  requireAuthAndPolicy({ module: 'attendance', isWrite: true }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    const orgId = ctx.organizationId!;
    const targetEmpId =
      req.body?.employeeId && (ctx.user.role === 'SUPER_ADMIN' || ctx.user.role === 'HR_MANAGER')
        ? Number(req.body.employeeId)
        : ctx.employeeId;

    if (!targetEmpId) {
      return res.status(400).json({ error: 'No employee profile linked to your account yet.' });
    }
    const [targetEmp] = await db
      .select()
      .from(employees)
      .where(and(eq(employees.id, targetEmpId), eq(employees.organizationId, orgId)))
      .limit(1);
    if (!targetEmp) return res.status(404).json({ error: 'Employee not found in this organization.' });

    const org = ctx.organization!;
    const tz = org.timezone || 'America/Los_Angeles';
    const workStart = org.workStartTime || '09:00';
    const grace = org.graceMinutes ?? 15;

    const now = new Date();
    const { dateStr, minutesSinceMidnight } = formatTimeInTimezone(now, tz);

    const [existing] = await db
      .select()
      .from(attendanceRecords)
      .where(
        and(eq(attendanceRecords.employeeId, targetEmpId), eq(attendanceRecords.workDate, dateStr)),
      )
      .limit(1);

    if (existing && existing.checkInAt) {
      return res.status(409).json({ error: `Duplicate check-in prevented for ${dateStr}.` });
    }

    const expectedStartMins = parseHHMM(workStart) + grace;
    const lateMinutes = Math.max(0, minutesSinceMidnight - expectedStartMins);
    const isLate = lateMinutes > 0;

    const [created] = await db
      .insert(attendanceRecords)
      .values({
        organizationId: orgId,
        employeeId: targetEmpId,
        workDate: dateStr,
        checkInAt: now,
        status: isLate ? 'late' : 'present',
        isLate,
        lateMinutes,
      })
      .returning();

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: orgId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'ATTENDANCE_CHECK_IN',
      resource: 'attendance_records',
      resourceId: created.id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
      networkIdentifier: ctx.networkIdentifier,
      details: { workDate: dateStr, isLate, lateMinutes },
    });

    res.status(201).json({ record: created });
  },
);

hrRouter.post(
  '/attendance/check-out',
  requireAuthAndPolicy({ module: 'attendance', isWrite: true }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    const orgId = ctx.organizationId!;
    const targetEmpId =
      req.body?.employeeId && (ctx.user.role === 'SUPER_ADMIN' || ctx.user.role === 'HR_MANAGER')
        ? Number(req.body.employeeId)
        : ctx.employeeId;

    if (!targetEmpId) {
      return res.status(400).json({ error: 'No employee profile linked to your account.' });
    }
    const [targetEmp] = await db
      .select()
      .from(employees)
      .where(and(eq(employees.id, targetEmpId), eq(employees.organizationId, orgId)))
      .limit(1);
    if (!targetEmp) return res.status(404).json({ error: 'Employee not found in this organization.' });

    const org = ctx.organization!;
    const tz = org.timezone || 'America/Los_Angeles';
    const workEnd = org.workEndTime || '18:00';

    const now = new Date();
    const { dateStr, minutesSinceMidnight } = formatTimeInTimezone(now, tz);

    const [existing] = await db
      .select()
      .from(attendanceRecords)
      .where(
        and(eq(attendanceRecords.employeeId, targetEmpId), eq(attendanceRecords.workDate, dateStr)),
      )
      .limit(1);

    if (!existing || !existing.checkInAt) {
      return res.status(400).json({ error: `Cannot check out before checking in for ${dateStr}.` });
    }
    if (existing.checkOutAt) {
      return res.status(409).json({ error: `Already checked out for ${dateStr}.` });
    }

    const workedMinutes = Math.max(
      1,
      Math.round((now.getTime() - existing.checkInAt.getTime()) / 60000),
    );
    const expectedEndMins = parseHHMM(workEnd);
    const earlyMins = Math.max(0, expectedEndMins - minutesSinceMidnight);
    const isEarly = earlyMins > 0;
    const nextStatus = isEarly ? 'early_departure' : existing.isLate ? 'late' : 'present';

    const [updated] = await db
      .update(attendanceRecords)
      .set({
        checkOutAt: now,
        workedMinutes,
        isEarlyDeparture: isEarly,
        earlyDepartureMinutes: earlyMins,
        status: nextStatus,
        updatedAt: now,
      })
      .where(eq(attendanceRecords.id, existing.id))
      .returning();

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: orgId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'ATTENDANCE_CHECK_OUT',
      resource: 'attendance_records',
      resourceId: updated.id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
      details: { workDate: dateStr, workedMinutes, isEarly },
    });

    res.json({ record: updated });
  },
);

hrRouter.post(
  '/attendance/corrections',
  requireAuthAndPolicy({ module: 'attendance', isWrite: true }),
  async (req: AppRequest, res) => {
    const schema = z.object({
      workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      requestedCheckIn: z.string().min(4).max(32),
      requestedCheckOut: z.string().min(4).max(32),
      reason: z.string().min(5).max(300),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid correction request.' });

    const ctx = req.authContext!;
    const orgId = ctx.organizationId!;
    if (!ctx.employeeId) return res.status(400).json({ error: 'Employee profile required.' });

    const [existingRecord] = await db
      .select()
      .from(attendanceRecords)
      .where(
        and(
          eq(attendanceRecords.employeeId, ctx.employeeId),
          eq(attendanceRecords.workDate, parsed.data.workDate),
        ),
      )
      .limit(1);

    const [created] = await db
      .insert(attendanceCorrections)
      .values({
        organizationId: orgId,
        attendanceRecordId: existingRecord?.id ?? null,
        employeeId: ctx.employeeId,
        workDate: parsed.data.workDate,
        requestedCheckIn: parsed.data.requestedCheckIn,
        requestedCheckOut: parsed.data.requestedCheckOut,
        reason: parsed.data.reason,
        status: 'pending',
      })
      .returning();

    const hrMembers = await db
      .select({ userId: organizationMemberships.userId })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, orgId),
          inArray(organizationMemberships.role, ['HR_MANAGER', 'SUPER_ADMIN']),
          eq(organizationMemberships.isActive, true),
        ),
      );
    for (const hr of hrMembers) {
      await createNotification({
        organizationId: orgId,
        userId: hr.userId,
        title: 'Attendance Correction Submitted',
        message: `${ctx.user.displayName} requested an attendance correction for ${parsed.data.workDate}.`,
        category: 'attendance',
        linkModule: 'attendance',
      });
    }

    res.status(201).json({ correction: created });
  },
);

hrRouter.patch(
  '/attendance/corrections/:id/review',
  requireAuthAndPolicy({ module: 'attendance', allowedRoles: ['SUPER_ADMIN', 'HR_MANAGER'], isWrite: true }),
  async (req: AppRequest, res) => {
    const id = Number(req.params.id);
    const parsed = z
      .object({ decision: z.enum(['approved', 'rejected']), comment: z.string().max(240).optional() })
      .safeParse(req.body);
    if (!parsed.success || !Number.isInteger(id)) {
      return res.status(400).json({ error: 'Invalid correction review payload.' });
    }

    const ctx = req.authContext!;
    const orgId = ctx.organizationId!;
    const updated = await db.transaction(async (tx) => {
      const [corr] = await tx
        .select()
        .from(attendanceCorrections)
        .where(
          and(
            eq(attendanceCorrections.id, id),
            eq(attendanceCorrections.organizationId, orgId),
          ),
        )
        .limit(1);
      if (!corr || corr.status !== 'pending') return null;

      const [reviewed] = await tx
        .update(attendanceCorrections)
        .set({
          status: parsed.data.decision,
          reviewedByUserId: ctx.user.id,
          reviewComment: parsed.data.comment || null,
          reviewedAt: new Date(),
        })
        .where(eq(attendanceCorrections.id, id))
        .returning();

      if (parsed.data.decision === 'approved') {
        const checkIn = new Date(`${corr.workDate}T${corr.requestedCheckIn}:00Z`);
        const checkOut = new Date(`${corr.workDate}T${corr.requestedCheckOut}:00Z`);
        const worked = Math.max(0, Math.round((checkOut.getTime() - checkIn.getTime()) / 60000));

        if (corr.attendanceRecordId) {
          await tx
            .update(attendanceRecords)
            .set({
              checkInAt: checkIn,
              checkOutAt: checkOut,
              workedMinutes: worked,
              status: 'corrected',
              notes: `Approved correction: ${corr.reason}`,
              updatedAt: new Date(),
            })
            .where(eq(attendanceRecords.id, corr.attendanceRecordId));
        } else {
          await tx.insert(attendanceRecords).values({
            organizationId: orgId,
            employeeId: corr.employeeId,
            workDate: corr.workDate,
            checkInAt: checkIn,
            checkOutAt: checkOut,
            workedMinutes: worked,
            status: 'corrected',
            notes: `Approved correction: ${corr.reason}`,
          });
        }
      }
      return reviewed;
    });

    if (!updated) return res.status(404).json({ error: 'Pending correction not found.' });

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: orgId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: `ATTENDANCE_CORRECTION_${parsed.data.decision.toUpperCase()}`,
      resource: 'attendance_corrections',
      resourceId: id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
    });

    res.json({ correction: updated });
  },
);

// ==========================================
// MODULE 3: LEAVE MANAGEMENT
// ==========================================
hrRouter.get(
  '/leaves',
  requireAuthAndPolicy({ module: 'leaves' }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    const orgId = ctx.organizationId!;
    const isPrivileged = ctx.user.role === 'SUPER_ADMIN' || ctx.user.role === 'HR_MANAGER';

    const types = await db
      .select()
      .from(leaveTypes)
      .where(and(eq(leaveTypes.organizationId, orgId), eq(leaveTypes.isActive, true)));
    const allEmps = await db.select().from(employees).where(eq(employees.organizationId, orgId));
    const empIds = allEmps.map((e) => e.id);
    const empMap = new Map(allEmps.map((e) => [e.id, `${e.firstName} ${e.lastName}`]));
    const typeMap = new Map(types.map((t) => [t.id, t]));

    const requests = isPrivileged
      ? await db
          .select()
          .from(leaveRequests)
          .where(eq(leaveRequests.organizationId, orgId))
          .orderBy(desc(leaveRequests.createdAt))
      : ctx.employeeId
        ? await db
            .select()
            .from(leaveRequests)
            .where(
              and(
                eq(leaveRequests.organizationId, orgId),
                eq(leaveRequests.employeeId, ctx.employeeId),
              ),
            )
            .orderBy(desc(leaveRequests.createdAt))
        : [];

    const balances = isPrivileged
      ? empIds.length > 0
        ? await db.select().from(leaveBalances).where(inArray(leaveBalances.employeeId, empIds))
        : []
      : ctx.employeeId
        ? await db.select().from(leaveBalances).where(eq(leaveBalances.employeeId, ctx.employeeId))
        : [];

    const reqIds = requests.map((r) => r.id);
    const approvals =
      reqIds.length > 0
        ? await db
            .select()
            .from(leaveApprovals)
            .where(inArray(leaveApprovals.leaveRequestId, reqIds))
            .orderBy(desc(leaveApprovals.decidedAt))
        : [];

    res.json({
      leaveTypes: types,
      requests: requests.map((r) => ({
        ...r,
        employeeName: empMap.get(r.employeeId) || 'Employee',
        leaveTypeName: typeMap.get(r.leaveTypeId)?.name || 'Leave',
        leaveTypeCode: typeMap.get(r.leaveTypeId)?.code || 'LV',
        approvals: approvals.filter((a) => a.leaveRequestId === r.id),
      })),
      balances: balances.map((b) => ({
        ...b,
        employeeName: empMap.get(b.employeeId) || 'Employee',
        leaveTypeName: typeMap.get(b.leaveTypeId)?.name || 'Leave',
        leaveTypeCode: typeMap.get(b.leaveTypeId)?.code || 'LV',
        remainingDays: Math.max(0, b.allocatedDays - b.usedDays - b.pendingDays),
      })),
    });
  },
);

hrRouter.post(
  '/leaves/apply',
  requireAuthAndPolicy({ module: 'leaves', isWrite: true }),
  async (req: AppRequest, res) => {
    const schema = z.object({
      leaveTypeId: z.number().int().positive(),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      reason: z.string().min(4).max(400),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid leave application.' });

    const ctx = req.authContext!;
    const orgId = ctx.organizationId!;
    if (!ctx.employeeId) return res.status(400).json({ error: 'Employee profile required.' });

    const [ltRow] = await db
      .select()
      .from(leaveTypes)
      .where(and(eq(leaveTypes.id, parsed.data.leaveTypeId), eq(leaveTypes.organizationId, orgId)))
      .limit(1);
    if (!ltRow) return res.status(400).json({ error: 'Invalid leave type for this organization.' });

    const start = new Date(parsed.data.startDate);
    const end = new Date(parsed.data.endDate);
    if (end < start) {
      return res.status(400).json({ error: 'End date must be on or after start date.' });
    }
    const totalDays = Math.round((end.getTime() - start.getTime()) / (86400 * 1000)) + 1;
    const year = start.getFullYear();

    try {
      const created = await db.transaction(async (tx) => {
        const existingReqs = await tx
          .select()
          .from(leaveRequests)
          .where(
            and(
              eq(leaveRequests.organizationId, orgId),
              eq(leaveRequests.employeeId, ctx.employeeId!),
              ne(leaveRequests.status, 'rejected'),
              ne(leaveRequests.status, 'cancelled'),
            ),
          );

        const overlaps = existingReqs.some(
          (r) => parsed.data.startDate <= r.endDate && parsed.data.endDate >= r.startDate,
        );
        if (overlaps) {
          throw new Error('OVERLAPPING_LEAVE');
        }

        const [balance] = await tx
          .select()
          .from(leaveBalances)
          .where(
            and(
              eq(leaveBalances.employeeId, ctx.employeeId!),
              eq(leaveBalances.leaveTypeId, parsed.data.leaveTypeId),
              eq(leaveBalances.year, year),
            ),
          )
          .limit(1);

        if (!balance) {
          throw new Error('NO_BALANCE_RECORD');
        }
        const available = balance.allocatedDays - balance.usedDays - balance.pendingDays;
        if (available < totalDays) {
          throw new Error(`INSUFFICIENT_BALANCE:${available}`);
        }

        await tx
          .update(leaveBalances)
          .set({ pendingDays: balance.pendingDays + totalDays, updatedAt: new Date() })
          .where(eq(leaveBalances.id, balance.id));

        const [reqRow] = await tx
          .insert(leaveRequests)
          .values({
            organizationId: orgId,
            employeeId: ctx.employeeId!,
            leaveTypeId: parsed.data.leaveTypeId,
            startDate: parsed.data.startDate,
            endDate: parsed.data.endDate,
            totalDays,
            reason: parsed.data.reason,
            status: 'pending',
          })
          .returning();

        return reqRow;
      });

      const recipients = await db
        .select({ userId: organizationMemberships.userId })
        .from(organizationMemberships)
        .where(
          and(
            eq(organizationMemberships.organizationId, orgId),
            inArray(organizationMemberships.role, ['HR_MANAGER', 'SUPER_ADMIN']),
            eq(organizationMemberships.isActive, true),
          ),
        );
      for (const recipient of recipients) {
        await createNotification({
          organizationId: orgId,
          userId: recipient.userId,
          title: 'New Leave Application',
          message: `${ctx.user.displayName} submitted a ${totalDays}-day leave request (${parsed.data.startDate} to ${parsed.data.endDate}).`,
          category: 'leave',
          linkModule: 'leaves',
        });
      }

      await recordAuditEvent({
        requestId: req.requestId || crypto.randomUUID(),
        organizationId: orgId,
        userId: ctx.user.id,
        userEmail: ctx.user.email,
        action: 'LEAVE_REQUEST_SUBMITTED',
        resource: 'leave_requests',
        resourceId: created.id,
        outcome: 'success',
        sourceIp: ctx.sourceIp,
        details: { totalDays, startDate: parsed.data.startDate, endDate: parsed.data.endDate },
      });

      res.status(201).json({ request: created });
    } catch (err) {
      if (err instanceof Error) {
        if (err.message === 'OVERLAPPING_LEAVE') {
          return res.status(409).json({ error: 'Overlapping leave request already exists for those dates.' });
        }
        if (err.message.startsWith('INSUFFICIENT_BALANCE:')) {
          const avail = err.message.split(':')[1];
          return res.status(400).json({ error: `Insufficient leave balance (${avail} days remaining).` });
        }
        if (err.message === 'NO_BALANCE_RECORD') {
          return res.status(400).json({ error: 'No leave allocation found for this leave category and year.' });
        }
      }
      console.error('Leave apply failed:', err);
      res.status(500).json({ error: 'Failed to submit leave request.' });
    }
  },
);

hrRouter.patch(
  '/leaves/:id/review',
  requireAuthAndPolicy({ module: 'leaves', allowedRoles: ['SUPER_ADMIN', 'HR_MANAGER'], isWrite: true }),
  async (req: AppRequest, res) => {
    const id = Number(req.params.id);
    const parsed = z
      .object({ decision: z.enum(['approved', 'rejected']), comment: z.string().max(300).optional() })
      .safeParse(req.body);
    if (!parsed.success || !Number.isInteger(id)) {
      return res.status(400).json({ error: 'Invalid leave review request.' });
    }

    const ctx = req.authContext!;
    const orgId = ctx.organizationId!;
    try {
      const result = await db.transaction(async (tx) => {
        const [reqRow] = await tx
          .select()
          .from(leaveRequests)
          .where(and(eq(leaveRequests.id, id), eq(leaveRequests.organizationId, orgId)))
          .limit(1);
        if (!reqRow || reqRow.status !== 'pending') {
          throw new Error('NOT_PENDING');
        }

        const year = new Date(reqRow.startDate).getFullYear();
        const [balance] = await tx
          .select()
          .from(leaveBalances)
          .where(
            and(
              eq(leaveBalances.employeeId, reqRow.employeeId),
              eq(leaveBalances.leaveTypeId, reqRow.leaveTypeId),
              eq(leaveBalances.year, year),
            ),
          )
          .limit(1);

        if (balance) {
          const nextPending = Math.max(0, balance.pendingDays - reqRow.totalDays);
          const nextUsed =
            parsed.data.decision === 'approved'
              ? balance.usedDays + reqRow.totalDays
              : balance.usedDays;
          await tx
            .update(leaveBalances)
            .set({ pendingDays: nextPending, usedDays: nextUsed, updatedAt: new Date() })
            .where(eq(leaveBalances.id, balance.id));
        }

        const [updated] = await tx
          .update(leaveRequests)
          .set({ status: parsed.data.decision, updatedAt: new Date() })
          .where(eq(leaveRequests.id, id))
          .returning();

        await tx.insert(leaveApprovals).values({
          leaveRequestId: id,
          reviewerUserId: ctx.user.id,
          decision: parsed.data.decision,
          comment: parsed.data.comment || null,
        });

        return updated;
      });

      const [emp] = await db
        .select()
        .from(employees)
        .where(eq(employees.id, result.employeeId))
        .limit(1);
      if (emp?.userId) {
        await createNotification({
          organizationId: orgId,
          userId: emp.userId,
          title: `Leave Request ${parsed.data.decision === 'approved' ? 'Approved' : 'Rejected'}`,
          message: `Your leave (${result.startDate} to ${result.endDate}) was ${parsed.data.decision}.`,
          category: 'leave',
          linkModule: 'leaves',
        });
      }

      await recordAuditEvent({
        requestId: req.requestId || crypto.randomUUID(),
        organizationId: orgId,
        userId: ctx.user.id,
        userEmail: ctx.user.email,
        action: `LEAVE_REQUEST_${parsed.data.decision.toUpperCase()}`,
        resource: 'leave_requests',
        resourceId: id,
        outcome: 'success',
        sourceIp: ctx.sourceIp,
        networkIdentifier: ctx.networkIdentifier,
      });

      res.json({ request: result });
    } catch (err) {
      if (err instanceof Error && err.message === 'NOT_PENDING') {
        return res.status(409).json({ error: 'Only pending leave requests can be evaluated.' });
      }
      console.error('Leave review failed:', err);
      res.status(500).json({ error: 'Failed to evaluate leave request.' });
    }
  },
);

hrRouter.patch(
  '/leaves/:id/cancel',
  requireAuthAndPolicy({ module: 'leaves', isWrite: true }),
  async (req: AppRequest, res) => {
    const id = Number(req.params.id);
    const ctx = req.authContext!;
    const [reqRow] = await db
      .select()
      .from(leaveRequests)
      .where(and(eq(leaveRequests.id, id), eq(leaveRequests.organizationId, ctx.organizationId!)))
      .limit(1);
    if (!reqRow) return res.status(404).json({ error: 'Leave request not found.' });

    const isPrivileged = ctx.user.role === 'SUPER_ADMIN' || ctx.user.role === 'HR_MANAGER';
    if (!isPrivileged && reqRow.employeeId !== ctx.employeeId) {
      return res.status(403).json({ error: 'Cannot cancel another employee leave request.' });
    }
    if (reqRow.status !== 'pending') {
      return res.status(409).json({ error: 'Only pending requests can be cancelled.' });
    }

    const updated = await db.transaction(async (tx) => {
      const year = new Date(reqRow.startDate).getFullYear();
      const [balance] = await tx
        .select()
        .from(leaveBalances)
        .where(
          and(
            eq(leaveBalances.employeeId, reqRow.employeeId),
            eq(leaveBalances.leaveTypeId, reqRow.leaveTypeId),
            eq(leaveBalances.year, year),
          ),
        )
        .limit(1);

      if (balance) {
        await tx
          .update(leaveBalances)
          .set({
            pendingDays: Math.max(0, balance.pendingDays - reqRow.totalDays),
            updatedAt: new Date(),
          })
          .where(eq(leaveBalances.id, balance.id));
      }

      const [row] = await tx
        .update(leaveRequests)
        .set({ status: 'cancelled', updatedAt: new Date() })
        .where(eq(leaveRequests.id, id))
        .returning();
      return row;
    });

    res.json({ request: updated });
  },
);

hrRouter.post(
  '/leaves/types',
  requireAuthAndPolicy({ module: 'leaves', allowedRoles: ['SUPER_ADMIN', 'HR_MANAGER'], isWrite: true }),
  async (req: AppRequest, res) => {
    const schema = z.object({
      code: z.string().min(2).max(10),
      name: z.string().min(2).max(60),
      annualAllowance: z.number().int().min(1).max(180),
      allowCarryForward: z.boolean().default(false),
      maxCarryForward: z.number().int().min(0).max(60).default(0),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid leave type payload.' });

    const [created] = await db
      .insert(leaveTypes)
      .values({
        ...parsed.data,
        organizationId: req.authContext!.organizationId!,
        code: parsed.data.code.toUpperCase(),
      })
      .returning();

    res.status(201).json({ leaveType: created });
  },
);

// ==========================================
// MODULE 4: EMPLOYEE ONBOARDING
// ==========================================
hrRouter.get(
  '/onboarding',
  requireAuthAndPolicy({ module: 'onboarding' }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    const orgId = ctx.organizationId!;
    const isPrivileged = ctx.user.role === 'SUPER_ADMIN' || ctx.user.role === 'HR_MANAGER';

    const templates = await db
      .select()
      .from(onboardingTemplates)
      .where(eq(onboardingTemplates.organizationId, orgId));
    const allEmps = await db.select().from(employees).where(eq(employees.organizationId, orgId));
    const empMap = new Map(allEmps.map((e) => [e.id, `${e.firstName} ${e.lastName}`]));

    const tasks = isPrivileged
      ? await db
          .select()
          .from(onboardingTasks)
          .where(eq(onboardingTasks.organizationId, orgId))
          .orderBy(onboardingTasks.dueDate)
      : ctx.employeeId
        ? await db
            .select()
            .from(onboardingTasks)
            .where(
              and(
                eq(onboardingTasks.organizationId, orgId),
                eq(onboardingTasks.employeeId, ctx.employeeId),
              ),
            )
            .orderBy(onboardingTasks.dueDate)
        : [];

    res.json({
      templates,
      tasks: tasks.map((t) => ({
        ...t,
        employeeName: empMap.get(t.employeeId) || 'Employee',
      })),
    });
  },
);

hrRouter.post(
  '/onboarding/tasks',
  requireAuthAndPolicy({ module: 'onboarding', allowedRoles: ['SUPER_ADMIN', 'HR_MANAGER'], isWrite: true }),
  async (req: AppRequest, res) => {
    const schema = z.object({
      employeeId: z.number().int().positive(),
      title: z.string().min(3).max(120),
      description: z.string().min(4).max(300),
      category: z.enum(['profile', 'documents', 'it_security', 'orientation']),
      assignedToRole: z.enum(['EMPLOYEE', 'HR_MANAGER']).default('EMPLOYEE'),
      dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      requiresDocument: z.boolean().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid onboarding task.' });

    const orgId = req.authContext!.organizationId!;
    const [targetEmp] = await db
      .select()
      .from(employees)
      .where(and(eq(employees.id, parsed.data.employeeId), eq(employees.organizationId, orgId)))
      .limit(1);
    if (!targetEmp) return res.status(404).json({ error: 'Employee not found in this organization.' });

    const [created] = await db
      .insert(onboardingTasks)
      .values({ ...parsed.data, organizationId: orgId })
      .returning();
    res.status(201).json({ task: created });
  },
);

hrRouter.patch(
  '/onboarding/tasks/:id',
  requireAuthAndPolicy({ module: 'onboarding', isWrite: true }),
  async (req: AppRequest, res) => {
    const id = Number(req.params.id);
    const parsed = z
      .object({
        status: z.enum(['pending', 'in_progress', 'submitted', 'verified', 'completed']),
      })
      .safeParse(req.body);
    if (!parsed.success || !Number.isInteger(id)) {
      return res.status(400).json({ error: 'Invalid task status update.' });
    }

    const ctx = req.authContext!;
    const orgId = ctx.organizationId!;
    const isPrivileged = ctx.user.role === 'SUPER_ADMIN' || ctx.user.role === 'HR_MANAGER';
    const [existing] = await db
      .select()
      .from(onboardingTasks)
      .where(and(eq(onboardingTasks.id, id), eq(onboardingTasks.organizationId, orgId)))
      .limit(1);
    if (!existing) return res.status(404).json({ error: 'Onboarding task not found.' });

    if (!isPrivileged && existing.employeeId !== ctx.employeeId) {
      return res.status(403).json({ error: 'Cannot update another employee onboarding task.' });
    }
    if (parsed.data.status === 'verified' && !isPrivileged) {
      return res.status(403).json({ error: 'Only HR Managers or Super Admins can verify onboarding tasks.' });
    }

    const [updated] = await db
      .update(onboardingTasks)
      .set({
        status: parsed.data.status,
        completedAt:
          parsed.data.status === 'completed' || parsed.data.status === 'verified'
            ? new Date()
            : existing.completedAt,
        verifiedByUserId: parsed.data.status === 'verified' ? ctx.user.id : existing.verifiedByUserId,
      })
      .where(eq(onboardingTasks.id, id))
      .returning();

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: orgId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'ONBOARDING_TASK_UPDATED',
      resource: 'onboarding_tasks',
      resourceId: id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
      details: { status: parsed.data.status },
    });

    res.json({ task: updated });
  },
);

// ==========================================
// MODULE 6: HR ANALYTICS
// ==========================================
hrRouter.get(
  '/analytics',
  requireAuthAndPolicy({ module: 'analytics' }),
  async (req: AppRequest, res) => {
    const orgId = req.authContext!.organizationId!;
    const deptFilter = req.query.departmentId ? Number(req.query.departmentId) : null;

    const allEmps = await db.select().from(employees).where(eq(employees.organizationId, orgId));
    const allDepts = await db.select().from(departments).where(eq(departments.organizationId, orgId));
    const allAttendance = await db
      .select()
      .from(attendanceRecords)
      .where(eq(attendanceRecords.organizationId, orgId));
    const allLeaves = await db
      .select()
      .from(leaveRequests)
      .where(eq(leaveRequests.organizationId, orgId));
    const allLeaveTypes = await db
      .select()
      .from(leaveTypes)
      .where(eq(leaveTypes.organizationId, orgId));
    const allTasks = await db
      .select()
      .from(onboardingTasks)
      .where(eq(onboardingTasks.organizationId, orgId));

    const filteredEmps = deptFilter
      ? allEmps.filter((e) => e.departmentId === deptFilter)
      : allEmps;
    const empIds = new Set(filteredEmps.map((e) => e.id));

    const filteredAttendance = allAttendance.filter((a) => empIds.has(a.employeeId));
    const filteredLeaves = allLeaves.filter((l) => empIds.has(l.employeeId));
    const filteredTasks = allTasks.filter((t) => empIds.has(t.employeeId));

    const departmentDistribution = allDepts.map((d) => ({
      department: d.name,
      code: d.code,
      count: allEmps.filter((e) => e.departmentId === d.id && e.employmentStatus !== 'deactivated').length,
    }));

    const dateMap = new Map<string, { date: string; present: number; late: number; absent: number }>();
    for (const r of filteredAttendance) {
      const entry = dateMap.get(r.workDate) || { date: r.workDate, present: 0, late: 0, absent: 0 };
      if (r.status === 'late') entry.late += 1;
      else if (r.status === 'absent') entry.absent += 1;
      else entry.present += 1;
      dateMap.set(r.workDate, entry);
    }
    const attendanceTrends = Array.from(dateMap.values()).sort((a, b) => a.date.localeCompare(b.date));

    const leaveUtilization = allLeaveTypes.map((lt) => {
      const matching = filteredLeaves.filter((l) => l.leaveTypeId === lt.id);
      return {
        category: lt.name,
        code: lt.code,
        approvedDays: matching
          .filter((l) => l.status === 'approved')
          .reduce((acc, l) => acc + l.totalDays, 0),
        pendingDays: matching
          .filter((l) => l.status === 'pending')
          .reduce((acc, l) => acc + l.totalDays, 0),
      };
    });

    const monthMap = new Map<string, number>();
    for (const e of filteredEmps) {
      const ym = e.joiningDate.slice(0, 7);
      monthMap.set(ym, (monthMap.get(ym) || 0) + 1);
    }
    const joiningTrends = Array.from(monthMap.entries())
      .map(([month, hires]) => ({ month, hires }))
      .sort((a, b) => a.month.localeCompare(b.month));

    const completedTasks = filteredTasks.filter(
      (t) => t.status === 'completed' || t.status === 'verified',
    ).length;

    res.json({
      summary: {
        totalEmployees: filteredEmps.length,
        activeEmployees: filteredEmps.filter((e) => e.employmentStatus === 'active').length,
        probationEmployees: filteredEmps.filter((e) => e.employmentStatus === 'probation').length,
        pendingLeaves: filteredLeaves.filter((l) => l.status === 'pending').length,
        onboardingCompletionRate:
          filteredTasks.length > 0 ? Math.round((completedTasks / filteredTasks.length) * 100) : 100,
        totalAttendanceLogs: filteredAttendance.length,
        lateRate:
          filteredAttendance.length > 0
            ? Math.round(
                (filteredAttendance.filter((a) => a.isLate).length / filteredAttendance.length) *
                  100,
              )
            : 0,
      },
      departmentDistribution,
      attendanceTrends,
      leaveUtilization,
      joiningTrends,
    });
  },
);
