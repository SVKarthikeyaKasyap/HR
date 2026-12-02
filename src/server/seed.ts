import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  attendanceShifts,
  departments,
  designations,
  employees,
  holidays,
  hrPolicyDocuments,
  leaveBalances,
  leaveTypes,
  networkProfiles,
  onboardingTemplates,
  permissions,
  policyChunks,
  rolePermissions,
  roles,
} from '../db/schema.ts';
import { chunkText, embedText } from './ai.ts';
import { encryptField } from './crypto.ts';

let seedPromise: Promise<void> | null = null;

export async function ensureSystemSeeded(): Promise<void> {
  if (!seedPromise) {
    seedPromise = runSeed().catch((err) => {
      seedPromise = null;
      throw err;
    });
  }
  return seedPromise;
}

const DEFAULT_POLICIES = [
  {
    title: 'Global Leave & PTO Policy (2026)',
    category: 'leave',
    fileName: 'global-leave-policy-2026.md',
    allowedRoles: ['EMPLOYEE', 'HR_MANAGER', 'SUPER_ADMIN'],
    summary:
      'Defines annual Casual Leave (12 days), Sick Leave (10 days), Earned Leave (18 days), carry-forward caps, and manager/HR approval workflows.',
    content: `# Global Leave & PTO Policy (2026)

1. Leave Categories and Annual Allowances
- Casual Leave (CL): 12 paid days per calendar year for personal errands or short-notice needs. Unused Casual Leave does not carry forward.
- Sick Leave (SL): 10 paid days per calendar year for illness, medical appointments, or recovery. Medical documentation may be requested by HR for absences exceeding 3 consecutive working days.
- Earned Leave (EL): 18 paid days per calendar year accrued monthly. Up to 10 unused Earned Leave days may carry forward to the following calendar year.

2. Leave Application Procedure
Employees must submit leave applications through the Leave Management module at least 3 business days in advance for planned Casual or Earned Leave. Sick Leave should be logged before 10:00 AM in the employee's assigned timezone on the first day of absence.

3. Approval & Conflict Prevention
Direct managers or authorized HR Managers review pending requests. Overlapping leave requests for the same date range are automatically blocked by the system. Approved requests atomically deduct from the employee's verified annual balance and generate an audit record.`,
  },
  {
    title: 'Attendance, Shifts & Working Hours Policy',
    category: 'attendance',
    fileName: 'attendance-working-hours-policy.md',
    allowedRoles: ['EMPLOYEE', 'HR_MANAGER', 'SUPER_ADMIN'],
    summary:
      'Specifies standard working hours (09:00–18:00), 15-minute grace window, weekly offs (Saturday/Sunday), and attendance correction procedures.',
    content: `# Attendance, Shifts & Working Hours Policy

1. Standard Working Hours
The standard corporate shift operates from 09:00 to 18:00 in the organization timezone (default America/Los_Angeles), with a 60-minute meal break and an expectation of 8 net productive working hours per day.

2. Grace Window, Late Arrivals & Early Departures
- Check-ins within 15 minutes of shift start (up to 09:15) are marked Present.
- Check-ins after 09:15 are automatically flagged as Late Arrival with exact late minutes recorded via server-side UTC timestamps.
- Check-outs prior to 18:00 without prior approval are flagged as Early Departure.

3. Weekly Offs & Holidays
Saturday and Sunday are designated weekly off days for standard shifts. Official company holidays are published in the Attendance calendar.

4. Attendance Correction Requests
If an employee misses a check-in or check-out, they may submit an Attendance Correction Request with an explanation. Corrections require HR Manager or Super Administrator approval and are logged separately from raw check-ins.`,
  },
  {
    title: 'Employee Onboarding & Compliance Checklist Policy',
    category: 'onboarding',
    fileName: 'onboarding-compliance-policy.md',
    allowedRoles: ['EMPLOYEE', 'HR_MANAGER', 'SUPER_ADMIN'],
    summary:
      'Details mandatory identity documents, employment contract execution, security device enrollment, and 30-day orientation milestones.',
    content: `# Employee Onboarding & Compliance Checklist Policy

1. Mandatory Onboarding Documents
All new hires must upload the following verified documents within 5 business days of joining:
- Government-issued photo identification (Passport or National ID).
- Signed Employment Agreement and Confidentiality / IP Assignment.
- Tax withholding declaration and direct deposit authorization.

2. Security & Network Readiness
Before receiving full production system access, new hires must complete TOTP Multi-Factor Authentication enrollment and register their primary corporate workstation or passkey in the Security Center for HR/IT approval.

3. Onboarding Workflow Milestones
1) Account activation and profile verification.
2) Document upload and HR verification.
3) Department and reporting manager assignment.
4) Completion of security orientation and team introduction tasks.`,
  },
  {
    title: 'HR Operations & Compensation Governance Manual',
    category: 'hr_operations',
    fileName: 'hr-governance-compensation-manual.md',
    allowedRoles: ['HR_MANAGER', 'SUPER_ADMIN'],
    summary:
      'Restricted HR & Admin manual covering compensation confidentiality, salary audit trails, and termination/deactivation dual-authorization.',
    content: `# HR Operations & Compensation Governance Manual (Restricted: HR & Super Admin)

1. Compensation Confidentiality
Base salary and compensation records are encrypted at rest with AES-256-GCM. Access to salary records is strictly restricted to the employee themselves, authorized HR Managers, and Super Administrators. Every salary decryption or modification emits an immutable audit event.

2. Human-in-the-Loop Governance
AI assistants may summarize workforce trends or draft employee communications, but AI must NEVER autonomously approve hiring, termination, salary revisions, or disciplinary actions. Written HR Manager and Super Administrator authorization is mandatory.`,
  },
];

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function seedOrganizationDefaults(
  tx: DbTransaction,
  params: {
    organizationId: number;
    timezone: string;
    creatorUser: {
      id: number;
      email: string;
      displayName: string;
    };
  },
): Promise<void> {
  const { organizationId, timezone, creatorUser } = params;

  await tx
    .insert(attendanceShifts)
    .values({
      organizationId,
      name: 'Standard Corporate Shift (09:00–18:00)',
      startTime: '09:00',
      endTime: '18:00',
      graceMinutes: 15,
      weeklyOffDays: ['Saturday', 'Sunday'],
      isDefault: true,
    })
    .onConflictDoNothing();

  const holidaySeeds = [
    { organizationId, name: 'Thanksgiving Day', holidayDate: '2026-11-26', isOptional: false, region: 'US' },
    { organizationId, name: 'Christmas Day', holidayDate: '2026-12-25', isOptional: false, region: 'Global' },
    { organizationId, name: 'New Year Holiday', holidayDate: '2027-01-01', isOptional: false, region: 'Global' },
  ];
  for (const h of holidaySeeds) {
    await tx.insert(holidays).values(h).onConflictDoNothing();
  }

  const leaveTypeSeeds = [
    { organizationId, code: 'CL', name: 'Casual Leave', annualAllowance: 12, requiresApproval: true, allowCarryForward: false, maxCarryForward: 0, isActive: true },
    { organizationId, code: 'SL', name: 'Sick Leave', annualAllowance: 10, requiresApproval: true, allowCarryForward: false, maxCarryForward: 0, isActive: true },
    { organizationId, code: 'EL', name: 'Earned Leave', annualAllowance: 18, requiresApproval: true, allowCarryForward: true, maxCarryForward: 10, isActive: true },
    { organizationId, code: 'PL', name: 'Parental Leave', annualAllowance: 60, requiresApproval: true, allowCarryForward: false, maxCarryForward: 0, isActive: true },
  ];
  const insertedLeaveTypes: Array<typeof leaveTypes.$inferSelect> = [];
  for (const lt of leaveTypeSeeds) {
    const [row] = await tx.insert(leaveTypes).values(lt).onConflictDoNothing().returning();
    if (row) insertedLeaveTypes.push(row);
  }

  const deptSeeds = [
    { organizationId, name: 'Platform Engineering', code: 'ENG', description: 'Core infrastructure, security, and product engineering.' },
    { organizationId, name: 'People & HR Operations', code: 'HR', description: 'Talent operations, compliance, and workforce enablement.' },
    { organizationId, name: 'Security & Governance', code: 'SEC', description: 'Zero-trust infrastructure, SOC, and risk management.' },
    { organizationId, name: 'Product Operations', code: 'OPS', description: 'Program management, analytics, and operational excellence.' },
  ];
  const deptMap = new Map<string, number>();
  for (const d of deptSeeds) {
    const [row] = await tx.insert(departments).values(d).onConflictDoNothing().returning();
    if (row) deptMap.set(row.code, row.id);
  }

  const desigSeeds = [
    { organizationId, title: 'VP of Security & Platform', level: 'L7', departmentId: deptMap.get('SEC') ?? null },
    { organizationId, title: 'HR Operations Director', level: 'L6', departmentId: deptMap.get('HR') ?? null },
    { organizationId, title: 'Staff Software Engineer', level: 'L5', departmentId: deptMap.get('ENG') ?? null },
    { organizationId, title: 'Product Operations Analyst', level: 'L4', departmentId: deptMap.get('OPS') ?? null },
    { organizationId, title: 'Security Compliance Specialist', level: 'L4', departmentId: deptMap.get('SEC') ?? null },
  ];
  const desigMap = new Map<string, number>();
  for (const des of desigSeeds) {
    const [row] = await tx.insert(designations).values(des).onConflictDoNothing().returning();
    if (row) desigMap.set(row.title, row.id);
  }

  await tx
    .insert(onboardingTemplates)
    .values({
      organizationId,
      name: 'Standard Enterprise Onboarding',
      departmentId: null,
      description: 'Mandatory identity, document verification, security MFA/device enrollment, and orientation checklist.',
      tasksJson: [
        {
          title: 'Submit Personal & Emergency Contact Information',
          description: 'Confirm legal name, residential contact number, and emergency contact details.',
          category: 'profile',
          assignedToRole: 'EMPLOYEE',
          requiresDocument: false,
          dueOffsetDays: 2,
        },
        {
          title: 'Upload Government Photo ID & Tax Forms',
          description: 'Upload passport or national photo ID along with signed tax declaration.',
          category: 'documents',
          assignedToRole: 'EMPLOYEE',
          requiresDocument: true,
          dueOffsetDays: 3,
        },
        {
          title: 'HR Document Verification & Compliance Sign-Off',
          description: 'HR Manager reviews submitted identity and signed employment contract.',
          category: 'documents',
          assignedToRole: 'HR_MANAGER',
          requiresDocument: false,
          dueOffsetDays: 5,
        },
        {
          title: 'Enroll TOTP MFA & Register Workstation Key',
          description: 'Enable 6-digit authenticator MFA and register corporate device in Security Center.',
          category: 'it_security',
          assignedToRole: 'EMPLOYEE',
          requiresDocument: false,
          dueOffsetDays: 3,
        },
        {
          title: 'Department & Reporting Manager Orientation',
          description: 'Complete 1:1 manager alignment and review standard working hours policy.',
          category: 'orientation',
          assignedToRole: 'HR_MANAGER',
          requiresDocument: false,
          dueOffsetDays: 7,
        },
      ],
    })
    .onConflictDoNothing();

  const nameParts = creatorUser.displayName.trim().split(/\s+/);
  const [creatorEmp] = await tx
    .insert(employees)
    .values({
      organizationId,
      userId: creatorUser.id,
      employeeCode: `EMP-${Math.floor(1001 + Math.random() * 8000)}`,
      firstName: nameParts[0] || 'Admin',
      lastName: nameParts.slice(1).join(' ') || 'User',
      email: creatorUser.email.toLowerCase(),
      phone: '+1 (000) 000-0000',
      emergencyContactName: 'HR Security Desk',
      emergencyContactPhone: '+1 (000) 000-0001',
      emergencyContactRelation: 'Organization Contact',
      departmentId: deptMap.get('SEC') ?? null,
      employmentStatus: 'active',
      joiningDate: new Date().toISOString().slice(0, 10),
      location: 'Headquarters',
      workTimezone: timezone,
      salaryEncrypted: encryptField('0'),
      salaryCurrency: 'USD',
      isDemo: false,
    })
    .returning();

  const year = new Date().getFullYear();
  const activeLeaveTypes =
    insertedLeaveTypes.length > 0
      ? insertedLeaveTypes
      : await tx.select().from(leaveTypes).where(eq(leaveTypes.organizationId, organizationId));

  for (const lt of activeLeaveTypes) {
    await tx
      .insert(leaveBalances)
      .values({
        employeeId: creatorEmp.id,
        leaveTypeId: lt.id,
        year,
        allocatedDays: lt.annualAllowance,
        usedDays: 0,
        pendingDays: 0,
      })
      .onConflictDoNothing();
  }

  // Re-attach preserved sample test employees (detached during organization reset) to the newly created organization
  const preservedEmployees = await tx
    .select()
    .from(employees)
    .where(and(isNull(employees.organizationId), eq(employees.isDemo, true)))
    .orderBy(employees.id);

  if (preservedEmployees.length > 0) {
    const profileMap: Record<
      string,
      { deptCode: string; desigTitle: string; managerEmail?: string }
    > = {
      'arjun.mehta@aegiscorp.demo': {
        deptCode: 'SEC',
        desigTitle: 'VP of Security & Platform',
      },
      'claire.vance@aegiscorp.demo': {
        deptCode: 'HR',
        desigTitle: 'HR Operations Director',
        managerEmail: 'arjun.mehta@aegiscorp.demo',
      },
      'marcus.chen@aegiscorp.demo': {
        deptCode: 'ENG',
        desigTitle: 'Staff Software Engineer',
        managerEmail: 'arjun.mehta@aegiscorp.demo',
      },
      'lin.zhao@aegiscorp.demo': {
        deptCode: 'OPS',
        desigTitle: 'Product Operations Analyst',
        managerEmail: 'claire.vance@aegiscorp.demo',
      },
    };

    const idByEmail = new Map<string, number>();
    for (const emp of preservedEmployees) {
      idByEmail.set(emp.email.toLowerCase(), emp.id);
    }

    for (const emp of preservedEmployees) {
      const mapping = profileMap[emp.email.toLowerCase()];
      const deptId = mapping ? (deptMap.get(mapping.deptCode) ?? null) : null;
      const desigId = mapping ? (desigMap.get(mapping.desigTitle) ?? null) : null;
      const mgrId = mapping?.managerEmail ? (idByEmail.get(mapping.managerEmail) ?? null) : null;

      await tx
        .update(employees)
        .set({
          organizationId,
          departmentId: deptId,
          designationId: desigId,
          managerId: mgrId,
          workTimezone: timezone,
          updatedAt: new Date(),
        })
        .where(eq(employees.id, emp.id));

      for (const lt of activeLeaveTypes) {
        await tx
          .insert(leaveBalances)
          .values({
            employeeId: emp.id,
            leaveTypeId: lt.id,
            year,
            allocatedDays: lt.annualAllowance,
            usedDays: 0,
            pendingDays: 0,
          })
          .onConflictDoNothing();
      }
    }
  }
}

async function runSeed(): Promise<void> {
  // 1. Roles
  const roleSeeds = [
    {
      name: 'SUPER_ADMIN',
      description: 'Full platform, RBAC, audit, organization, and Network Security Center authority.',
    },
    {
      name: 'HR_MANAGER',
      description: 'Authorized HR operations: employee records, attendance, leave approvals, onboarding, policies, analytics.',
    },
    {
      name: 'EMPLOYEE',
      description: 'Self-service access: personal profile, attendance check-in/out, leave requests, onboarding tasks, authorized AI Q&A.',
    },
  ];
  for (const r of roleSeeds) {
    await db.insert(roles).values(r).onConflictDoNothing({ target: roles.name });
  }

  // 2. Permissions
  const permSeeds = [
    { code: 'employees:read_all', module: 'employees', description: 'View full employee directory' },
    { code: 'employees:write', module: 'employees', description: 'Create and edit employee records' },
    { code: 'employees:salary_read', module: 'employees', description: 'View encrypted employee compensation' },
    { code: 'attendance:manage', module: 'attendance', description: 'Monitor attendance and approve corrections' },
    { code: 'leaves:approve', module: 'leaves', description: 'Approve or reject employee leave requests' },
    { code: 'onboarding:manage', module: 'onboarding', description: 'Create templates and verify onboarding documents' },
    { code: 'policies:manage', module: 'ai_assistant', description: 'Upload and manage HR policy RAG documents' },
    { code: 'analytics:read', module: 'analytics', description: 'Access workforce analytics and export reports' },
    { code: 'networks:admin', module: 'network_security', description: 'Configure trusted networks, profiles, and devices' },
    { code: 'audit:read', module: 'network_security', description: 'Inspect security audit trails and active sessions' },
  ];
  for (const p of permSeeds) {
    await db.insert(permissions).values(p).onConflictDoNothing({ target: permissions.code });
  }

  const allRoles = await db.select().from(roles);
  const allPerms = await db.select().from(permissions);
  const superAdminRole = allRoles.find((r) => r.name === 'SUPER_ADMIN');
  const hrRole = allRoles.find((r) => r.name === 'HR_MANAGER');

  if (superAdminRole) {
    for (const p of allPerms) {
      await db
        .insert(rolePermissions)
        .values({ roleId: superAdminRole.id, permissionId: p.id })
        .onConflictDoNothing();
    }
  }
  if (hrRole) {
    for (const p of allPerms.filter((x) => x.module !== 'network_security')) {
      await db
        .insert(rolePermissions)
        .values({ roleId: hrRole.id, permissionId: p.id })
        .onConflictDoNothing();
    }
  }

  // 3. Default Network Profiles (4 mandatory profiles)
  const profileSeeds = [
    {
      code: 'MAIN_ADMINISTRATION',
      name: 'Network 1: Main Administration',
      description: 'Main organization administration with access to all HR modules and Network Security Center.',
      allowedModules: [
        'dashboard',
        'employees',
        'attendance',
        'leaves',
        'onboarding',
        'ai_assistant',
        'analytics',
        'network_security',
        'notifications',
        'settings',
      ],
      allowedRoles: ['SUPER_ADMIN', 'HR_MANAGER', 'EMPLOYEE'],
      requiredMfaLevel: 'totp',
      requireRegisteredDevice: true,
      isReadOnly: false,
      isSystem: true,
    },
    {
      code: 'HR_OPERATIONS',
      name: 'Network 2: HR Operations',
      description: 'Day-to-day HR operations: employee management, attendance, leave approvals, onboarding, and AI HR assistant. No security configuration access.',
      allowedModules: [
        'dashboard',
        'employees',
        'attendance',
        'leaves',
        'onboarding',
        'ai_assistant',
        'analytics',
        'notifications',
      ],
      allowedRoles: ['SUPER_ADMIN', 'HR_MANAGER', 'EMPLOYEE'],
      requiredMfaLevel: 'totp',
      requireRegisteredDevice: true,
      isReadOnly: false,
      isSystem: true,
    },
    {
      code: 'MONITORING',
      name: 'Network 3: Monitoring',
      description: 'Read-only workforce analytics, attendance dashboards, and leave statistics. No record modifications or approvals.',
      allowedModules: ['dashboard', 'attendance', 'leaves', 'analytics', 'notifications'],
      allowedRoles: ['SUPER_ADMIN', 'HR_MANAGER', 'EMPLOYEE'],
      requiredMfaLevel: 'none',
      requireRegisteredDevice: false,
      isReadOnly: true,
      isSystem: true,
    },
    {
      code: 'UNREGISTERED_NETWORK',
      name: 'Network 4: Unregistered Network',
      description: 'Quarantine profile denying all protected application modules and recording security events.',
      allowedModules: [],
      allowedRoles: [],
      requiredMfaLevel: 'totp_reauth',
      requireRegisteredDevice: true,
      isReadOnly: true,
      isSystem: true,
    },
  ];
  for (const prof of profileSeeds) {
    await db
      .insert(networkProfiles)
      .values(prof)
      .onConflictDoUpdate({
        target: networkProfiles.code,
        set: {
          requireRegisteredDevice: prof.requireRegisteredDevice,
        },
      });
  }

  // System roles, permissions, and network profiles are seeded; organizations start clean until created.
}

export async function copyDefaultPoliciesToOrganization(organizationId: number): Promise<void> {
  const existingPolicies = await db
    .select()
    .from(hrPolicyDocuments)
    .where(eq(hrPolicyDocuments.organizationId, organizationId))
    .limit(1);
  if (existingPolicies.length > 0) return;

  // Reuse already-embedded default policies from another org when available for instant zero-latency setup
  const sourceDocs = await db.select().from(hrPolicyDocuments).limit(20);
  const templateByTitle = new Map<string, typeof hrPolicyDocuments.$inferSelect>();
  for (const d of sourceDocs) {
    if (DEFAULT_POLICIES.some((p) => p.title === d.title) && !templateByTitle.has(d.title)) {
      templateByTitle.set(d.title, d);
    }
  }

  if (templateByTitle.size > 0) {
    for (const [title, srcDoc] of templateByTitle.entries()) {
      const srcChunks = await db
        .select()
        .from(policyChunks)
        .where(eq(policyChunks.documentId, srcDoc.id));
      if (srcChunks.length === 0) continue;

      const [cloned] = await db
        .insert(hrPolicyDocuments)
        .values({
          organizationId,
          title,
          category: srcDoc.category,
          fileName: srcDoc.fileName,
          mimeType: srcDoc.mimeType,
          fileSize: srcDoc.fileSize,
          allowedRoles: srcDoc.allowedRoles,
          isActive: true,
          summary: srcDoc.summary,
          chunkCount: srcChunks.length,
        })
        .returning();

      for (const ch of srcChunks) {
        await db.insert(policyChunks).values({
          documentId: cloned.id,
          chunkIndex: ch.chunkIndex,
          content: ch.content,
          embedding: ch.embedding,
        });
      }
    }
    return;
  }

  if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY') {
    for (const pol of DEFAULT_POLICIES) {
      const chunks = chunkText(pol.content);
      const [doc] = await db
        .insert(hrPolicyDocuments)
        .values({
          organizationId,
          title: pol.title,
          category: pol.category,
          fileName: pol.fileName,
          mimeType: 'text/markdown',
          fileSize: Buffer.byteLength(pol.content, 'utf8'),
          allowedRoles: pol.allowedRoles,
          isActive: true,
          summary: pol.summary,
          chunkCount: chunks.length,
        })
        .returning();

      for (let idx = 0; idx < chunks.length; idx++) {
        try {
          const embedding = await embedText(chunks[idx]);
          await db.insert(policyChunks).values({
            documentId: doc.id,
            chunkIndex: idx,
            content: chunks[idx],
            embedding,
          });
        } catch (err) {
          console.error(`Failed to embed seed policy chunk ${pol.title} #${idx}:`, err);
        }
      }
    }
  }
}
