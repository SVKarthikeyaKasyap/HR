import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { and, eq } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db } from '../db/index.ts';
import {
  authenticationSessions,
  employees,
  mfaFactors,
  organizationInvitations,
  organizationMemberships,
  organizations,
  roles,
  users,
} from '../db/schema.ts';
import { recordAuditEvent } from './audit.ts';
import { sha256Hex } from './crypto.ts';
import {
  evaluateNetworkAccess,
  getVerifiedSourceIp,
  isUnverifiedProxiedLoopback,
} from './network.ts';

export interface AuthenticatedContext {
  user: {
    id: number;
    uid: string;
    email: string;
    displayName: string;
    role: string;
    isActive: boolean;
    mfaEnabled: boolean;
  };
  organizationId: number | null;
  organization: {
    id: number;
    code: string;
    name: string;
    timezone: string;
    workStartTime: string;
    workEndTime: string;
    graceMinutes: number;
    enforceNetworkPolicy: boolean;
    unregisteredNetworkMode: string;
    requireMfaForAdmins: boolean;
    requireMfaForAll: boolean;
  } | null;
  employeeId: number | null;
  session: {
    id: number;
    mfaVerified: boolean;
    reauthenticatedAt: Date | null;
  };
  mfaEnrolled: boolean;
  mfaRequired: boolean;
  sourceIp: string;
  rawSocketIp: string;
  hasForwardingHeaders: boolean;
  proxyVerified: boolean;
  proxyVerificationBlocked: boolean;
  spoofAttemptDetected: boolean;
  networkSwitchDetected: boolean;
  networkName: string | null;
  networkIdentifier: string | null;
  networkProfileCode: string | null;
  networkIsReadOnly: boolean;
  networkAllowedModules: string[];
  networkAccessAllowed: boolean;
  networkIsApprovedWifi: boolean;
  networkDenialReason: string | null;
  deviceCredentialId: string | null;
  deviceAuthStatus: 'verified' | 'not_required' | 'missing' | 'pending' | 'revoked' | 'signature_invalid';
}

export interface AppRequest extends Request {
  requestId?: string;
  authContext?: AuthenticatedContext;
}

export function requestIdMiddleware(req: AppRequest, res: Response, next: NextFunction) {
  const reqId = crypto.randomUUID();
  req.requestId = reqId;
  res.setHeader('X-Request-Id', reqId);
  next();
}

// Sliding-window in-memory rate limiter
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(maxRequests: number, windowMs: number, bucketPrefix: string) {
  return (req: AppRequest, res: Response, next: NextFunction) => {
    const { sourceIp, verificationUnavailable } = getVerifiedSourceIp(req);
    const key = `${bucketPrefix}:${verificationUnavailable || !sourceIp ? 'unverified' : sourceIp}`;
    const now = Date.now();
    const existing = rateBuckets.get(key);

    if (!existing || existing.resetAt < now) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }

    if (existing.count >= maxRequests) {
      return res.status(429).json({
        error: 'Rate limit exceeded. Please wait briefly before retrying.',
      });
    }

    existing.count += 1;
    return next();
  };
}

// Origin verification for state-changing requests
export function verifyOriginMiddleware(req: AppRequest, res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return next();
  }
  const origin = req.headers.origin;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      const expectedHosts = String(host)
        .split(',')
        .map((h) => h.trim());
      if (!expectedHosts.includes(originHost)) {
        return res.status(403).json({ error: 'Origin verification failed.' });
      }
    } catch {
      return res.status(403).json({ error: 'Malformed Origin header.' });
    }
  }
  next();
}

const lastSpoofAuditByIp = new Map<string, number>();

export function requireAuthAndPolicy(options: {
  module: string;
  allowedRoles?: string[];
  isWrite?: boolean;
}) {
  return async (req: AppRequest, res: Response, next: NextFunction) => {
    const requestId = req.requestId || crypto.randomUUID();
    const {
      sourceIp,
      rawSocketIp,
      hasForwardingHeaders,
      proxyVerified,
      spoofAttemptDetected,
      verificationUnavailable,
      reason: verificationError,
    } = getVerifiedSourceIp(req);

    if (verificationUnavailable) {
      await recordAuditEvent({
        requestId,
        action: 'PROXY_VERIFICATION_UNAVAILABLE',
        resource: options.module,
        outcome: 'denied',
        sourceIp: sourceIp || 'UNVERIFIED',
        details: { path: req.path, reason: verificationError },
      });
      return res.status(403).json({
        error: verificationError || 'Proxy/client IP verification unavailable.',
        code: 'PROXY_VERIFICATION_UNAVAILABLE',
      });
    }

    if (spoofAttemptDetected) {
      const now = Date.now();
      const key = sourceIp || 'unverified';
      const last = lastSpoofAuditByIp.get(key) || 0;
      if (now - last > 10 * 60_000) {
        lastSpoofAuditByIp.set(key, now);
        await recordAuditEvent({
          requestId,
          action: 'SPOOFED_FORWARDING_HEADER_DETECTED',
          resource: options.module,
          outcome: 'denied',
          sourceIp: key,
          details: { path: req.path, note: 'Forwarded IP header ignored (untrusted peer or TRUSTED_PROXY_CIDRS unset).' },
        });
      }
    }

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication token required.' });
    }

    const idToken = authHeader.slice('Bearer '.length).trim();
    if (!idToken) {
      return res.status(401).json({ error: 'Authentication token missing.' });
    }

    try {
      const decoded = await adminAuth.verifyIdToken(idToken);
      const email = (decoded.email || `${decoded.uid}@unknown.local`).toLowerCase();
      const displayName = decoded.name || email.split('@')[0];

      // Upsert user safely
      let [userRow] = await db.select().from(users).where(eq(users.uid, decoded.uid)).limit(1);
      if (!userRow) {
        const [empRole] = await db
          .select()
          .from(roles)
          .where(eq(roles.name, 'EMPLOYEE'))
          .limit(1);

        const inserted = await db
          .insert(users)
          .values({
            uid: decoded.uid,
            email,
            displayName,
            role: 'EMPLOYEE',
            roleId: empRole?.id ?? null,
            activeOrganizationId: null,
            lastLoginAt: new Date(),
          })
          .onConflictDoUpdate({
            target: users.uid,
            set: {
              email,
              displayName,
              lastLoginAt: new Date(),
            },
          })
          .returning();
        userRow = inserted[0];
      }

      if (!userRow.isActive) {
        await recordAuditEvent({
          requestId,
          organizationId: userRow.activeOrganizationId,
          userId: userRow.id,
          userEmail: userRow.email,
          action: 'INACTIVE_ACCOUNT_ACCESS_ATTEMPT',
          resource: options.module,
          outcome: 'denied',
          sourceIp,
        });
        return res.status(403).json({ error: 'User account is deactivated.' });
      }

      // Accept any pending organization invitations matching this verified Google email
      const pendingInvites = await db
        .select()
        .from(organizationInvitations)
        .where(eq(organizationInvitations.email, userRow.email.toLowerCase()));
      if (pendingInvites.length > 0) {
        for (const inv of pendingInvites) {
          await db
            .insert(organizationMemberships)
            .values({
              organizationId: inv.organizationId,
              userId: userRow.id,
              role: inv.role,
              isActive: true,
            })
            .onConflictDoNothing();
          await db
            .delete(organizationInvitations)
            .where(eq(organizationInvitations.id, inv.id));
        }
      }

      // Resolve active organization & membership role
      let activeOrg: typeof organizations.$inferSelect | null = null;
      let effectiveRole = 'EMPLOYEE';
      if (userRow.activeOrganizationId) {
        const [membershipRow] = await db
          .select({
            membership: organizationMemberships,
            org: organizations,
          })
          .from(organizationMemberships)
          .innerJoin(organizations, eq(organizationMemberships.organizationId, organizations.id))
          .where(
            and(
              eq(organizationMemberships.organizationId, userRow.activeOrganizationId),
              eq(organizationMemberships.userId, userRow.id),
              eq(organizationMemberships.isActive, true),
            ),
          )
          .limit(1);

        if (membershipRow) {
          activeOrg = membershipRow.org;
          effectiveRole = membershipRow.membership.role;
        } else {
          await db
            .update(users)
            .set({ activeOrganizationId: null, updatedAt: new Date() })
            .where(eq(users.id, userRow.id));
          userRow = { ...userRow, activeOrganizationId: null };
        }
      }

      // Resolve linked employee record scoped to active organization
      let empRow: typeof employees.$inferSelect | undefined;
      if (activeOrg) {
        [empRow] = await db
          .select()
          .from(employees)
          .where(
            and(
              eq(employees.organizationId, activeOrg.id),
              eq(employees.userId, userRow.id),
            ),
          )
          .limit(1);
        if (!empRow) {
          const [byEmail] = await db
            .select()
            .from(employees)
            .where(
              and(
                eq(employees.organizationId, activeOrg.id),
                eq(employees.email, userRow.email.toLowerCase()),
              ),
            )
            .limit(1);
          if (byEmail) {
            await db
              .update(employees)
              .set({ userId: userRow.id })
              .where(eq(employees.id, byEmail.id));
            empRow = byEmail;
          }
        }
      }

      // Session tracking via session token hash derived from X-Session-Id header
      const sessionKeyHeader = req.headers['x-session-id'];
      const sessionTokenHash = sha256Hex(
        typeof sessionKeyHeader === 'string' && sessionKeyHeader.length >= 16
          ? `${userRow.uid}:${sessionKeyHeader}`
          : `${userRow.uid}:primary`,
      );

      let [sessionRow] = await db
        .select()
        .from(authenticationSessions)
        .where(eq(authenticationSessions.sessionTokenHash, sessionTokenHash))
        .limit(1);

      if (sessionRow && sessionRow.revokedAt) {
        return res.status(401).json({ error: 'Session has been revoked. Please sign in again.' });
      }

      if (!sessionRow) {
        const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000);
        const insertedSession = await db
          .insert(authenticationSessions)
          .values({
            organizationId: activeOrg?.id ?? null,
            userId: userRow.id,
            sessionTokenHash,
            sourceIp,
            mfaVerified: false,
            expiresAt,
          })
          .onConflictDoNothing()
          .returning();
        sessionRow = insertedSession[0];
        if (!sessionRow) {
          const [refetched] = await db
            .select()
            .from(authenticationSessions)
            .where(eq(authenticationSessions.sessionTokenHash, sessionTokenHash))
            .limit(1);
          sessionRow = refetched;
        }
      }

      let networkSwitchDetected = false;
      if (sessionRow && sessionRow.sourceIp !== sourceIp) {
        networkSwitchDetected = true;
        const wasVerified = sessionRow.mfaVerified;
        await db
          .update(authenticationSessions)
          .set({
            sourceIp,
            mfaVerified: false,
            reauthenticatedAt: null,
          })
          .where(eq(authenticationSessions.id, sessionRow.id));
        sessionRow = {
          ...sessionRow,
          sourceIp,
          mfaVerified: false,
          reauthenticatedAt: null,
        };
        if (wasVerified) {
          await recordAuditEvent({
            requestId,
            organizationId: activeOrg?.id ?? null,
            userId: userRow.id,
            userEmail: userRow.email,
            action: 'SESSION_IP_CHANGED_LOCKED',
            resource: 'authentication_sessions',
            resourceId: sessionRow.id,
            outcome: 'denied',
            sourceIp,
            details: { note: 'Session MFA locked due to network/IP change.' },
          });
        }
      }

      if (sessionRow && sessionRow.expiresAt < new Date()) {
        return res.status(401).json({ error: 'Session expired. Please refresh your login.' });
      }

      if (activeOrg && sessionRow && sessionRow.organizationId !== activeOrg.id) {
        await db
          .update(authenticationSessions)
          .set({ organizationId: activeOrg.id })
          .where(eq(authenticationSessions.id, sessionRow.id));
        sessionRow = { ...sessionRow, organizationId: activeOrg.id };
      }

      // Check MFA factor status
      const [mfaRow] = await db
        .select()
        .from(mfaFactors)
        .where(eq(mfaFactors.userId, userRow.id))
        .limit(1);

      const mfaEnrolled = Boolean(mfaRow?.verified);
      const mfaVerifiedInSession = Boolean(sessionRow?.mfaVerified);
      const mfaRequired = Boolean(
        mfaEnrolled ||
          userRow.mfaEnabled ||
          (activeOrg &&
            ((effectiveRole === 'SUPER_ADMIN' && activeOrg.requireMfaForAdmins) ||
              activeOrg.requireMfaForAll)),
      );

      const deviceCredentialId =
        typeof req.headers['x-device-credential-id'] === 'string'
          ? req.headers['x-device-credential-id'].trim()
          : null;
      const deviceTimestamp =
        typeof req.headers['x-device-timestamp'] === 'string'
          ? req.headers['x-device-timestamp'].trim()
          : null;
      const deviceSignature =
        typeof req.headers['x-device-signature'] === 'string'
          ? req.headers['x-device-signature'].trim()
          : null;

      // Enforce organization selection & strict session MFA on all non-auth routes
      if (options.module !== 'auth') {
        if (!activeOrg) {
          return res.status(403).json({
            error: 'Please select or create an organization to continue.',
            code: 'ORGANIZATION_REQUIRED',
          });
        }

        if (mfaRequired && !mfaVerifiedInSession) {
          await recordAuditEvent({
            requestId,
            organizationId: activeOrg.id,
            userId: userRow.id,
            userEmail: userRow.email,
            action: 'MFA_SESSION_VERIFICATION_REQUIRED',
            resource: options.module,
            outcome: 'denied',
            sourceIp,
            details: { mfaEnrolled },
          });
          return res.status(403).json({
            error: 'Two-factor authentication code is required for this login session.',
            code: 'MFA_REQUIRED',
            mfaEnrolled,
          });
        }

        // Role check (network policy can never elevate role privileges)
        if (options.allowedRoles && !options.allowedRoles.includes(effectiveRole)) {
          await recordAuditEvent({
            requestId,
            organizationId: activeOrg.id,
            userId: userRow.id,
            userEmail: userRow.email,
            action: 'UNAUTHORIZED_ROLE_ACCESS',
            resource: options.module,
            outcome: 'denied',
            sourceIp,
            details: { requiredRoles: options.allowedRoles, userRole: effectiveRole },
          });
          return res.status(403).json({
            error: `Insufficient permissions for ${options.module}. Required role: ${options.allowedRoles.join(' or ')}.`,
          });
        }
      }

      const isWriteOp =
        options.isWrite ?? ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);

      const baseProxyBlocked =
        isUnverifiedProxiedLoopback({
          proxyVerified,
          spoofAttemptDetected,
          hasForwardingHeaders,
          sourceIp,
        }) || verificationUnavailable;

      if (options.module !== 'core' && options.module !== 'auth') {
        const netEval = await evaluateNetworkAccess({
          sourceIp,
          spoofAttemptDetected,
          proxyVerified,
          hasForwardingHeaders,
          verificationUnavailable,
          verificationError,
          organizationId: activeOrg!.id,
          userId: userRow.id,
          userRole: effectiveRole,
          module: options.module,
          isWriteOperation: isWriteOp,
          mfaVerifiedInSession,
          deviceCredentialId,
          deviceTimestamp,
          deviceSignature,
          requestMethod: req.method,
          requestPath: req.originalUrl,
        });

        if (!netEval.allowed) {
          await recordAuditEvent({
            requestId,
            organizationId: activeOrg!.id,
            userId: userRow.id,
            userEmail: userRow.email,
            action: netEval.proxyVerificationBlocked
              ? 'PROXY_VERIFICATION_UNAVAILABLE'
              : netEval.deviceStatus === 'signature_invalid'
                ? 'DEVICE_SIGNATURE_INVALID'
                : 'NETWORK_POLICY_DENIED',
            resource: options.module,
            outcome: 'denied',
            sourceIp,
            networkIdentifier: netEval.matchedNetwork?.identifier ?? 'UNREGISTERED',
            details: {
              reason: netEval.reason,
              deviceStatus: netEval.deviceStatus,
              proxyVerificationBlocked: Boolean(netEval.proxyVerificationBlocked),
            },
          });
          return res.status(403).json({
            error: netEval.reason,
            code: netEval.proxyVerificationBlocked
              ? 'PROXY_VERIFICATION_UNAVAILABLE'
              : 'NETWORK_ACCESS_DENIED',
            sourceIp,
            deviceStatus: netEval.deviceStatus,
            proxyVerificationBlocked: Boolean(netEval.proxyVerificationBlocked),
          });
        }

        req.authContext = {
          user: {
            id: userRow.id,
            uid: userRow.uid,
            email: userRow.email,
            displayName: userRow.displayName,
            role: effectiveRole,
            isActive: userRow.isActive,
            mfaEnabled: userRow.mfaEnabled,
          },
          organizationId: activeOrg!.id,
          organization: activeOrg,
          employeeId: empRow?.id ?? null,
          session: {
            id: sessionRow.id,
            mfaVerified: mfaVerifiedInSession,
            reauthenticatedAt: sessionRow.reauthenticatedAt,
          },
          mfaEnrolled,
          mfaRequired,
          sourceIp,
          rawSocketIp,
          hasForwardingHeaders,
          proxyVerified,
          proxyVerificationBlocked: Boolean(netEval.proxyVerificationBlocked),
          spoofAttemptDetected,
          networkSwitchDetected,
          networkName: netEval.matchedNetwork?.name ?? null,
          networkIdentifier: netEval.matchedNetwork?.identifier ?? null,
          networkProfileCode: netEval.matchedNetwork?.profileCode ?? null,
          networkIsReadOnly: netEval.matchedNetwork?.isReadOnly ?? false,
          networkAllowedModules: netEval.matchedNetwork?.allowedModules ?? [],
          networkAccessAllowed: true,
          networkIsApprovedWifi:
            !activeOrg!.enforceNetworkPolicy ||
            Boolean(
              netEval.matchedNetwork &&
                netEval.matchedNetwork.id > 0 &&
                netEval.matchedNetwork.profileCode !== 'UNREGISTERED_VIEW_ONLY' &&
                netEval.matchedNetwork.profileCode !== 'UNREGISTERED_NETWORK',
            ),
          networkDenialReason: null,
          deviceCredentialId,
          deviceAuthStatus: netEval.deviceStatus,
        };
      } else {
        const netEval = activeOrg
          ? await evaluateNetworkAccess({
              sourceIp,
              spoofAttemptDetected,
              proxyVerified,
              hasForwardingHeaders,
              verificationUnavailable,
              verificationError,
              organizationId: activeOrg.id,
              userId: userRow.id,
              userRole: effectiveRole,
              module: 'core',
              isWriteOperation: false,
              mfaVerifiedInSession,
              deviceCredentialId,
              deviceTimestamp,
              deviceSignature,
              requestMethod: req.method,
              requestPath: req.originalUrl,
            })
          : null;

        const effectiveProxyBlocked = netEval
          ? Boolean(netEval.proxyVerificationBlocked)
          : baseProxyBlocked;

        const isApprovedWifi = activeOrg
          ? !activeOrg.enforceNetworkPolicy ||
            Boolean(
              netEval?.matchedNetwork &&
                netEval.matchedNetwork.id > 0 &&
                netEval.matchedNetwork.profileCode !== 'UNREGISTERED_VIEW_ONLY' &&
                netEval.matchedNetwork.profileCode !== 'UNREGISTERED_NETWORK',
            )
          : !baseProxyBlocked;

        const isDeviceHoldOnly = Boolean(
          netEval &&
            !netEval.allowed &&
            !netEval.proxyVerificationBlocked &&
            isApprovedWifi &&
            ['missing', 'pending', 'revoked', 'signature_invalid'].includes(netEval.deviceStatus),
        );

        req.authContext = {
          user: {
            id: userRow.id,
            uid: userRow.uid,
            email: userRow.email,
            displayName: userRow.displayName,
            role: effectiveRole,
            isActive: userRow.isActive,
            mfaEnabled: userRow.mfaEnabled,
          },
          organizationId: activeOrg?.id ?? null,
          organization: activeOrg,
          employeeId: empRow?.id ?? null,
          session: {
            id: sessionRow.id,
            mfaVerified: mfaVerifiedInSession,
            reauthenticatedAt: sessionRow.reauthenticatedAt,
          },
          mfaEnrolled,
          mfaRequired,
          sourceIp,
          rawSocketIp,
          hasForwardingHeaders,
          proxyVerified,
          proxyVerificationBlocked: effectiveProxyBlocked,
          spoofAttemptDetected,
          networkSwitchDetected,
          networkName: netEval?.matchedNetwork?.name ?? null,
          networkIdentifier: netEval?.matchedNetwork?.identifier ?? null,
          networkProfileCode: netEval?.matchedNetwork?.profileCode ?? null,
          networkIsReadOnly: netEval?.matchedNetwork?.isReadOnly ?? false,
          networkAllowedModules: netEval?.matchedNetwork?.allowedModules ?? [],
          networkAccessAllowed: netEval ? netEval.allowed || isDeviceHoldOnly : !baseProxyBlocked,
          networkIsApprovedWifi: isApprovedWifi,
          networkDenialReason:
            netEval && !netEval.allowed && !isDeviceHoldOnly
              ? netEval.reason
              : baseProxyBlocked
                ? 'Proxy client IP verification is unavailable while TRUSTED_PROXY_CIDRS is unset behind forwarding headers.'
                : null,
          deviceCredentialId,
          deviceAuthStatus: netEval?.deviceStatus ?? (deviceCredentialId ? 'verified' : 'missing'),
        };
      }

      return next();
    } catch (err) {
      console.error('Auth verification failed:', err);
      return res.status(401).json({ error: 'Invalid or expired authentication token.' });
    }
  };
}
