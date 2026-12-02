import { relations } from 'drizzle-orm';
import {
  boolean,
  customType,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// pgvector custom type (768-dimensional embeddings via gemini-embedding-2)
export const vector768 = customType<{ data: number[]; driverData: string }>({
  dataType() {
    return 'vector(768)';
  },
  toDriver(value: number[]): string {
    return `[${value.join(',')}]`;
  },
  fromDriver(value: string): number[] {
    if (!value || typeof value !== 'string') return [];
    return value
      .replace(/^\[|\]$/g, '')
      .split(',')
      .filter(Boolean)
      .map(Number);
  },
});

// 1. Roles & Permissions
export const roles = pgTable('roles', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(), // 'SUPER_ADMIN' | 'HR_MANAGER' | 'EMPLOYEE'
  description: text('description').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const permissions = pgTable('permissions', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  module: text('module').notNull(),
  description: text('description').notNull(),
});

export const rolePermissions = pgTable(
  'role_permissions',
  {
    id: serial('id').primaryKey(),
    roleId: integer('role_id')
      .references(() => roles.id, { onDelete: 'cascade' })
      .notNull(),
    permissionId: integer('permission_id')
      .references(() => permissions.id, { onDelete: 'cascade' })
      .notNull(),
  },
  (table) => [uniqueIndex('role_perm_unique_idx').on(table.roleId, table.permissionId)],
);

// 1b. Organizations & Memberships (Multi-Tenant Isolation)
export const organizations = pgTable('organizations', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  timezone: text('timezone').notNull().default('America/Los_Angeles'),
  workStartTime: text('work_start_time').notNull().default('09:00'),
  workEndTime: text('work_end_time').notNull().default('18:00'),
  graceMinutes: integer('grace_minutes').notNull().default(15),
  weeklyOffDays: jsonb('weekly_off_days').$type<string[]>().notNull(),
  enforceNetworkPolicy: boolean('enforce_network_policy').default(true).notNull(),
  unregisteredNetworkMode: text('unregistered_network_mode').notNull().default('block'), // 'block' | 'viewing_only'
  requireMfaForAdmins: boolean('require_mfa_for_admins').default(true).notNull(),
  requireMfaForAll: boolean('require_mfa_for_all').default(false).notNull(),
  geminiModel: text('gemini_model').notNull().default('gemini-4-hydrogen'),
  embeddingModel: text('embedding_model').notNull().default('gemini-embedding-2'),
  createdByUserId: integer('created_by_user_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 2. Users (linked to Firebase Auth UID + optional local claim/MFA)
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  role: text('role').notNull().default('EMPLOYEE'), // 'SUPER_ADMIN' | 'HR_MANAGER' | 'EMPLOYEE'
  roleId: integer('role_id').references(() => roles.id),
  activeOrganizationId: integer('active_organization_id').references(() => organizations.id, {
    onDelete: 'set null',
  }),
  passwordHash: text('password_hash'),
  isActive: boolean('is_active').default(true).notNull(),
  mfaEnabled: boolean('mfa_enabled').default(false).notNull(),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const organizationMemberships = pgTable(
  'organization_memberships',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    role: text('role').notNull().default('EMPLOYEE'), // 'SUPER_ADMIN' | 'HR_MANAGER' | 'EMPLOYEE'
    isActive: boolean('is_active').default(true).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('org_member_unique_idx').on(table.organizationId, table.userId)],
);

export const organizationInvitations = pgTable(
  'organization_invitations',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id')
      .references(() => organizations.id, { onDelete: 'cascade' })
      .notNull(),
    email: text('email').notNull(),
    role: text('role').notNull().default('EMPLOYEE'),
    invitedByUserId: integer('invited_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('org_invite_email_idx').on(table.organizationId, table.email)],
);

export const userRoles = pgTable(
  'user_roles',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    roleId: integer('role_id')
      .references(() => roles.id, { onDelete: 'cascade' })
      .notNull(),
    assignedByUserId: integer('assigned_by_user_id').references(() => users.id),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('user_role_unique_idx').on(table.userId, table.roleId)],
);

// 3. Organization Structure
export const departments = pgTable(
  'departments',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    name: text('name').notNull(),
    code: text('code').notNull(),
    description: text('description'),
    headEmployeeId: integer('head_employee_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('dept_org_name_idx').on(table.organizationId, table.name),
    uniqueIndex('dept_org_code_idx').on(table.organizationId, table.code),
  ],
);

export const designations = pgTable(
  'designations',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    title: text('title').notNull(),
    level: text('level').notNull(),
    departmentId: integer('department_id').references(() => departments.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('desig_org_title_idx').on(table.organizationId, table.title)],
);

// 4. Employees (Module 1)
export const employees = pgTable(
  'employees',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    employeeCode: text('employee_code').notNull(),
    firstName: text('first_name').notNull(),
    lastName: text('last_name').notNull(),
    email: text('email').notNull(),
  phone: text('phone').notNull(),
  emergencyContactName: text('emergency_contact_name').notNull(),
  emergencyContactPhone: text('emergency_contact_phone').notNull(),
  emergencyContactRelation: text('emergency_contact_relation').notNull(),
  departmentId: integer('department_id').references(() => departments.id),
  designationId: integer('designation_id').references(() => designations.id),
  managerId: integer('manager_id'),
  employmentStatus: text('employment_status').notNull().default('active'), // 'active' | 'probation' | 'on_leave' | 'deactivated'
  joiningDate: text('joining_date').notNull(), // YYYY-MM-DD
  location: text('location').notNull(),
  workTimezone: text('work_timezone').notNull().default('America/Los_Angeles'),
  avatarUrl: text('avatar_url'),
  salaryEncrypted: text('salary_encrypted').notNull(), // AES-256-GCM encrypted server-side
  salaryCurrency: text('salary_currency').notNull().default('USD'),
    isDemo: boolean('is_demo').default(false).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('emp_org_code_idx').on(table.organizationId, table.employeeCode),
    uniqueIndex('emp_org_email_idx').on(table.organizationId, table.email),
  ],
);

export const employeeProfileHistory = pgTable('employee_profile_history', {
  id: serial('id').primaryKey(),
  employeeId: integer('employee_id')
    .references(() => employees.id, { onDelete: 'cascade' })
    .notNull(),
  changedByUserId: integer('changed_by_user_id').references(() => users.id),
  fieldName: text('field_name').notNull(),
  previousValue: text('previous_value'),
  newValue: text('new_value'),
  changedAt: timestamp('changed_at', { withTimezone: true }).defaultNow().notNull(),
});

export const employeeDocuments = pgTable('employee_documents', {
  id: serial('id').primaryKey(),
  employeeId: integer('employee_id')
    .references(() => employees.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  category: text('category').notNull(), // 'identity' | 'contract' | 'tax' | 'certification'
  fileName: text('file_name').notNull(),
  mimeType: text('mime_type').notNull(),
  fileSize: integer('file_size').notNull(),
  storageKey: text('storage_key').notNull(),
  scanStatus: text('scan_status').notNull().default('clean'),
  verified: boolean('verified').default(false).notNull(),
  verifiedByUserId: integer('verified_by_user_id').references(() => users.id),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  uploadedAt: timestamp('uploaded_at', { withTimezone: true }).defaultNow().notNull(),
});

// 5. Attendance Management (Module 2)
export const attendanceShifts = pgTable(
  'attendance_shifts',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    name: text('name').notNull(),
    startTime: text('start_time').notNull(), // HH:mm
    endTime: text('end_time').notNull(), // HH:mm
    graceMinutes: integer('grace_minutes').notNull().default(15),
    weeklyOffDays: jsonb('weekly_off_days').$type<string[]>().notNull(),
    isDefault: boolean('is_default').default(false).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('shift_org_name_idx').on(table.organizationId, table.name)],
);

export const holidays = pgTable(
  'holidays',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    name: text('name').notNull(),
    holidayDate: text('holiday_date').notNull(), // YYYY-MM-DD
    isOptional: boolean('is_optional').default(false).notNull(),
    region: text('region').notNull().default('Global'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('holiday_org_date_idx').on(table.organizationId, table.holidayDate)],
);

export const attendanceRecords = pgTable(
  'attendance_records',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    employeeId: integer('employee_id')
      .references(() => employees.id, { onDelete: 'cascade' })
      .notNull(),
    workDate: text('work_date').notNull(), // YYYY-MM-DD
    checkInAt: timestamp('check_in_at', { withTimezone: true }),
    checkOutAt: timestamp('check_out_at', { withTimezone: true }),
    workedMinutes: integer('worked_minutes').default(0).notNull(),
    status: text('status').notNull().default('present'), // 'present' | 'late' | 'early_departure' | 'absent' | 'holiday' | 'corrected' | 'missing'
    isLate: boolean('is_late').default(false).notNull(),
    lateMinutes: integer('late_minutes').default(0).notNull(),
    isEarlyDeparture: boolean('is_early_departure').default(false).notNull(),
    earlyDepartureMinutes: integer('early_departure_minutes').default(0).notNull(),
    sourceNetworkId: integer('source_network_id'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('emp_work_date_unique_idx').on(table.employeeId, table.workDate)],
);

export const attendanceCorrections = pgTable('attendance_corrections', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id').references(() => organizations.id, {
    onDelete: 'cascade',
  }),
  attendanceRecordId: integer('attendance_record_id').references(() => attendanceRecords.id, {
    onDelete: 'set null',
  }),
  employeeId: integer('employee_id')
    .references(() => employees.id, { onDelete: 'cascade' })
    .notNull(),
  workDate: text('work_date').notNull(),
  requestedCheckIn: text('requested_check_in').notNull(), // ISO or HH:mm
  requestedCheckOut: text('requested_check_out').notNull(),
  reason: text('reason').notNull(),
  status: text('status').notNull().default('pending'), // 'pending' | 'approved' | 'rejected'
  reviewedByUserId: integer('reviewed_by_user_id').references(() => users.id),
  reviewComment: text('review_comment'),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// 6. Leave Management (Module 3)
export const leaveTypes = pgTable(
  'leave_types',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    code: text('code').notNull(), // 'CL' | 'SL' | 'EL' | custom
    name: text('name').notNull(),
    annualAllowance: integer('annual_allowance').notNull(),
    requiresApproval: boolean('requires_approval').default(true).notNull(),
    allowCarryForward: boolean('allow_carry_forward').default(false).notNull(),
    maxCarryForward: integer('max_carry_forward').default(0).notNull(),
    isActive: boolean('is_active').default(true).notNull(),
  },
  (table) => [uniqueIndex('leave_type_org_code_idx').on(table.organizationId, table.code)],
);

export const leaveBalances = pgTable(
  'leave_balances',
  {
    id: serial('id').primaryKey(),
    employeeId: integer('employee_id')
      .references(() => employees.id, { onDelete: 'cascade' })
      .notNull(),
    leaveTypeId: integer('leave_type_id')
      .references(() => leaveTypes.id, { onDelete: 'cascade' })
      .notNull(),
    year: integer('year').notNull(),
    allocatedDays: integer('allocated_days').notNull(),
    usedDays: integer('used_days').default(0).notNull(),
    pendingDays: integer('pending_days').default(0).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('emp_leave_type_year_idx').on(table.employeeId, table.leaveTypeId, table.year),
  ],
);

export const leaveRequests = pgTable('leave_requests', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id').references(() => organizations.id, {
    onDelete: 'cascade',
  }),
  employeeId: integer('employee_id')
    .references(() => employees.id, { onDelete: 'cascade' })
    .notNull(),
  leaveTypeId: integer('leave_type_id')
    .references(() => leaveTypes.id)
    .notNull(),
  startDate: text('start_date').notNull(), // YYYY-MM-DD
  endDate: text('end_date').notNull(), // YYYY-MM-DD
  totalDays: integer('total_days').notNull(),
  reason: text('reason').notNull(),
  status: text('status').notNull().default('pending'), // 'pending' | 'approved' | 'rejected' | 'cancelled'
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const leaveApprovals = pgTable('leave_approvals', {
  id: serial('id').primaryKey(),
  leaveRequestId: integer('leave_request_id')
    .references(() => leaveRequests.id, { onDelete: 'cascade' })
    .notNull(),
  reviewerUserId: integer('reviewer_user_id')
    .references(() => users.id)
    .notNull(),
  decision: text('decision').notNull(), // 'approved' | 'rejected' | 'cancelled'
  comment: text('comment'),
  decidedAt: timestamp('decided_at', { withTimezone: true }).defaultNow().notNull(),
});

// 7. Employee Onboarding (Module 4)
export const onboardingTemplates = pgTable(
  'onboarding_templates',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    name: text('name').notNull(),
    departmentId: integer('department_id').references(() => departments.id, {
      onDelete: 'set null',
    }),
    description: text('description').notNull(),
    tasksJson: jsonb('tasks_json')
      .$type<Array<{ title: string; description: string; category: string; assignedToRole: string; requiresDocument: boolean; dueOffsetDays: number }>>()
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('onb_tmpl_org_name_idx').on(table.organizationId, table.name)],
);

export const onboardingTasks = pgTable('onboarding_tasks', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id').references(() => organizations.id, {
    onDelete: 'cascade',
  }),
  employeeId: integer('employee_id')
    .references(() => employees.id, { onDelete: 'cascade' })
    .notNull(),
  templateId: integer('template_id').references(() => onboardingTemplates.id, {
    onDelete: 'set null',
  }),
  title: text('title').notNull(),
  description: text('description').notNull(),
  category: text('category').notNull(), // 'profile' | 'documents' | 'it_security' | 'orientation'
  assignedToRole: text('assigned_to_role').notNull().default('EMPLOYEE'),
  dueDate: text('due_date').notNull(),
  status: text('status').notNull().default('pending'), // 'pending' | 'in_progress' | 'submitted' | 'verified' | 'completed'
  requiresDocument: boolean('requires_document').default(false).notNull(),
  documentId: integer('document_id').references(() => employeeDocuments.id, {
    onDelete: 'set null',
  }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  verifiedByUserId: integer('verified_by_user_id').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// 8. AI HR Assistant & RAG Policies (Module 5)
export const hrPolicyDocuments = pgTable('hr_policy_documents', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id').references(() => organizations.id, {
    onDelete: 'cascade',
  }),
  title: text('title').notNull(),
  category: text('category').notNull(), // 'leave' | 'attendance' | 'onboarding' | 'security' | 'hr_operations'
  fileName: text('file_name').notNull(),
  mimeType: text('mime_type').notNull(),
  fileSize: integer('file_size').notNull(),
  allowedRoles: jsonb('allowed_roles').$type<string[]>().notNull(), // e.g. ['EMPLOYEE', 'HR_MANAGER', 'SUPER_ADMIN']
  isActive: boolean('is_active').default(true).notNull(),
  uploadedByUserId: integer('uploaded_by_user_id').references(() => users.id),
  summary: text('summary'),
  chunkCount: integer('chunk_count').default(0).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const policyChunks = pgTable('policy_chunks', {
  id: serial('id').primaryKey(),
  documentId: integer('document_id')
    .references(() => hrPolicyDocuments.id, { onDelete: 'cascade' })
    .notNull(),
  chunkIndex: integer('chunk_index').notNull(),
  content: text('content').notNull(),
  embedding: vector768('embedding').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const aiConversations = pgTable('ai_conversations', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id').references(() => organizations.id, {
    onDelete: 'cascade',
  }),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const aiMessages = pgTable('ai_messages', {
  id: serial('id').primaryKey(),
  conversationId: integer('conversation_id')
    .references(() => aiConversations.id, { onDelete: 'cascade' })
    .notNull(),
  role: text('role').notNull(), // 'user' | 'assistant'
  content: text('content').notNull(),
  sourcesJson: jsonb('sources_json')
    .$type<Array<{ documentId: number; title: string; category: string; snippet: string; similarity: number }>>(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// 9. Network Security Center, Devices, MFA, Sessions & Audit (Module 7)
export const networkProfiles = pgTable('network_profiles', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(), // 'MAIN_ADMINISTRATION' | 'HR_OPERATIONS' | 'MONITORING' | 'UNREGISTERED_NETWORK'
  name: text('name').notNull(),
  description: text('description').notNull(),
  allowedModules: jsonb('allowed_modules').$type<string[]>().notNull(),
  allowedRoles: jsonb('allowed_roles').$type<string[]>().notNull(),
  requiredMfaLevel: text('required_mfa_level').notNull().default('totp'), // 'none' | 'totp' | 'totp_reauth'
  requireRegisteredDevice: boolean('require_registered_device').default(false).notNull(),
  isReadOnly: boolean('is_read_only').default(false).notNull(),
  isSystem: boolean('is_system').default(false).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const trustedNetworks = pgTable(
  'trusted_networks',
  {
    id: serial('id').primaryKey(),
    organizationId: integer('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    name: text('name').notNull(),
    identifier: text('identifier').notNull(),
    ssidLabel: text('ssid_label'), // Descriptive only, NEVER proof of network identity
    publicIp: text('public_ip').notNull(),
    cidrRanges: jsonb('cidr_ranges').$type<string[]>().notNull(),
    vpnGatewayId: text('vpn_gateway_id'),
    description: text('description').notNull(),
    category: text('category').notNull(), // 'corporate_hq' | 'vpn_gateway' | 'branch_office' | 'monitoring_soc'
    profileId: integer('profile_id')
      .references(() => networkProfiles.id)
      .notNull(),
    allowedModules: jsonb('allowed_modules').$type<string[]>().notNull(),
    allowedRoles: jsonb('allowed_roles').$type<string[]>().notNull(),
    requiredMfaLevel: text('required_mfa_level').notNull().default('totp'),
    requireRegisteredDevice: boolean('require_registered_device').default(false).notNull(),
    status: text('status').notNull().default('active'), // 'active' | 'disabled' | 'revoked'
    registeredByUserId: integer('registered_by_user_id').references(() => users.id),
    lastVerifiedAt: timestamp('last_verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('net_org_identifier_idx').on(table.organizationId, table.identifier)],
);

export const networkPermissionRules = pgTable('network_permission_rules', {
  id: serial('id').primaryKey(),
  networkId: integer('network_id')
    .references(() => trustedNetworks.id, { onDelete: 'cascade' })
    .notNull(),
  module: text('module').notNull(),
  canRead: boolean('can_read').default(true).notNull(),
  canWrite: boolean('can_write').default(false).notNull(),
  canApprove: boolean('can_approve').default(false).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const registeredDevices = pgTable('registered_devices', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  deviceName: text('device_name').notNull(),
  credentialId: text('credential_id').notNull().unique(),
  publicKeySpki: text('public_key_spki').notNull(),
  counter: integer('counter').default(0).notNull(),
  transports: jsonb('transports').$type<string[]>().notNull(),
  userAgent: text('user_agent').notNull(),
  status: text('status').notNull().default('pending'), // 'pending' | 'approved' | 'revoked'
  approvedByUserId: integer('approved_by_user_id').references(() => users.id),
  lastActiveAt: timestamp('last_active_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const mfaFactors = pgTable('mfa_factors', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  factorType: text('factor_type').notNull().default('totp'),
  secretEncrypted: text('secret_encrypted').notNull(),
  verified: boolean('verified').default(false).notNull(),
  enrolledAt: timestamp('enrolled_at', { withTimezone: true }).defaultNow().notNull(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
});

export const recoveryCodes = pgTable('recovery_codes', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  codeHash: text('code_hash').notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const authenticationSessions = pgTable('authentication_sessions', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id').references(() => organizations.id, {
    onDelete: 'set null',
  }),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  sessionTokenHash: text('session_token_hash').notNull().unique(),
  networkId: integer('network_id').references(() => trustedNetworks.id, {
    onDelete: 'set null',
  }),
  deviceId: integer('device_id').references(() => registeredDevices.id, {
    onDelete: 'set null',
  }),
  sourceIp: text('source_ip').notNull(),
  mfaVerified: boolean('mfa_verified').default(false).notNull(),
  reauthenticatedAt: timestamp('reauthenticated_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const auditEvents = pgTable('audit_events', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id').references(() => organizations.id, {
    onDelete: 'set null',
  }),
  requestId: text('request_id').notNull(),
  userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  userEmail: text('user_email'),
  action: text('action').notNull(),
  resource: text('resource').notNull(),
  resourceId: text('resource_id'),
  outcome: text('outcome').notNull(), // 'success' | 'denied' | 'error'
  sourceIp: text('source_ip').notNull(),
  networkIdentifier: text('network_identifier'),
  detailsJson: jsonb('details_json').$type<Record<string, unknown>>(),
  integrityHash: text('integrity_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const notifications = pgTable('notifications', {
  id: serial('id').primaryKey(),
  organizationId: integer('organization_id').references(() => organizations.id, {
    onDelete: 'cascade',
  }),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  title: text('title').notNull(),
  message: text('message').notNull(),
  category: text('category').notNull(), // 'leave' | 'attendance' | 'onboarding' | 'security' | 'announcement'
  isRead: boolean('is_read').default(false).notNull(),
  linkModule: text('link_module'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const organizationSettings = pgTable('organization_settings', {
  id: serial('id').primaryKey(),
  organizationName: text('organization_name').notNull().default('AegisCorp Global'),
  timezone: text('timezone').notNull().default('America/Los_Angeles'),
  workStartTime: text('work_start_time').notNull().default('09:00'),
  workEndTime: text('work_end_time').notNull().default('18:00'),
  graceMinutes: integer('grace_minutes').notNull().default(15),
  weeklyOffDays: jsonb('weekly_off_days').$type<string[]>().notNull(),
  enforceNetworkPolicy: boolean('enforce_network_policy').default(true).notNull(),
  requireMfaForAdmins: boolean('require_mfa_for_admins').default(true).notNull(),
  requireMfaForAll: boolean('require_mfa_for_all').default(false).notNull(),
  geminiModel: text('gemini_model').notNull().default('gemini-4-hydrogen'),
  embeddingModel: text('embedding_model').notNull().default('gemini-embedding-2'),
  updatedByUserId: integer('updated_by_user_id').references(() => users.id),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Relations
export const usersRelations = relations(users, ({ one, many }) => ({
  assignedRole: one(roles, {
    fields: [users.roleId],
    references: [roles.id],
  }),
  employeeProfile: one(employees, {
    fields: [users.id],
    references: [employees.userId],
  }),
  devices: many(registeredDevices),
  sessions: many(authenticationSessions),
  notifications: many(notifications),
}));

export const employeesRelations = relations(employees, ({ one, many }) => ({
  user: one(users, {
    fields: [employees.userId],
    references: [users.id],
  }),
  department: one(departments, {
    fields: [employees.departmentId],
    references: [departments.id],
  }),
  designation: one(designations, {
    fields: [employees.designationId],
    references: [designations.id],
  }),
  attendanceRecords: many(attendanceRecords),
  leaveBalances: many(leaveBalances),
  leaveRequests: many(leaveRequests),
  onboardingTasks: many(onboardingTasks),
  documents: many(employeeDocuments),
}));
