import crypto from 'crypto';
import { Router } from 'express';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import QRCode from 'qrcode';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  auditEvents,
  authenticationSessions,
  mfaFactors,
  networkPermissionRules,
  networkProfiles,
  notifications,
  organizationInvitations,
  organizationMemberships,
  organizations,
  recoveryCodes,
  registeredDevices,
  roles,
  trustedNetworks,
  users,
} from '../../db/schema.ts';
import { createNotification, recordAuditEvent } from '../audit.ts';
import {
  decryptField,
  encryptField,
  generateRecoveryCodes,
  generateTotpSecret,
  hashSecret,
  verifySecret,
  verifyTotpCode,
} from '../crypto.ts';
import { type AppRequest, rateLimit, requireAuthAndPolicy } from '../middleware.ts';
import { isOrganizationWifiApprovedForIp, parseTrustedProxyCidrs } from '../network.ts';
import { lookupNetworkInfoByIp } from '../networkLookup.ts';
import { copyDefaultPoliciesToOrganization, seedOrganizationDefaults } from '../seed.ts';

export const authSecurityRouter = Router();

function isValidIanaTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function generateOrgCode(name: string): string {
  const slug =
    name
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 5) || 'ORG';
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `ORG-${slug}-${suffix}`;
}

// Public/auth session inspector (returns org memberships, active org, MFA posture & network posture)
authSecurityRouter.get(
  '/auth/me',
  requireAuthAndPolicy({ module: 'auth' }),
  async (req: AppRequest, res) => {
    try {
      const ctx = req.authContext!;

      const memberships = await db
        .select({
          membership: organizationMemberships,
          org: organizations,
        })
        .from(organizationMemberships)
        .innerJoin(organizations, eq(organizationMemberships.organizationId, organizations.id))
        .where(
          and(
            eq(organizationMemberships.userId, ctx.user.id),
            eq(organizationMemberships.isActive, true),
          ),
        )
        .orderBy(organizations.id);

      const userDevices = await db
        .select()
        .from(registeredDevices)
        .where(eq(registeredDevices.userId, ctx.user.id))
        .orderBy(desc(registeredDevices.createdAt));

      const proxyMode = parseTrustedProxyCidrs().mode;
      const orgNetworkTemplates =
        ctx.user.role === 'SUPER_ADMIN' && ctx.organization && ctx.session.mfaVerified
          ? await db
              .select({
                id: trustedNetworks.id,
                name: trustedNetworks.name,
                identifier: trustedNetworks.identifier,
              })
              .from(trustedNetworks)
              .where(
                and(
                  eq(trustedNetworks.organizationId, ctx.organization.id),
                  eq(trustedNetworks.status, 'active'),
                ),
              )
              .orderBy(trustedNetworks.id)
          : [];

      const ipIntel = await lookupNetworkInfoByIp(ctx.sourceIp);
      const organizationsWithWifiStatus = await Promise.all(
        memberships.map(async (m) => {
          const wifiCheck = ctx.proxyVerificationBlocked
            ? { approved: false, matchedNetworkName: null }
            : await isOrganizationWifiApprovedForIp({
                organizationId: m.org.id,
                sourceIp: ctx.sourceIp,
                userRole: m.membership.role,
              });
          return {
            id: m.org.id,
            code: m.org.code,
            name: m.org.name,
            timezone: m.org.timezone,
            role: m.membership.role,
            approvedOnCurrentWifi: wifiCheck.approved,
            matchedWifiName: wifiCheck.matchedNetworkName,
          };
        }),
      );

      res.json({
        user: ctx.user,
        employeeId: ctx.employeeId,
        requiresOrganization: !ctx.organization,
        activeOrganization: ctx.organization
          ? {
              id: ctx.organization.id,
              code: ctx.organization.code,
              name: ctx.organization.name,
              timezone: ctx.organization.timezone,
              role: ctx.user.role,
            }
          : null,
        organizations: organizationsWithWifiStatus,
        mfa: {
          enabled: ctx.user.mfaEnabled,
          enrolled: ctx.mfaEnrolled,
          required: ctx.mfaRequired,
          sessionVerified: ctx.session.mfaVerified,
          reauthenticatedAt: ctx.session.reauthenticatedAt,
        },
        network: {
          sourceIp: ctx.sourceIp,
          proxyMode,
          proxyVerified: ctx.proxyVerified,
          proxyVerificationBlocked: ctx.proxyVerificationBlocked,
          observedSocketIp:
            ctx.user.role === 'SUPER_ADMIN' && ctx.session.mfaVerified
              ? ctx.rawSocketIp
              : undefined,
          hasForwardingHeaders: ctx.hasForwardingHeaders,
          spoofAttemptDetected: ctx.spoofAttemptDetected,
          networkSwitchDetected: ctx.networkSwitchDetected,
          accessAllowed: ctx.networkAccessAllowed,
          isApprovedWifi: ctx.networkIsApprovedWifi,
          denialReason: ctx.networkDenialReason,
          matchedName: ctx.networkName,
          matchedIdentifier: ctx.networkIdentifier,
          profileCode: ctx.networkProfileCode,
          isReadOnly: ctx.networkIsReadOnly,
          allowedModules: ctx.networkAllowedModules,
          detectedNetworkName: ipIntel.detectedName,
          detectedIsp: ipIntel.isp,
          detectedOrg: ipIntel.org,
          detectedLocation: [ipIntel.city, ipIntel.country].filter(Boolean).join(', ') || null,
          deviceStatus: ctx.deviceAuthStatus,
          deviceRequired: true,
          enforceNetworkPolicy: ctx.organization?.enforceNetworkPolicy ?? true,
          unregisteredNetworkMode: ctx.organization?.unregisteredNetworkMode ?? 'block',
        },
        networkTemplates: orgNetworkTemplates,
        devices: userDevices,
        organization: ctx.organization
          ? {
              id: ctx.organization.id,
              code: ctx.organization.code,
              organizationName: ctx.organization.name,
              timezone: ctx.organization.timezone,
            }
          : null,
      });
    } catch (err) {
      console.error('GET /auth/me failed:', err);
      res.status(500).json({ error: 'Failed to inspect authenticated session.' });
    }
  },
);

const createOrgSchema = z.object({
  organizationName: z.string().min(2).max(120),
  timezone: z.string().min(3).max(80).refine(isValidIanaTimezone, 'Invalid IANA timezone.'),
  networkName: z.string().min(2).max(100).optional(),
  ssidLabel: z.string().max(80).optional(),
});

async function handleCreateOrganization(req: AppRequest, res: import('express').Response) {
  const parsed = createOrgSchema.safeParse(req.body);
  if (!parsed.success) {
    return res
      .status(400)
      .json({ error: 'Invalid organization configuration.', details: parsed.error.flatten() });
  }

  const ctx = req.authContext!;
  if (ctx.proxyVerificationBlocked) {
    return res.status(403).json({
      error:
        'Proxy client IP verification is unavailable; cannot auto-register Administrative Office WiFi.',
      code: 'PROXY_VERIFICATION_UNAVAILABLE',
    });
  }
  if (ctx.mfaEnrolled && !ctx.session.mfaVerified) {
    return res.status(403).json({
      error: 'Enter your 6-digit authentication code before creating an organization.',
      code: 'MFA_REQUIRED',
    });
  }

  const requestId = req.requestId || crypto.randomUUID();

  try {
    const ipIntel = await lookupNetworkInfoByIp(ctx.sourceIp);
    const resolvedNetworkName = (parsed.data.networkName?.trim() || ipIntel.detectedName).slice(
      0,
      100,
    );
    const resolvedSsidLabel = (
      parsed.data.ssidLabel?.trim() ||
      ipIntel.isp ||
      ipIntel.detectedName
    ).slice(0, 80);

    const newOrg = await db.transaction(async (tx) => {
      const orgCode = generateOrgCode(parsed.data.organizationName);
      const [createdOrg] = await tx
        .insert(organizations)
        .values({
          code: orgCode,
          name: parsed.data.organizationName.trim(),
          timezone: parsed.data.timezone,
          workStartTime: '09:00',
          workEndTime: '18:00',
          graceMinutes: 15,
          weeklyOffDays: ['Saturday', 'Sunday'],
          enforceNetworkPolicy: true,
          unregisteredNetworkMode: 'block',
          requireMfaForAdmins: true,
          requireMfaForAll: false,
          geminiModel: 'gemini-4-hydrogen',
          embeddingModel: 'gemini-embedding-2',
          createdByUserId: ctx.user.id,
        })
        .returning();

      await tx.insert(organizationMemberships).values({
        organizationId: createdOrg.id,
        userId: ctx.user.id,
        role: 'SUPER_ADMIN',
        isActive: true,
      });

      const [superRole] = await tx
        .select()
        .from(roles)
        .where(eq(roles.name, 'SUPER_ADMIN'))
        .limit(1);

      await tx
        .update(users)
        .set({
          activeOrganizationId: createdOrg.id,
          role: 'SUPER_ADMIN',
          roleId: superRole?.id ?? null,
          updatedAt: new Date(),
        })
        .where(eq(users.id, ctx.user.id));

      await tx
        .update(authenticationSessions)
        .set({ organizationId: createdOrg.id })
        .where(eq(authenticationSessions.id, ctx.session.id));

      const [mainProfile] = await tx
        .select()
        .from(networkProfiles)
        .where(eq(networkProfiles.code, 'MAIN_ADMINISTRATION'))
        .limit(1);

      if (mainProfile) {
        const isLoopback = ctx.sourceIp === '127.0.0.1' || ctx.sourceIp === '::1';
        const cidrs = isLoopback
          ? ['127.0.0.1/32', '::1/128']
          : [`${ctx.sourceIp}/${ctx.sourceIp.includes(':') ? '128' : '32'}`];

        const [netRow] = await tx
          .insert(trustedNetworks)
          .values({
            organizationId: createdOrg.id,
            name: resolvedNetworkName,
            identifier: `NET-ADMIN-${Date.now().toString(36).toUpperCase()}`,
            ssidLabel: resolvedSsidLabel,
            publicIp: ctx.sourceIp,
            cidrRanges: cidrs,
            vpnGatewayId: null,
            description:
              'Primary Administrative Office WiFi auto-detected and verified during organization creation.',
            category: 'corporate_hq',
            profileId: mainProfile.id,
            allowedModules: mainProfile.allowedModules,
            allowedRoles: mainProfile.allowedRoles,
            requiredMfaLevel: 'totp',
            requireRegisteredDevice: true,
            status: 'active',
            registeredByUserId: ctx.user.id,
            lastVerifiedAt: new Date(),
          })
          .returning();

        if (netRow && mainProfile.allowedModules.length > 0) {
          await tx.insert(networkPermissionRules).values(
            mainProfile.allowedModules.map((mod) => ({
              networkId: netRow.id,
              module: mod,
              canRead: true,
              canWrite: true,
              canApprove: true,
            })),
          );
        }
      }

      await seedOrganizationDefaults(tx, {
        organizationId: createdOrg.id,
        timezone: parsed.data.timezone,
        creatorUser: {
          id: ctx.user.id,
          email: ctx.user.email,
          displayName: ctx.user.displayName,
        },
      });

      return createdOrg;
    });

    void copyDefaultPoliciesToOrganization(newOrg.id).catch((policyErr) => {
      console.error('Background policy initialization error:', policyErr);
    });

    await recordAuditEvent({
      requestId,
      organizationId: newOrg.id,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'ORGANIZATION_CREATED',
      resource: 'organizations',
      resourceId: newOrg.id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
      details: {
        organizationName: newOrg.name,
        organizationCode: newOrg.code,
        networkName: resolvedNetworkName,
        isp: ipIntel.isp,
      },
    });

    res.status(201).json({ organization: newOrg });
  } catch (err) {
    console.error('Create organization error:', err);
    res.status(500).json({ error: 'Failed to create organization.' });
  }
}

// Always-enabled organization creation for authenticated users
authSecurityRouter.post(
  '/organizations/create',
  rateLimit(10, 60_000, 'org_create'),
  requireAuthAndPolicy({ module: 'auth', isWrite: true }),
  handleCreateOrganization,
);

// Preserve endpoint path for compatibility; delegates to multi-org creation
authSecurityRouter.post(
  '/bootstrap/claim-admin',
  rateLimit(10, 60_000, 'bootstrap'),
  requireAuthAndPolicy({ module: 'auth', isWrite: true }),
  handleCreateOrganization,
);

// Log in to / switch to an existing organization where the user is an active member (WiFi-First enforcement)
authSecurityRouter.post(
  '/organizations/select',
  rateLimit(20, 60_000, 'org_select'),
  requireAuthAndPolicy({ module: 'auth', isWrite: true }),
  async (req: AppRequest, res) => {
    const schema = z
      .object({
        organizationId: z.number().int().positive().optional(),
        code: z.string().min(3).max(40).optional(),
      })
      .refine((v) => Boolean(v.organizationId || v.code), 'Organization ID or code required.');
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Organization ID or code is required.' });
    }

    const ctx = req.authContext!;
    const requestId = req.requestId || crypto.randomUUID();
    if (ctx.proxyVerificationBlocked) {
      return res.status(403).json({
        error: 'Proxy client IP verification unavailable; access blocked (fail closed).',
        code: 'PROXY_VERIFICATION_UNAVAILABLE',
      });
    }

    const [targetOrg] = parsed.data.organizationId
      ? await db
          .select()
          .from(organizations)
          .where(eq(organizations.id, parsed.data.organizationId))
          .limit(1)
      : await db
          .select()
          .from(organizations)
          .where(eq(organizations.code, parsed.data.code!.trim().toUpperCase()))
          .limit(1);

    if (!targetOrg) {
      return res.status(404).json({ error: 'Organization not found.' });
    }

    const [membership] = await db
      .select()
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, targetOrg.id),
          eq(organizationMemberships.userId, ctx.user.id),
          eq(organizationMemberships.isActive, true),
        ),
      )
      .limit(1);

    if (!membership) {
      return res.status(403).json({
        error: `Your account (${ctx.user.email}) is not a member of ${targetOrg.name} (${targetOrg.code}). Ask its Super Administrator to add your email in Settings, or create a new organization.`,
      });
    }

    // WiFi-first gate: block unapproved networks BEFORE allowing entry or prompting for TOTP
    const wifiCheck = await isOrganizationWifiApprovedForIp({
      organizationId: targetOrg.id,
      sourceIp: ctx.sourceIp,
      userRole: membership.role,
    });
    if (!wifiCheck.approved) {
      await recordAuditEvent({
        requestId,
        organizationId: targetOrg.id,
        userId: ctx.user.id,
        userEmail: ctx.user.email,
        action: 'UNAPPROVED_NETWORK_ORG_SELECT_DENIED',
        resource: 'organizations',
        resourceId: targetOrg.id,
        outcome: 'denied',
        sourceIp: ctx.sourceIp,
        details: { organizationCode: targetOrg.code, role: membership.role },
      });
      return res.status(403).json({
        error: `Unapproved WiFi or hotspot detected (${ctx.sourceIp}). Access to ${targetOrg.name} is blocked before 6-digit verification on this network. Connect to an approved office WiFi to sign in.`,
        code: 'UNAPPROVED_NETWORK_BLOCKED',
        sourceIp: ctx.sourceIp,
      });
    }

    const [roleRow] = await db.select().from(roles).where(eq(roles.name, membership.role)).limit(1);

    await db
      .update(users)
      .set({
        activeOrganizationId: targetOrg.id,
        role: membership.role,
        roleId: roleRow?.id ?? null,
        updatedAt: new Date(),
      })
      .where(eq(users.id, ctx.user.id));

    await db
      .update(authenticationSessions)
      .set({ organizationId: targetOrg.id })
      .where(eq(authenticationSessions.id, ctx.session.id));

    await recordAuditEvent({
      requestId,
      organizationId: targetOrg.id,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'ORGANIZATION_SELECTED',
      resource: 'organizations',
      resourceId: targetOrg.id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
      details: { organizationCode: targetOrg.code, role: membership.role },
    });

    res.json({ organization: targetOrg, role: membership.role });
  },
);

async function ensureApprovedWifiForMfa(
  ctx: NonNullable<AppRequest['authContext']>,
  req: AppRequest,
  actionLabel: string,
  allowCreateOrgPurpose = false,
): Promise<{ status: number; code: string; error: string } | null> {
  const requestId = req.requestId || crypto.randomUUID();
  if (ctx.proxyVerificationBlocked) {
    return {
      status: 403,
      code: 'PROXY_VERIFICATION_UNAVAILABLE',
      error: 'Proxy client IP verification unavailable; verification blocked (fail closed).',
    };
  }
  if (ctx.organization && ctx.organization.enforceNetworkPolicy && !ctx.networkIsApprovedWifi) {
    await recordAuditEvent({
      requestId,
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'UNAPPROVED_NETWORK_MFA_DENIED',
      resource: 'mfa_factors',
      outcome: 'denied',
      sourceIp: ctx.sourceIp,
      details: { attemptedAction: actionLabel, profileCode: ctx.networkProfileCode },
    });
    return {
      status: 403,
      code: 'UNAPPROVED_NETWORK_BLOCKED',
      error: `Unapproved WiFi or hotspot detected (${ctx.sourceIp}). Connect to an approved office WiFi before entering your 6-digit verification code.`,
    };
  }
  if (!ctx.organizationId && !allowCreateOrgPurpose) {
    const existingMemberships = await db
      .select({
        organizationId: organizationMemberships.organizationId,
        role: organizationMemberships.role,
      })
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.userId, ctx.user.id),
          eq(organizationMemberships.isActive, true),
        ),
      );
    if (existingMemberships.length > 0) {
      let anyApproved = false;
      for (const mem of existingMemberships) {
        const check = await isOrganizationWifiApprovedForIp({
          organizationId: mem.organizationId,
          sourceIp: ctx.sourceIp,
          userRole: mem.role,
        });
        if (check.approved) {
          anyApproved = true;
          break;
        }
      }
      if (!anyApproved) {
        await recordAuditEvent({
          requestId,
          organizationId: null,
          userId: ctx.user.id,
          userEmail: ctx.user.email,
          action: 'UNAPPROVED_NETWORK_MFA_DENIED',
          resource: 'mfa_factors',
          outcome: 'denied',
          sourceIp: ctx.sourceIp,
          details: { attemptedAction: actionLabel, note: 'No organization membership approves current WiFi IP.' },
        });
        return {
          status: 403,
          code: 'UNAPPROVED_NETWORK_BLOCKED',
          error: `Unapproved WiFi or hotspot detected (${ctx.sourceIp}). Connect to an approved office WiFi before entering your 6-digit verification code.`,
        };
      }
    }
  }
  return null;
}

// MFA Enrollment (TOTP)
authSecurityRouter.post(
  '/auth/mfa/enroll',
  rateLimit(10, 60_000, 'mfa_enroll'),
  requireAuthAndPolicy({ module: 'auth', isWrite: true }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    const wifiBlock = await ensureApprovedWifiForMfa(ctx, req, 'mfa_enroll');
    if (wifiBlock) {
      return res.status(wifiBlock.status).json({ error: wifiBlock.error, code: wifiBlock.code });
    }
    // Require existing verified MFA before rotating an already-verified TOTP secret
    if (ctx.mfaEnrolled && !ctx.session.mfaVerified) {
      return res.status(403).json({
        error: 'Verify your current 6-digit authenticator code before re-enrolling MFA.',
        code: 'MFA_REQUIRED',
      });
    }

    try {
      const { base32, uri } = generateTotpSecret(ctx.user.email);
      const qrDataUrl = await QRCode.toDataURL(uri);
      const encrypted = encryptField(base32);

      await db
        .insert(mfaFactors)
        .values({
          userId: ctx.user.id,
          factorType: 'totp',
          secretEncrypted: encrypted,
          verified: false,
        })
        .onConflictDoUpdate({
          target: mfaFactors.userId,
          set: {
            secretEncrypted: encrypted,
            verified: false,
            enrolledAt: new Date(),
          },
        });

      await recordAuditEvent({
        requestId: req.requestId || crypto.randomUUID(),
        organizationId: ctx.organizationId,
        userId: ctx.user.id,
        userEmail: ctx.user.email,
        action: 'MFA_ENROLLMENT_INITIATED',
        resource: 'mfa_factors',
        outcome: 'success',
        sourceIp: ctx.sourceIp,
      });

      res.json({ qrDataUrl, manualSecret: base32, otpauthUri: uri });
    } catch (err) {
      console.error('MFA enroll error:', err);
      res.status(500).json({ error: 'Failed to generate MFA enrollment.' });
    }
  },
);

// MFA Verification + Single-Use Recovery Codes (WiFi-First Enforced)
authSecurityRouter.post(
  '/auth/mfa/verify',
  rateLimit(10, 60_000, 'mfa_verify'),
  requireAuthAndPolicy({ module: 'auth', isWrite: true }),
  async (req: AppRequest, res) => {
    const codeSchema = z.object({
      code: z.string().min(6).max(16),
      purpose: z.enum(['workspace_auth', 'create_organization']).optional(),
    });
    const parsed = codeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Valid 6-digit TOTP code required.' });
    }

    const ctx = req.authContext!;
    const wifiBlock = await ensureApprovedWifiForMfa(
      ctx,
      req,
      'mfa_verify',
      parsed.data.purpose === 'create_organization',
    );
    if (wifiBlock) {
      return res.status(wifiBlock.status).json({ error: wifiBlock.error, code: wifiBlock.code });
    }

    const requestId = req.requestId || crypto.randomUUID();
    try {
      const [factor] = await db
        .select()
        .from(mfaFactors)
        .where(eq(mfaFactors.userId, ctx.user.id))
        .limit(1);

      if (!factor) {
        return res.status(400).json({ error: 'MFA has not been enrolled for this account.' });
      }

      const secret = decryptField(factor.secretEncrypted);
      if (!secret || !verifyTotpCode(secret, parsed.data.code)) {
        await recordAuditEvent({
          requestId,
          organizationId: ctx.organizationId,
          userId: ctx.user.id,
          userEmail: ctx.user.email,
          action: 'MFA_VERIFICATION_FAILED',
          resource: 'mfa_factors',
          outcome: 'denied',
          sourceIp: ctx.sourceIp,
        });
        return res.status(400).json({ error: 'Invalid TOTP verification code.' });
      }

      let generatedCodes: string[] | null = null;
      await db.transaction(async (tx) => {
        const wasVerified = factor.verified;
        await tx
          .update(mfaFactors)
          .set({ verified: true, lastUsedAt: new Date() })
          .where(eq(mfaFactors.id, factor.id));

        await tx
          .update(users)
          .set({ mfaEnabled: true, updatedAt: new Date() })
          .where(eq(users.id, ctx.user.id));

        await tx
          .update(authenticationSessions)
          .set({ mfaVerified: true, reauthenticatedAt: new Date() })
          .where(eq(authenticationSessions.id, ctx.session.id));

        if (!wasVerified) {
          await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, ctx.user.id));
          generatedCodes = generateRecoveryCodes(8);
          for (const rc of generatedCodes) {
            await tx.insert(recoveryCodes).values({
              userId: ctx.user.id,
              codeHash: hashSecret(rc),
            });
          }
        }
      });

      await recordAuditEvent({
        requestId,
        organizationId: ctx.organizationId,
        userId: ctx.user.id,
        userEmail: ctx.user.email,
        action: 'MFA_VERIFICATION_SUCCEEDED',
        resource: 'mfa_factors',
        outcome: 'success',
        sourceIp: ctx.sourceIp,
      });

      res.json({ verified: true, recoveryCodes: generatedCodes });
    } catch (err) {
      console.error('MFA verify error:', err);
      res.status(500).json({ error: 'Failed to verify MFA code.' });
    }
  },
);

// Single-use recovery code verification (WiFi-First Enforced)
authSecurityRouter.post(
  '/auth/mfa/recovery',
  rateLimit(5, 60_000, 'mfa_recovery'),
  requireAuthAndPolicy({ module: 'auth', isWrite: true }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    const wifiBlock = await ensureApprovedWifiForMfa(ctx, req, 'mfa_recovery');
    if (wifiBlock) {
      return res.status(wifiBlock.status).json({ error: wifiBlock.error, code: wifiBlock.code });
    }

    const parsed = z.object({ recoveryCode: z.string().min(6) }).safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Recovery code required.' });
    }
    const requestId = req.requestId || crypto.randomUUID();

    try {
      const codes = await db
        .select()
        .from(recoveryCodes)
        .where(eq(recoveryCodes.userId, ctx.user.id));

      const matched = codes.find(
        (c) => !c.usedAt && verifySecret(parsed.data.recoveryCode.trim().toUpperCase(), c.codeHash),
      );

      if (!matched) {
        await recordAuditEvent({
          requestId,
          organizationId: ctx.organizationId,
          userId: ctx.user.id,
          userEmail: ctx.user.email,
          action: 'MFA_RECOVERY_CODE_FAILED',
          resource: 'recovery_codes',
          outcome: 'denied',
          sourceIp: ctx.sourceIp,
        });
        return res.status(400).json({ error: 'Invalid or already used recovery code.' });
      }

      await db.transaction(async (tx) => {
        await tx
          .update(recoveryCodes)
          .set({ usedAt: new Date() })
          .where(eq(recoveryCodes.id, matched.id));
        await tx
          .update(authenticationSessions)
          .set({ mfaVerified: true, reauthenticatedAt: new Date() })
          .where(eq(authenticationSessions.id, ctx.session.id));
      });

      await recordAuditEvent({
        requestId,
        organizationId: ctx.organizationId,
        userId: ctx.user.id,
        userEmail: ctx.user.email,
        action: 'MFA_RECOVERY_CODE_CONSUMED',
        resource: 'recovery_codes',
        resourceId: matched.id,
        outcome: 'success',
        sourceIp: ctx.sourceIp,
      });

      res.json({ verified: true });
    } catch (err) {
      console.error('Recovery code error:', err);
      res.status(500).json({ error: 'Failed to process recovery code.' });
    }
  },
);

authSecurityRouter.post(
  '/auth/logout',
  requireAuthAndPolicy({ module: 'auth', isWrite: true }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    await db
      .update(authenticationSessions)
      .set({ revokedAt: new Date() })
      .where(eq(authenticationSessions.id, ctx.session.id));

    await db
      .update(users)
      .set({ activeOrganizationId: null, updatedAt: new Date() })
      .where(eq(users.id, ctx.user.id));

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'SESSION_LOGOUT',
      resource: 'authentication_sessions',
      resourceId: ctx.session.id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
    });

    res.json({ loggedOut: true });
  },
);

// Immediately lock active session MFA upon client-detected WiFi / hotspot switch
authSecurityRouter.post(
  '/auth/session/lock-on-switch',
  rateLimit(30, 60_000, 'net_switch_lock'),
  requireAuthAndPolicy({ module: 'auth', isWrite: true }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    const trigger =
      typeof req.body?.trigger === 'string'
        ? req.body.trigger.slice(0, 64)
        : 'client_network_switch';

    await db
      .update(authenticationSessions)
      .set({
        mfaVerified: false,
        reauthenticatedAt: null,
        sourceIp: ctx.sourceIp,
      })
      .where(eq(authenticationSessions.id, ctx.session.id));

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'SESSION_NETWORK_SWITCH_LOCKED',
      resource: 'authentication_sessions',
      resourceId: ctx.session.id,
      outcome: 'denied',
      sourceIp: ctx.sourceIp,
      networkIdentifier: ctx.networkIdentifier,
      details: { trigger },
    });

    res.json({ locked: true, sourceIp: ctx.sourceIp });
  },
);

// Register additional WiFi IP ONLY from an already-approved Main Administration office WiFi (self-approval from unapproved WiFi is strictly disabled)
authSecurityRouter.post(
  '/networks/emergency-recovery',
  rateLimit(10, 60_000, 'net_recovery'),
  requireAuthAndPolicy({ module: 'network_security', allowedRoles: ['SUPER_ADMIN'], isWrite: true }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    if (!ctx.organizationId || ctx.user.role !== 'SUPER_ADMIN') {
      return res.status(403).json({ error: 'Super Administrator role in active organization required.' });
    }
    if (ctx.proxyVerificationBlocked) {
      return res.status(403).json({
        error:
          'Cannot register an unverified proxy socket IP. Configure TRUSTED_PROXY_CIDRS with your proxy CIDR first.',
        code: 'PROXY_VERIFICATION_UNAVAILABLE',
      });
    }
    if (!ctx.networkIsApprovedWifi || ctx.networkProfileCode !== 'MAIN_ADMINISTRATION') {
      return res.status(403).json({
        error:
          'New office WiFi approvals are only allowed from an already-approved Main Administration office WiFi.',
        code: 'UNAPPROVED_NETWORK_BLOCKED',
      });
    }
    if (ctx.mfaRequired && !ctx.session.mfaVerified) {
      return res.status(403).json({
        error: 'Session TOTP authentication required.',
        code: 'MFA_REQUIRED',
      });
    }

    const bodySchema = z.object({
      totpCode: z.string().optional(),
      name: z.string().min(2).max(100).optional(),
      ssidLabel: z.string().max(80).optional(),
      accessMode: z.enum(['viewing_only', 'hr_operations', 'main_admin']).optional(),
      cloneFromNetworkId: z.number().int().positive().optional(),
    });
    const parsed = bodySchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid network registration input.' });
    }

    const requestId = req.requestId || crypto.randomUUID();
    const { totpCode, name, ssidLabel, accessMode, cloneFromNetworkId } = parsed.data;

    const [factor] = await db
      .select()
      .from(mfaFactors)
      .where(eq(mfaFactors.userId, ctx.user.id))
      .limit(1);

    if (factor?.verified) {
      const secret = decryptField(factor.secretEncrypted);
      if (!totpCode || !secret || !verifyTotpCode(secret, totpCode)) {
        return res.status(403).json({
          error: 'Valid 6-digit TOTP code required for audited network registration.',
        });
      }
    }

    let profileId: number | null = null;
    let allowedModules: string[] = [];
    let allowedRoles: string[] = [];
    let requiredMfaLevel: 'none' | 'totp' | 'totp_reauth' = 'totp';
    let requireRegisteredDevice = false;
    let isReadOnly = false;
    let category: 'corporate_hq' | 'vpn_gateway' | 'branch_office' | 'monitoring_soc' = 'branch_office';

    if (cloneFromNetworkId) {
      const [sourceNet] = await db
        .select()
        .from(trustedNetworks)
        .where(
          and(
            eq(trustedNetworks.id, cloneFromNetworkId),
            eq(trustedNetworks.organizationId, ctx.organizationId),
          ),
        )
        .limit(1);
      if (!sourceNet) {
        return res.status(404).json({ error: 'Source template network not found in this organization.' });
      }
      const [sourceProf] = await db
        .select()
        .from(networkProfiles)
        .where(eq(networkProfiles.id, sourceNet.profileId))
        .limit(1);
      const sourceRules = await db
        .select()
        .from(networkPermissionRules)
        .where(eq(networkPermissionRules.networkId, sourceNet.id));
      profileId = sourceNet.profileId;
      allowedModules = sourceNet.allowedModules;
      allowedRoles = sourceNet.allowedRoles;
      requiredMfaLevel = sourceNet.requiredMfaLevel as 'none' | 'totp' | 'totp_reauth';
      requireRegisteredDevice = sourceNet.requireRegisteredDevice;
      isReadOnly =
        Boolean(sourceProf?.isReadOnly) ||
        (sourceRules.length > 0 && sourceRules.every((r) => !r.canWrite && !r.canApprove));
      category = sourceNet.category as typeof category;
    } else {
      const targetProfileCode =
        accessMode === 'viewing_only'
          ? 'MONITORING'
          : accessMode === 'hr_operations'
            ? 'HR_OPERATIONS'
            : 'MAIN_ADMINISTRATION';

      const [prof] = await db
        .select()
        .from(networkProfiles)
        .where(eq(networkProfiles.code, targetProfileCode))
        .limit(1);

      if (!prof) {
        return res.status(500).json({ error: `${targetProfileCode} profile missing.` });
      }

      profileId = prof.id;
      allowedModules = prof.allowedModules;
      allowedRoles = prof.allowedRoles;
      requiredMfaLevel = (prof.requiredMfaLevel as 'none' | 'totp' | 'totp_reauth') || 'totp';
      requireRegisteredDevice = prof.requireRegisteredDevice;
      isReadOnly = prof.isReadOnly;
      category = accessMode === 'viewing_only' ? 'monitoring_soc' : accessMode === 'hr_operations' ? 'branch_office' : 'corporate_hq';
    }

    const [created] = await db
      .insert(trustedNetworks)
      .values({
        organizationId: ctx.organizationId,
        name: (name?.trim() || (isReadOnly ? `Branch Viewing WiFi (${ctx.sourceIp})` : `Registered WiFi (${ctx.sourceIp})`)).slice(0, 100),
        identifier: `NET-WIFI-${Date.now().toString(36).toUpperCase()}`,
        ssidLabel: ssidLabel?.trim() || null,
        publicIp: ctx.sourceIp,
        cidrRanges: [`${ctx.sourceIp}/${ctx.sourceIp.includes(':') ? '128' : '32'}`],
        vpnGatewayId: null,
        description: isReadOnly
          ? 'Viewing-only WiFi gateway registered by verified Super Administrator.'
          : 'Trusted WiFi gateway registered by verified Super Administrator.',
        category,
        profileId,
        allowedModules,
        allowedRoles,
        requiredMfaLevel,
        requireRegisteredDevice,
        status: 'active',
        registeredByUserId: ctx.user.id,
        lastVerifiedAt: new Date(),
      })
      .returning();

    if (allowedModules.length > 0) {
      await db.insert(networkPermissionRules).values(
        allowedModules.map((mod) => ({
          networkId: created.id,
          module: mod,
          canRead: true,
          canWrite: !isReadOnly,
          canApprove: !isReadOnly,
        })),
      );
    }

    await recordAuditEvent({
      requestId,
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'EMERGENCY_NETWORK_RECOVERY',
      resource: 'trusted_networks',
      resourceId: created.id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
      networkIdentifier: created.identifier,
      details: { accessMode: accessMode || (cloneFromNetworkId ? 'cloned' : 'main_admin'), isReadOnly },
    });

    res.json({ network: created });
  },
);

// Users & RBAC (Scoped to Active Organization)
authSecurityRouter.get(
  '/users',
  requireAuthAndPolicy({ module: 'core', allowedRoles: ['SUPER_ADMIN', 'HR_MANAGER'] }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    const rows = await db
      .select({
        membership: organizationMemberships,
        user: users,
      })
      .from(organizationMemberships)
      .innerJoin(users, eq(organizationMemberships.userId, users.id))
      .where(eq(organizationMemberships.organizationId, ctx.organizationId!))
      .orderBy(desc(organizationMemberships.createdAt));

    const invites = await db
      .select()
      .from(organizationInvitations)
      .where(eq(organizationInvitations.organizationId, ctx.organizationId!))
      .orderBy(desc(organizationInvitations.createdAt));

    res.json({
      users: rows.map((r) => ({
        id: r.user.id,
        email: r.user.email,
        displayName: r.user.displayName,
        role: r.membership.role,
        isActive: r.membership.isActive,
        mfaEnabled: r.user.mfaEnabled,
        lastLoginAt: r.user.lastLoginAt,
        createdAt: r.membership.createdAt,
      })),
      invitations: invites,
    });
  },
);

authSecurityRouter.post(
  '/users/memberships',
  requireAuthAndPolicy({ module: 'settings', allowedRoles: ['SUPER_ADMIN'], isWrite: true }),
  async (req: AppRequest, res) => {
    const schema = z.object({
      email: z.string().email(),
      role: z.enum(['SUPER_ADMIN', 'HR_MANAGER', 'EMPLOYEE']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Valid email address and role required.' });
    }

    const ctx = req.authContext!;
    const targetEmail = parsed.data.email.trim().toLowerCase();

    const [existingUser] = await db
      .select()
      .from(users)
      .where(eq(users.email, targetEmail))
      .limit(1);

    if (existingUser) {
      await db
        .insert(organizationMemberships)
        .values({
          organizationId: ctx.organizationId!,
          userId: existingUser.id,
          role: parsed.data.role,
          isActive: true,
        })
        .onConflictDoUpdate({
          target: [organizationMemberships.organizationId, organizationMemberships.userId],
          set: { role: parsed.data.role, isActive: true },
        });

      await createNotification({
        organizationId: ctx.organizationId!,
        userId: existingUser.id,
        title: 'Added to Organization',
        message: `You were granted ${parsed.data.role} access in ${ctx.organization!.name} (${ctx.organization!.code}).`,
        category: 'security',
        linkModule: 'settings',
      });
    } else {
      await db
        .insert(organizationInvitations)
        .values({
          organizationId: ctx.organizationId!,
          email: targetEmail,
          role: parsed.data.role,
          invitedByUserId: ctx.user.id,
        })
        .onConflictDoUpdate({
          target: [organizationInvitations.organizationId, organizationInvitations.email],
          set: { role: parsed.data.role, invitedByUserId: ctx.user.id },
        });
    }

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'ORGANIZATION_MEMBER_ADDED',
      resource: 'organization_memberships',
      outcome: 'success',
      sourceIp: ctx.sourceIp,
      networkIdentifier: ctx.networkIdentifier,
      details: { email: targetEmail, role: parsed.data.role, pendingInvite: !existingUser },
    });

    res.status(201).json({
      added: true,
      pendingInvite: !existingUser,
      email: targetEmail,
      role: parsed.data.role,
    });
  },
);

authSecurityRouter.patch(
  '/users/:id/role',
  requireAuthAndPolicy({ module: 'settings', allowedRoles: ['SUPER_ADMIN'], isWrite: true }),
  async (req: AppRequest, res) => {
    const targetId = Number(req.params.id);
    const parsed = z.object({ role: z.enum(['SUPER_ADMIN', 'HR_MANAGER', 'EMPLOYEE']) }).safeParse(req.body);
    if (!parsed.success || !Number.isInteger(targetId)) {
      return res.status(400).json({ error: 'Valid user ID and role required.' });
    }

    const ctx = req.authContext!;
    const [updatedMembership] = await db
      .update(organizationMemberships)
      .set({ role: parsed.data.role })
      .where(
        and(
          eq(organizationMemberships.organizationId, ctx.organizationId!),
          eq(organizationMemberships.userId, targetId),
        ),
      )
      .returning();

    if (!updatedMembership) {
      return res.status(404).json({ error: 'User is not a member of this organization.' });
    }

    const [roleRow] = await db.select().from(roles).where(eq(roles.name, parsed.data.role)).limit(1);
    await db
      .update(users)
      .set({ role: parsed.data.role, roleId: roleRow?.id ?? null, updatedAt: new Date() })
      .where(and(eq(users.id, targetId), eq(users.activeOrganizationId, ctx.organizationId!)));

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'USER_ROLE_UPDATED',
      resource: 'organization_memberships',
      resourceId: targetId,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
      networkIdentifier: ctx.networkIdentifier,
      details: { newRole: parsed.data.role },
    });

    await createNotification({
      organizationId: ctx.organizationId!,
      userId: targetId,
      title: 'Role Permissions Updated',
      message: `Your role in ${ctx.organization!.name} has been updated to ${parsed.data.role}.`,
      category: 'security',
      linkModule: 'settings',
    });

    res.json({ membership: updatedMembership });
  },
);

// Network Security Center (Module 7 - SUPER_ADMIN)
authSecurityRouter.get(
  '/networks/profiles',
  requireAuthAndPolicy({ module: 'network_security', allowedRoles: ['SUPER_ADMIN'] }),
  async (_req, res) => {
    const profiles = await db.select().from(networkProfiles).orderBy(networkProfiles.id);
    res.json({ profiles });
  },
);

authSecurityRouter.post(
  '/networks/profiles',
  requireAuthAndPolicy({ module: 'network_security', allowedRoles: ['SUPER_ADMIN'], isWrite: true }),
  async (req: AppRequest, res) => {
    const schema = z.object({
      code: z.string().min(3).max(60),
      name: z.string().min(3).max(100),
      description: z.string().min(5).max(300),
      allowedModules: z.array(z.string()),
      allowedRoles: z.array(z.enum(['SUPER_ADMIN', 'HR_MANAGER', 'EMPLOYEE'])),
      requiredMfaLevel: z.enum(['none', 'totp', 'totp_reauth']),
      requireRegisteredDevice: z.boolean(),
      isReadOnly: z.boolean(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid network profile payload.' });
    }
    const ctx = req.authContext!;
    const code = `${parsed.data.code.toUpperCase().replace(/[^A-Z0-9_]/g, '_')}_${ctx.organizationId}`;
    const [created] = await db
      .insert(networkProfiles)
      .values({ ...parsed.data, code, isSystem: false })
      .returning();

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'NETWORK_PROFILE_CREATED',
      resource: 'network_profiles',
      resourceId: created.id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
      networkIdentifier: ctx.networkIdentifier,
    });

    res.status(201).json({ profile: created });
  },
);

authSecurityRouter.get(
  '/networks/lookup',
  requireAuthAndPolicy({ module: 'network_security', allowedRoles: ['SUPER_ADMIN'] }),
  async (req: AppRequest, res) => {
    const rawIp = typeof req.query.ip === 'string' ? req.query.ip.trim() : req.authContext!.sourceIp;
    const intel = await lookupNetworkInfoByIp(rawIp);
    res.json({ intel });
  },
);

authSecurityRouter.get(
  '/networks',
  requireAuthAndPolicy({ module: 'network_security', allowedRoles: ['SUPER_ADMIN'] }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    const rows = await db
      .select({
        network: trustedNetworks,
        profile: networkProfiles,
      })
      .from(trustedNetworks)
      .innerJoin(networkProfiles, eq(trustedNetworks.profileId, networkProfiles.id))
      .where(eq(trustedNetworks.organizationId, ctx.organizationId!))
      .orderBy(desc(trustedNetworks.createdAt));

    const netIds = rows.map((r) => r.network.id);
    const allRules =
      netIds.length > 0
        ? await db
            .select()
            .from(networkPermissionRules)
            .where(inArray(networkPermissionRules.networkId, netIds))
        : [];
    const rulesByNet = new Map<number, typeof allRules>();
    for (const rule of allRules) {
      const list = rulesByNet.get(rule.networkId) || [];
      list.push(rule);
      rulesByNet.set(rule.networkId, list);
    }

    const currentVerifiedIp = ctx.sourceIp;
    const proxyMode = parseTrustedProxyCidrs().mode;
    const currentNetworkIntel = await lookupNetworkInfoByIp(currentVerifiedIp);
    res.json({
      currentVerifiedIp,
      currentNetworkIntel,
      observedSocketIp: ctx.rawSocketIp,
      hasForwardingHeaders: ctx.hasForwardingHeaders,
      proxyMode,
      enforceNetworkPolicy: ctx.organization?.enforceNetworkPolicy ?? true,
      unregisteredNetworkMode: ctx.organization?.unregisteredNetworkMode ?? 'block',
      networks: rows.map((r) => {
        const netRules = rulesByNet.get(r.network.id) || [];
        const isReadOnly =
          r.profile.isReadOnly ||
          (netRules.length > 0 && netRules.every((rule) => !rule.canWrite && !rule.canApprove));
        return { ...r.network, isReadOnly, profile: r.profile };
      }),
    });
  },
);

const registerNetworkSchema = z.object({
  name: z.string().min(2).max(100),
  identifier: z.string().min(2).max(60),
  ssidLabel: z.string().max(80).optional(),
  publicIp: z.string().min(3).max(64),
  cidrRanges: z.array(z.string().min(3).max(64)).min(1),
  vpnGatewayId: z.string().max(80).optional(),
  description: z.string().min(3).max(300),
  category: z.enum(['corporate_hq', 'vpn_gateway', 'branch_office', 'monitoring_soc']),
  profileId: z.number().int().positive(),
  allowedModules: z.array(z.string()),
  allowedRoles: z.array(z.enum(['SUPER_ADMIN', 'HR_MANAGER', 'EMPLOYEE'])),
  requiredMfaLevel: z.enum(['none', 'totp', 'totp_reauth']),
  requireRegisteredDevice: z.boolean(),
  isReadOnly: z.boolean().optional(),
});

authSecurityRouter.post(
  '/networks',
  requireAuthAndPolicy({ module: 'network_security', allowedRoles: ['SUPER_ADMIN'], isWrite: true }),
  async (req: AppRequest, res) => {
    const parsed = registerNetworkSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid network registration input.', details: parsed.error.flatten() });
    }
    const ctx = req.authContext!;
    const { isReadOnly: requestedReadOnly, ...networkValues } = parsed.data;
    const [created] = await db
      .insert(trustedNetworks)
      .values({
        ...networkValues,
        organizationId: ctx.organizationId!,
        ssidLabel: networkValues.ssidLabel || null,
        vpnGatewayId: networkValues.vpnGatewayId || null,
        registeredByUserId: ctx.user.id,
        status: 'active',
        lastVerifiedAt: new Date(),
      })
      .returning();

    if (typeof requestedReadOnly === 'boolean' || networkValues.allowedModules.length > 0) {
      const [profileRow] = await db
        .select()
        .from(networkProfiles)
        .where(eq(networkProfiles.id, networkValues.profileId))
        .limit(1);
      const readOnlyMode = requestedReadOnly ?? profileRow?.isReadOnly ?? false;
      if (networkValues.allowedModules.length > 0) {
        await db.insert(networkPermissionRules).values(
          networkValues.allowedModules.map((mod) => ({
            networkId: created.id,
            module: mod,
            canRead: true,
            canWrite: !readOnlyMode,
            canApprove: !readOnlyMode,
          })),
        );
      }
    }

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'TRUSTED_NETWORK_REGISTERED',
      resource: 'trusted_networks',
      resourceId: created.id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
      networkIdentifier: created.identifier,
      details: {
        publicIp: created.publicIp,
        cidrRanges: created.cidrRanges,
        isReadOnly: requestedReadOnly ?? false,
      },
    });

    res.status(201).json({ network: created });
  },
);

authSecurityRouter.patch(
  '/networks/:id',
  requireAuthAndPolicy({ module: 'network_security', allowedRoles: ['SUPER_ADMIN'], isWrite: true }),
  async (req: AppRequest, res) => {
    const id = Number(req.params.id);
    const patchSchema = z.object({
      name: z.string().min(2).max(100).optional(),
      ssidLabel: z.string().max(80).nullable().optional(),
      publicIp: z.string().min(3).max(64).optional(),
      description: z.string().min(3).max(300).optional(),
      category: z.enum(['corporate_hq', 'vpn_gateway', 'branch_office', 'monitoring_soc']).optional(),
      status: z.enum(['active', 'disabled', 'revoked']).optional(),
      profileId: z.number().int().positive().optional(),
      allowedModules: z.array(z.string()).optional(),
      allowedRoles: z.array(z.enum(['SUPER_ADMIN', 'HR_MANAGER', 'EMPLOYEE'])).optional(),
      requireRegisteredDevice: z.boolean().optional(),
      requiredMfaLevel: z.enum(['none', 'totp', 'totp_reauth']).optional(),
      cidrRanges: z.array(z.string()).optional(),
      isReadOnly: z.boolean().optional(),
      verifyNow: z.boolean().optional(),
    });
    const parsed = patchSchema.safeParse(req.body);
    if (!parsed.success || !Number.isInteger(id)) {
      return res.status(400).json({ error: 'Invalid network update request.' });
    }

    const ctx = req.authContext!;
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (parsed.data.name) updates.name = parsed.data.name;
    if (parsed.data.ssidLabel !== undefined) updates.ssidLabel = parsed.data.ssidLabel;
    if (parsed.data.publicIp) updates.publicIp = parsed.data.publicIp;
    if (parsed.data.description) updates.description = parsed.data.description;
    if (parsed.data.category) updates.category = parsed.data.category;
    if (parsed.data.status) updates.status = parsed.data.status;
    if (parsed.data.profileId) updates.profileId = parsed.data.profileId;
    if (parsed.data.allowedModules) updates.allowedModules = parsed.data.allowedModules;
    if (parsed.data.allowedRoles) updates.allowedRoles = parsed.data.allowedRoles;
    if (typeof parsed.data.requireRegisteredDevice === 'boolean') {
      updates.requireRegisteredDevice = parsed.data.requireRegisteredDevice;
    }
    if (parsed.data.requiredMfaLevel) updates.requiredMfaLevel = parsed.data.requiredMfaLevel;
    if (parsed.data.cidrRanges) updates.cidrRanges = parsed.data.cidrRanges;
    if (parsed.data.verifyNow) updates.lastVerifiedAt = new Date();

    const [updated] = await db
      .update(trustedNetworks)
      .set(updates)
      .where(
        and(
          eq(trustedNetworks.id, id),
          eq(trustedNetworks.organizationId, ctx.organizationId!),
        ),
      )
      .returning();

    if (!updated) {
      return res.status(404).json({ error: 'Network not found in this organization.' });
    }

    if (typeof parsed.data.isReadOnly === 'boolean' || parsed.data.allowedModules) {
      const existingRules = await db
        .select()
        .from(networkPermissionRules)
        .where(eq(networkPermissionRules.networkId, id));
      const wasReadOnly =
        existingRules.length > 0 && existingRules.every((r) => !r.canWrite && !r.canApprove);
      const readOnlyMode = parsed.data.isReadOnly ?? wasReadOnly;
      const modulesToApply = parsed.data.allowedModules ?? updated.allowedModules;

      await db.delete(networkPermissionRules).where(eq(networkPermissionRules.networkId, id));
      if (modulesToApply.length > 0) {
        await db.insert(networkPermissionRules).values(
          modulesToApply.map((mod) => ({
            networkId: id,
            module: mod,
            canRead: true,
            canWrite: !readOnlyMode,
            canApprove: !readOnlyMode,
          })),
        );
      }
    }

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'TRUSTED_NETWORK_UPDATED',
      resource: 'trusted_networks',
      resourceId: updated.id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
      networkIdentifier: updated.identifier,
      details: { ...updates, isReadOnly: parsed.data.isReadOnly },
    });

    res.json({ network: updated });
  },
);

// Registered Devices
authSecurityRouter.get(
  '/devices',
  requireAuthAndPolicy({ module: 'core' }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    if (ctx.user.role === 'SUPER_ADMIN') {
      const members = await db
        .select({ userId: organizationMemberships.userId })
        .from(organizationMemberships)
        .where(eq(organizationMemberships.organizationId, ctx.organizationId!));
      const memberIds = members.map((m) => m.userId);
      const rows =
        memberIds.length > 0
          ? await db
              .select({
                device: registeredDevices,
                userEmail: users.email,
                userDisplayName: users.displayName,
              })
              .from(registeredDevices)
              .innerJoin(users, eq(registeredDevices.userId, users.id))
              .where(inArray(registeredDevices.userId, memberIds))
              .orderBy(desc(registeredDevices.createdAt))
          : [];
      return res.json({
        devices: rows.map((r) => ({
          ...r.device,
          userEmail: r.userEmail,
          userDisplayName: r.userDisplayName,
        })),
      });
    }
    const own = await db
      .select()
      .from(registeredDevices)
      .where(eq(registeredDevices.userId, ctx.user.id))
      .orderBy(desc(registeredDevices.createdAt));
    res.json({ devices: own });
  },
);

authSecurityRouter.post(
  '/devices/register',
  requireAuthAndPolicy({ module: 'auth', isWrite: true }),
  async (req: AppRequest, res) => {
    const schema = z.object({
      deviceName: z.string().min(2).max(100),
      credentialId: z.string().min(8).max(255),
      publicKeySpki: z.string().min(16).max(2048),
      transports: z.array(z.string()).default(['internal']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid device attestation payload.' });
    }
    const ctx = req.authContext!;
    if (!ctx.organizationId) {
      return res.status(403).json({
        error: 'Select or create an organization before registering a device key.',
        code: 'ORGANIZATION_REQUIRED',
      });
    }
    if (ctx.proxyVerificationBlocked) {
      return res.status(403).json({
        error: 'Proxy client IP verification is unavailable; device registration is blocked (fail closed).',
        code: 'PROXY_VERIFICATION_UNAVAILABLE',
      });
    }
    if (ctx.mfaRequired && !ctx.session.mfaVerified) {
      return res.status(403).json({
        error: 'Verify your 6-digit authenticator code before binding a device key.',
        code: 'MFA_REQUIRED',
      });
    }
    if (
      ctx.organization?.enforceNetworkPolicy &&
      (!ctx.networkName || ctx.networkProfileCode === 'UNREGISTERED_VIEW_ONLY')
    ) {
      return res.status(403).json({
        error: 'Connect from a registered trusted WiFi/network before registering a cryptographic device key.',
        code: 'NETWORK_ACCESS_DENIED',
      });
    }
    const status = ctx.user.role === 'SUPER_ADMIN' ? 'approved' : 'pending';

    const [created] = await db
      .insert(registeredDevices)
      .values({
        userId: ctx.user.id,
        deviceName: parsed.data.deviceName,
        credentialId: parsed.data.credentialId,
        publicKeySpki: parsed.data.publicKeySpki,
        transports: parsed.data.transports,
        userAgent: String(req.headers['user-agent'] || 'Unknown').slice(0, 240),
        status,
        approvedByUserId: status === 'approved' ? ctx.user.id : null,
        lastActiveAt: new Date(),
      })
      .returning();

    await db
      .update(authenticationSessions)
      .set({ deviceId: created.id })
      .where(eq(authenticationSessions.id, ctx.session.id));

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'DEVICE_REGISTERED',
      resource: 'registered_devices',
      resourceId: created.id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
      details: { deviceName: created.deviceName, status },
    });

    res.status(201).json({ device: created });
  },
);

authSecurityRouter.patch(
  '/devices/:id/status',
  requireAuthAndPolicy({ module: 'network_security', allowedRoles: ['SUPER_ADMIN'], isWrite: true }),
  async (req: AppRequest, res) => {
    const id = Number(req.params.id);
    const parsed = z.object({ status: z.enum(['approved', 'revoked']) }).safeParse(req.body);
    if (!parsed.success || !Number.isInteger(id)) {
      return res.status(400).json({ error: 'Valid device status required.' });
    }

    const ctx = req.authContext!;
    const [targetDevice] = await db
      .select()
      .from(registeredDevices)
      .where(eq(registeredDevices.id, id))
      .limit(1);
    if (!targetDevice) {
      return res.status(404).json({ error: 'Device not found.' });
    }
    const [membership] = await db
      .select()
      .from(organizationMemberships)
      .where(
        and(
          eq(organizationMemberships.organizationId, ctx.organizationId!),
          eq(organizationMemberships.userId, targetDevice.userId),
        ),
      )
      .limit(1);
    if (!membership) {
      return res.status(403).json({ error: 'Device owner is not in your organization.' });
    }

    const [updated] = await db
      .update(registeredDevices)
      .set({
        status: parsed.data.status,
        approvedByUserId: ctx.user.id,
      })
      .where(eq(registeredDevices.id, id))
      .returning();

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: `DEVICE_${parsed.data.status.toUpperCase()}`,
      resource: 'registered_devices',
      resourceId: id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
      networkIdentifier: ctx.networkIdentifier,
    });

    await createNotification({
      organizationId: ctx.organizationId,
      userId: updated.userId,
      title: `Device ${parsed.data.status === 'approved' ? 'Approved' : 'Revoked'}`,
      message: `Workstation "${updated.deviceName}" has been ${parsed.data.status} by Security Administration.`,
      category: 'security',
      linkModule: 'settings',
    });

    res.json({ device: updated });
  },
);

// Active Sessions & Audit Events (Scoped to Active Organization)
authSecurityRouter.get(
  '/sessions',
  requireAuthAndPolicy({ module: 'network_security', allowedRoles: ['SUPER_ADMIN'] }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    const rows = await db
      .select({
        session: authenticationSessions,
        userEmail: users.email,
        userRole: users.role,
      })
      .from(authenticationSessions)
      .innerJoin(users, eq(authenticationSessions.userId, users.id))
      .where(eq(authenticationSessions.organizationId, ctx.organizationId!))
      .orderBy(desc(authenticationSessions.createdAt))
      .limit(50);

    res.json({
      sessions: rows.map((r) => ({
        id: r.session.id,
        userEmail: r.userEmail,
        userRole: r.userRole,
        sourceIp: r.session.sourceIp,
        mfaVerified: r.session.mfaVerified,
        expiresAt: r.session.expiresAt,
        revokedAt: r.session.revokedAt,
        createdAt: r.session.createdAt,
      })),
    });
  },
);

authSecurityRouter.post(
  '/sessions/:id/revoke',
  requireAuthAndPolicy({ module: 'network_security', allowedRoles: ['SUPER_ADMIN'], isWrite: true }),
  async (req: AppRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      return res.status(400).json({ error: 'Invalid session ID.' });
    }
    const ctx = req.authContext!;
    const [updated] = await db
      .update(authenticationSessions)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(authenticationSessions.id, id),
          eq(authenticationSessions.organizationId, ctx.organizationId!),
        ),
      )
      .returning();

    if (!updated) {
      return res.status(404).json({ error: 'Session not found in this organization.' });
    }

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'SESSION_ADMIN_REVOKED',
      resource: 'authentication_sessions',
      resourceId: id,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
      networkIdentifier: ctx.networkIdentifier,
    });

    res.json({ session: updated });
  },
);

authSecurityRouter.get(
  '/audit',
  requireAuthAndPolicy({ module: 'network_security', allowedRoles: ['SUPER_ADMIN'] }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    const outcomeFilter = typeof req.query.outcome === 'string' ? req.query.outcome : null;
    const rows = outcomeFilter
      ? await db
          .select()
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.organizationId, ctx.organizationId!),
              eq(auditEvents.outcome, outcomeFilter),
            ),
          )
          .orderBy(desc(auditEvents.id))
          .limit(100)
      : await db
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.organizationId, ctx.organizationId!))
          .orderBy(desc(auditEvents.id))
          .limit(100);
    res.json({ events: rows });
  },
);

// Notifications (Scoped to User + Organization)
authSecurityRouter.get(
  '/notifications',
  requireAuthAndPolicy({ module: 'notifications' }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    const rows = await db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, ctx.user.id),
          or(
            eq(notifications.organizationId, ctx.organizationId!),
            isNull(notifications.organizationId),
          ),
        ),
      )
      .orderBy(desc(notifications.createdAt))
      .limit(40);
    res.json({ notifications: rows });
  },
);

authSecurityRouter.patch(
  '/notifications/:id/read',
  requireAuthAndPolicy({ module: 'notifications', isWrite: true }),
  async (req: AppRequest, res) => {
    const ctx = req.authContext!;
    const id = Number(req.params.id);
    const [existing] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.id, id))
      .limit(1);
    if (!existing || existing.userId !== ctx.user.id) {
      return res.status(404).json({ error: 'Notification not found.' });
    }
    const [updated] = await db
      .update(notifications)
      .set({ isRead: true })
      .where(eq(notifications.id, id))
      .returning();
    res.json({ notification: updated });
  },
);

// Organization Settings (Scoped to Active Organization)
authSecurityRouter.get(
  '/settings',
  requireAuthAndPolicy({ module: 'core' }),
  async (req: AppRequest, res) => {
    const org = req.authContext!.organization!;
    res.json({
      settings: {
        id: org.id,
        code: org.code,
        organizationName: org.name,
        timezone: org.timezone,
        workStartTime: org.workStartTime,
        workEndTime: org.workEndTime,
        graceMinutes: org.graceMinutes,
        enforceNetworkPolicy: org.enforceNetworkPolicy,
        unregisteredNetworkMode: org.unregisteredNetworkMode,
        requireMfaForAdmins: org.requireMfaForAdmins,
        requireMfaForAll: org.requireMfaForAll,
      },
    });
  },
);

authSecurityRouter.patch(
  '/settings',
  requireAuthAndPolicy({ module: 'settings', allowedRoles: ['SUPER_ADMIN'], isWrite: true }),
  async (req: AppRequest, res) => {
    const schema = z.object({
      organizationName: z.string().min(2).max(120).optional(),
      timezone: z
        .string()
        .min(3)
        .max(80)
        .refine(isValidIanaTimezone, 'Invalid IANA timezone.')
        .optional(),
      workStartTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
      workEndTime: z.string().regex(/^\d{2}:\d{2}$/).optional(),
      graceMinutes: z.number().int().min(0).max(120).optional(),
      enforceNetworkPolicy: z.boolean().optional(),
      unregisteredNetworkMode: z.enum(['block', 'viewing_only']).optional(),
      requireMfaForAdmins: z.boolean().optional(),
      requireMfaForAll: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid organization settings.' });
    }

    const ctx = req.authContext!;
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (parsed.data.organizationName !== undefined) updates.name = parsed.data.organizationName;
    if (parsed.data.timezone !== undefined) updates.timezone = parsed.data.timezone;
    if (parsed.data.workStartTime !== undefined) updates.workStartTime = parsed.data.workStartTime;
    if (parsed.data.workEndTime !== undefined) updates.workEndTime = parsed.data.workEndTime;
    if (parsed.data.graceMinutes !== undefined) updates.graceMinutes = parsed.data.graceMinutes;
    if (parsed.data.enforceNetworkPolicy !== undefined) updates.enforceNetworkPolicy = parsed.data.enforceNetworkPolicy;
    if (parsed.data.unregisteredNetworkMode !== undefined) updates.unregisteredNetworkMode = parsed.data.unregisteredNetworkMode;
    if (parsed.data.requireMfaForAdmins !== undefined) updates.requireMfaForAdmins = parsed.data.requireMfaForAdmins;
    if (parsed.data.requireMfaForAll !== undefined) updates.requireMfaForAll = parsed.data.requireMfaForAll;

    const [updated] = await db
      .update(organizations)
      .set(updates)
      .where(eq(organizations.id, ctx.organizationId!))
      .returning();

    await recordAuditEvent({
      requestId: req.requestId || crypto.randomUUID(),
      organizationId: ctx.organizationId,
      userId: ctx.user.id,
      userEmail: ctx.user.email,
      action: 'ORGANIZATION_SETTINGS_UPDATED',
      resource: 'organizations',
      resourceId: ctx.organizationId,
      outcome: 'success',
      sourceIp: ctx.sourceIp,
      networkIdentifier: ctx.networkIdentifier,
      details: parsed.data,
    });

    res.json({
      settings: {
        id: updated.id,
        code: updated.code,
        organizationName: updated.name,
        timezone: updated.timezone,
        workStartTime: updated.workStartTime,
        workEndTime: updated.workEndTime,
        graceMinutes: updated.graceMinutes,
        enforceNetworkPolicy: updated.enforceNetworkPolicy,
        unregisteredNetworkMode: updated.unregisteredNetworkMode,
        requireMfaForAdmins: updated.requireMfaForAdmins,
        requireMfaForAll: updated.requireMfaForAll,
      },
    });
  },
);
