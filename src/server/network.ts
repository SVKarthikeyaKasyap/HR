import type { Request } from 'express';
import net from 'node:net';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  networkPermissionRules,
  networkProfiles,
  organizations,
  registeredDevices,
  trustedNetworks,
} from '../db/schema.ts';

import { verifyEcdsaSignature } from './crypto.ts';

function normalizeIp(ip: string): string {
  const trimmed = ip.trim();
  if (trimmed.startsWith('::ffff:')) {
    return trimmed.slice(7);
  }
  return trimmed;
}

export function isLoopbackIp(ipRaw: string): boolean {
  const ip = normalizeIp(ipRaw);
  return ip === '127.0.0.1' || ip === '::1';
}

export function isUnverifiedProxiedLoopback(params: {
  proxyVerified?: boolean;
  spoofAttemptDetected?: boolean;
  hasForwardingHeaders?: boolean;
  sourceIp: string;
}): boolean {
  return Boolean(
    !params.proxyVerified &&
      (params.spoofAttemptDetected || params.hasForwardingHeaders) &&
      isLoopbackIp(params.sourceIp),
  );
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const val = Number(part);
    if (!Number.isInteger(val) || val < 0 || val > 255) return null;
    num = (num << 8) + val;
  }
  return num >>> 0;
}

function isValidCidrEntry(cidrRaw: string): boolean {
  const cidr = normalizeIp(cidrRaw);
  if (!cidr || cidr === '*' || cidr === '0.0.0.0/0' || cidr === '::/0') {
    return false;
  }
  const parts = cidr.split('/');
  if (parts.length > 2) return false;
  const [ipPart, prefixStr] = parts;
  const ipVersion = net.isIP(ipPart);
  if (ipVersion === 0) return false;

  if (prefixStr === undefined) {
    return true;
  }
  if (!/^\d{1,3}$/.test(prefixStr)) return false;
  const prefix = Number(prefixStr);
  if (ipVersion === 4) {
    return Number.isInteger(prefix) && prefix >= 1 && prefix <= 32;
  }
  return Number.isInteger(prefix) && prefix >= 1 && prefix <= 128;
}

export function ipMatchesCidr(ipRaw: string, cidrRaw: string): boolean {
  const ip = normalizeIp(ipRaw);
  const cidr = normalizeIp(cidrRaw);

  const ipVersion = net.isIP(ip);
  if (ipVersion === 0 || !isValidCidrEntry(cidr)) {
    return false;
  }

  if (ip === cidr) return true;
  if (
    (ip === '::1' || ip === '127.0.0.1') &&
    (cidr === '::1' || cidr === '127.0.0.1' || cidr === '127.0.0.1/32' || cidr === '::1/128')
  ) {
    return true;
  }

  const [rangeIp, prefixStr] = cidr.split('/');
  const rangeVersion = net.isIP(rangeIp);
  if (ipVersion !== rangeVersion) {
    return false;
  }

  if (!prefixStr) {
    if (ipVersion === 4) {
      return ipv4ToInt(ip) === ipv4ToInt(rangeIp);
    }
    const blockList = new net.BlockList();
    blockList.addAddress(rangeIp, 'ipv6');
    return blockList.check(ip, 'ipv6');
  }

  const prefix = Number(prefixStr);
  if (ipVersion === 4) {
    const ipInt = ipv4ToInt(ip);
    const rangeInt = ipv4ToInt(rangeIp);
    if (ipInt !== null && rangeInt !== null && Number.isInteger(prefix) && prefix >= 1 && prefix <= 32) {
      const mask = (~0 << (32 - prefix)) >>> 0;
      return (ipInt & mask) === (rangeInt & mask);
    }
    return false;
  }

  if (Number.isInteger(prefix) && prefix >= 1 && prefix <= 128) {
    const blockList = new net.BlockList();
    blockList.addSubnet(rangeIp, prefix, 'ipv6');
    return blockList.check(ip, 'ipv6');
  }

  return false;
}

export function parseTrustedProxyCidrs(): {
  cidrs: string[];
  configValid: boolean;
  mode: 'unset' | 'configured' | 'invalid';
  error?: string;
} {
  const configured = process.env.TRUSTED_PROXY_CIDRS;
  if (!configured || configured.trim().length === 0) {
    // When unset (e.g. local development), trust NO proxy forwarding headers.
    return { cidrs: [], configValid: true, mode: 'unset' };
  }

  const entries = configured
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (entries.length === 0) {
    return { cidrs: [], configValid: true, mode: 'unset' };
  }

  for (const entry of entries) {
    if (entry === '*' || entry === '0.0.0.0/0' || entry === '::/0' || !isValidCidrEntry(entry)) {
      return {
        cidrs: [],
        configValid: false,
        mode: 'invalid',
        error: `Invalid or overly permissive TRUSTED_PROXY_CIDRS entry rejected: "${entry}"`,
      };
    }
  }

  return { cidrs: entries, configValid: true, mode: 'configured' };
}

export function getVerifiedSourceIp(req: Request): {
  sourceIp: string;
  rawSocketIp: string;
  hasForwardingHeaders: boolean;
  proxyVerified: boolean;
  spoofAttemptDetected: boolean;
  verificationUnavailable: boolean;
  reason?: string;
} {
  const rawSocketAddr = req.socket?.remoteAddress;
  const socketIp = rawSocketAddr ? normalizeIp(rawSocketAddr) : '';
  const xffHeader = req.headers['x-forwarded-for'];
  const xRealIp = req.headers['x-real-ip'];
  const hasForwardingHeaders = Boolean(xffHeader || xRealIp);

  if (!socketIp || net.isIP(socketIp) === 0) {
    return {
      sourceIp: '',
      rawSocketIp: socketIp,
      hasForwardingHeaders,
      proxyVerified: false,
      spoofAttemptDetected: hasForwardingHeaders,
      verificationUnavailable: true,
      reason: 'Direct peer socket IP is unavailable or invalid.',
    };
  }

  const proxyConfig = parseTrustedProxyCidrs();
  if (!proxyConfig.configValid) {
    console.error(proxyConfig.error);
    return {
      sourceIp: '',
      rawSocketIp: socketIp,
      hasForwardingHeaders,
      proxyVerified: false,
      spoofAttemptDetected: hasForwardingHeaders,
      verificationUnavailable: true,
      reason: proxyConfig.error || 'Trusted proxy configuration is invalid.',
    };
  }

  const CLOUD_RUN_INTERNAL_PROXY_CIDRS = [
    '127.0.0.1/32',
    '::1/128',
    '169.254.0.0/16',
    'fe80::/10',
  ];
  const realIpNormalized =
    typeof xRealIp === 'string' && xRealIp.trim().length > 0 ? normalizeIp(xRealIp) : '';
  const isVerifiedCloudRunNginxHop =
    proxyConfig.cidrs.length === 0 &&
    Boolean(process.env.K_SERVICE) &&
    isLoopbackIp(socketIp) &&
    Boolean(realIpNormalized) &&
    net.isIP(realIpNormalized) !== 0 &&
    CLOUD_RUN_INTERNAL_PROXY_CIDRS.some((cidr) => ipMatchesCidr(realIpNormalized, cidr));

  const effectiveTrustedCidrs = isVerifiedCloudRunNginxHop
    ? CLOUD_RUN_INTERNAL_PROXY_CIDRS
    : proxyConfig.cidrs;

  // If TRUSTED_PROXY_CIDRS is unset outside verified Cloud Run ingress, never trust forwarded IP headers.
  if (effectiveTrustedCidrs.length === 0) {
    return {
      sourceIp: socketIp,
      rawSocketIp: socketIp,
      hasForwardingHeaders,
      proxyVerified: false,
      spoofAttemptDetected: hasForwardingHeaders,
      verificationUnavailable: false,
    };
  }

  const socketIsTrustedProxy = effectiveTrustedCidrs.some((cidr) => ipMatchesCidr(socketIp, cidr));
  if (!socketIsTrustedProxy) {
    // Untrusted peer attempting to supply forwarding headers
    return {
      sourceIp: socketIp,
      rawSocketIp: socketIp,
      hasForwardingHeaders,
      proxyVerified: false,
      spoofAttemptDetected: hasForwardingHeaders,
      verificationUnavailable: false,
    };
  }

  if (typeof xffHeader === 'string' && xffHeader.trim().length > 0) {
    const hops = xffHeader
      .split(',')
      .map((h) => normalizeIp(h))
      .filter(Boolean);

    if (hops.length === 0) {
      return {
        sourceIp: '',
        rawSocketIp: socketIp,
        hasForwardingHeaders,
        proxyVerified: false,
        spoofAttemptDetected: true,
        verificationUnavailable: true,
        reason: 'Empty X-Forwarded-For header from trusted proxy.',
      };
    }

    // Walk right-to-left skipping explicitly trusted proxy hops
    for (let i = hops.length - 1; i >= 0; i--) {
      const hop = hops[i];
      if (net.isIP(hop) === 0) {
        return {
          sourceIp: '',
          rawSocketIp: socketIp,
          hasForwardingHeaders,
          proxyVerified: false,
          spoofAttemptDetected: true,
          verificationUnavailable: true,
          reason: 'Malformed IP hop in X-Forwarded-For header.',
        };
      }
      if (!effectiveTrustedCidrs.some((cidr) => ipMatchesCidr(hop, cidr))) {
        return {
          sourceIp: hop,
          rawSocketIp: socketIp,
          hasForwardingHeaders,
          proxyVerified: true,
          spoofAttemptDetected: false,
          verificationUnavailable: false,
        };
      }
    }

    return {
      sourceIp: '',
      rawSocketIp: socketIp,
      hasForwardingHeaders,
      proxyVerified: false,
      spoofAttemptDetected: false,
      verificationUnavailable: true,
      reason: 'No non-proxy client IP hop present in X-Forwarded-For.',
    };
  }

  if (typeof xRealIp === 'string' && xRealIp.trim().length > 0) {
    const realIp = normalizeIp(xRealIp);
    if (net.isIP(realIp) === 0 || effectiveTrustedCidrs.some((cidr) => ipMatchesCidr(realIp, cidr))) {
      return {
        sourceIp: '',
        rawSocketIp: socketIp,
        hasForwardingHeaders,
        proxyVerified: false,
        spoofAttemptDetected: true,
        verificationUnavailable: true,
        reason: 'Invalid or proxy-only X-Real-IP header.',
      };
    }
    return {
      sourceIp: realIp,
      rawSocketIp: socketIp,
      hasForwardingHeaders,
      proxyVerified: true,
      spoofAttemptDetected: false,
      verificationUnavailable: false,
    };
  }

  // Trusted proxy did not attach forwarded client IP headers -> direct socket peer only
  return {
    sourceIp: socketIp,
    rawSocketIp: socketIp,
    hasForwardingHeaders,
    proxyVerified: true,
    spoofAttemptDetected: false,
    verificationUnavailable: false,
  };
}

export interface NetworkEvaluationResult {
  allowed: boolean;
  reason: string;
  sourceIp: string;
  spoofAttemptDetected: boolean;
  proxyVerificationBlocked?: boolean;
  matchedNetwork: {
    id: number;
    name: string;
    identifier: string;
    profileCode: string;
    profileName: string;
    allowedModules: string[];
    allowedRoles: string[];
    requiredMfaLevel: string;
    requireRegisteredDevice: boolean;
    isReadOnly: boolean;
  } | null;
  deviceStatus: 'verified' | 'not_required' | 'missing' | 'pending' | 'revoked' | 'signature_invalid';
}

export async function evaluateNetworkAccess(params: {
  sourceIp: string;
  spoofAttemptDetected: boolean;
  proxyVerified?: boolean;
  hasForwardingHeaders?: boolean;
  verificationUnavailable?: boolean;
  verificationError?: string;
  organizationId?: number | null;
  userId: number;
  userRole: string;
  module: string;
  isWriteOperation: boolean;
  mfaVerifiedInSession: boolean;
  deviceCredentialId?: string | null;
  deviceTimestamp?: string | null;
  deviceSignature?: string | null;
  requestMethod?: string;
  requestPath?: string;
}): Promise<NetworkEvaluationResult> {
  if (params.verificationUnavailable || !params.sourceIp || net.isIP(params.sourceIp) === 0) {
    return {
      allowed: false,
      reason:
        params.verificationError ||
        'Client IP verification unavailable; access denied (fail closed).',
      sourceIp: params.sourceIp || 'UNVERIFIED',
      spoofAttemptDetected: params.spoofAttemptDetected,
      proxyVerificationBlocked: true,
      matchedNetwork: null,
      deviceStatus: 'missing',
    };
  }

  if (!params.organizationId) {
    return {
      allowed: false,
      reason: 'Active organization context is required to evaluate network access.',
      sourceIp: params.sourceIp,
      spoofAttemptDetected: params.spoofAttemptDetected,
      matchedNetwork: null,
      deviceStatus: 'missing',
    };
  }

  const [orgRow] = await db
    .select()
    .from(organizations)
    .where(eq(organizations.id, params.organizationId))
    .limit(1);
  const enforcePolicy = orgRow?.enforceNetworkPolicy ?? true;

  // Fail closed when proxied forwarding headers arrive via an unverified/unconfigured proxy loopback socket (127.0.0.1 / ::1)
  if (enforcePolicy && isUnverifiedProxiedLoopback(params)) {
    return {
      allowed: false,
      reason:
        'Proxy client IP verification is unavailable: requests are arriving through an unverified proxy socket (' +
        params.sourceIp +
        ') with forwarding headers while TRUSTED_PROXY_CIDRS is unset or non-matching. Access fails closed until TRUSTED_PROXY_CIDRS is configured with verified proxy CIDRs.',
      sourceIp: params.sourceIp,
      spoofAttemptDetected: params.spoofAttemptDetected,
      proxyVerificationBlocked: true,
      matchedNetwork: null,
      deviceStatus: 'missing',
    };
  }

  const activeNetworks = await db
    .select({
      network: trustedNetworks,
      profile: networkProfiles,
    })
    .from(trustedNetworks)
    .innerJoin(networkProfiles, eq(trustedNetworks.profileId, networkProfiles.id))
    .where(
      and(
        eq(trustedNetworks.organizationId, params.organizationId),
        eq(trustedNetworks.status, 'active'),
      ),
    );

  let matched: (typeof activeNetworks)[number] | null = null;
  for (const row of activeNetworks) {
    const directMatch = ipMatchesCidr(params.sourceIp, row.network.publicIp);
    const cidrMatch = (row.network.cidrRanges || []).some((cidr) =>
      ipMatchesCidr(params.sourceIp, cidr),
    );
    if (directMatch || cidrMatch) {
      matched = row;
      break;
    }
  }

  const VIEW_ONLY_UNREGISTERED_MODULES = [
    'dashboard',
    'employees',
    'attendance',
    'leaves',
    'onboarding',
    'analytics',
    'notifications',
  ];

  if (!matched) {
    if (!enforcePolicy) {
      return {
        allowed: true,
        reason: 'Network policy enforcement disabled by organization policy',
        sourceIp: params.sourceIp,
        spoofAttemptDetected: params.spoofAttemptDetected,
        matchedNetwork: null,
        deviceStatus: 'not_required',
      };
    }

    if (orgRow?.unregisteredNetworkMode === 'viewing_only') {
      const viewOnlySummary = {
        id: 0,
        name: 'Other WiFi (Viewing-Only)',
        identifier: 'UNREGISTERED-VIEW-ONLY',
        profileCode: 'UNREGISTERED_VIEW_ONLY',
        profileName: 'Unregistered WiFi (Viewing-Only)',
        allowedModules: VIEW_ONLY_UNREGISTERED_MODULES,
        allowedRoles: [params.userRole],
        requiredMfaLevel: 'none',
        requireRegisteredDevice: false,
        isReadOnly: true,
      };

      if (params.isWriteOperation) {
        return {
          allowed: false,
          reason: `This WiFi (${params.sourceIp}) is unregistered and restricted to Viewing-Only mode. Edits, approvals, and creations are blocked.`,
          sourceIp: params.sourceIp,
          spoofAttemptDetected: params.spoofAttemptDetected,
          matchedNetwork: viewOnlySummary,
          deviceStatus: 'not_required',
        };
      }

      if (params.module !== 'core' && !VIEW_ONLY_UNREGISTERED_MODULES.includes(params.module)) {
        return {
          allowed: false,
          reason: `Module "${params.module}" is disabled on unregistered Viewing-Only WiFi (${params.sourceIp}). Connect from a registered office WiFi or ask your Super Admin to register this network.`,
          sourceIp: params.sourceIp,
          spoofAttemptDetected: params.spoofAttemptDetected,
          matchedNetwork: viewOnlySummary,
          deviceStatus: 'not_required',
        };
      }

      return {
        allowed: true,
        reason: 'Authorized (Unregistered WiFi Viewing-Only)',
        sourceIp: params.sourceIp,
        spoofAttemptDetected: params.spoofAttemptDetected,
        matchedNetwork: viewOnlySummary,
        deviceStatus: 'not_required',
      };
    }

    return {
      allowed: false,
      reason: `Unregistered network (${params.sourceIp}). Access denied by zero-trust network policy.`,
      sourceIp: params.sourceIp,
      spoofAttemptDetected: params.spoofAttemptDetected,
      matchedNetwork: null,
      deviceStatus: 'missing',
    };
  }

  const rules = await db
    .select()
    .from(networkPermissionRules)
    .where(eq(networkPermissionRules.networkId, matched.network.id));

  const profileCode = matched.profile.code;
  const effectiveModules =
    rules.length > 0
      ? matched.network.allowedModules.filter((m) =>
          rules.some((r) => r.module === m && r.canRead),
        )
      : matched.network.allowedModules.filter((m) =>
          matched.profile.allowedModules.includes(m),
        );
  const effectiveRoles = matched.network.allowedRoles.filter((r) =>
    matched.profile.allowedRoles.includes(r),
  );
  const rulesForceReadOnly =
    rules.length > 0 && rules.every((r) => !r.canWrite && !r.canApprove);
  const isReadOnly = matched.profile.isReadOnly || rulesForceReadOnly;

  const networkSummary = {
    id: matched.network.id,
    name: matched.network.name,
    identifier: matched.network.identifier,
    profileCode,
    profileName: matched.profile.name,
    allowedModules: effectiveModules,
    allowedRoles: effectiveRoles,
    requiredMfaLevel: matched.network.requiredMfaLevel,
    requireRegisteredDevice:
      matched.network.requireRegisteredDevice || matched.profile.requireRegisteredDevice,
    isReadOnly,
  };

  if (profileCode === 'UNREGISTERED_NETWORK') {
    return {
      allowed: false,
      reason: 'Source IP mapped to UNREGISTERED_NETWORK quarantine profile.',
      sourceIp: params.sourceIp,
      spoofAttemptDetected: params.spoofAttemptDetected,
      matchedNetwork: networkSummary,
      deviceStatus: 'missing',
    };
  }

  if (!effectiveRoles.includes(params.userRole)) {
    return {
      allowed: false,
      reason: `Role ${params.userRole} is not permitted on network ${matched.network.name}.`,
      sourceIp: params.sourceIp,
      spoofAttemptDetected: params.spoofAttemptDetected,
      matchedNetwork: networkSummary,
      deviceStatus: 'not_required',
    };
  }

  if (params.module !== 'core' && !effectiveModules.includes(params.module)) {
    return {
      allowed: false,
      reason: `Module "${params.module}" is restricted on network ${matched.network.name} (${matched.profile.name}).`,
      sourceIp: params.sourceIp,
      spoofAttemptDetected: params.spoofAttemptDetected,
      matchedNetwork: networkSummary,
      deviceStatus: 'not_required',
    };
  }

  const moduleRule = rules.find((r) => r.module === params.module);
  if ((isReadOnly || (moduleRule && !moduleRule.canWrite && !moduleRule.canApprove)) && params.isWriteOperation) {
    return {
      allowed: false,
      reason: `Network ${matched.network.name} enforces viewing-only access. Edits and approvals are disabled on this network.`,
      sourceIp: params.sourceIp,
      spoofAttemptDetected: params.spoofAttemptDetected,
      matchedNetwork: networkSummary,
      deviceStatus: 'not_required',
    };
  }

  // Mandatory approved device & cryptographic ECDSA P-256 signature verification
  const deviceRequired =
    enforcePolicy &&
    (networkSummary.requireRegisteredDevice || profileCode !== 'MONITORING');

  let deviceStatus: NetworkEvaluationResult['deviceStatus'] = 'not_required';
  if (deviceRequired) {
    if (!params.deviceCredentialId) {
      return {
        allowed: false,
        reason: `Network ${matched.network.name} requires a registered cryptographic device key.`,
        sourceIp: params.sourceIp,
        spoofAttemptDetected: params.spoofAttemptDetected,
        matchedNetwork: networkSummary,
        deviceStatus: 'missing',
      };
    }
    const devRows = await db
      .select()
      .from(registeredDevices)
      .where(eq(registeredDevices.credentialId, params.deviceCredentialId))
      .limit(1);
    const device = devRows[0];
    if (!device || device.userId !== params.userId) {
      return {
        allowed: false,
        reason: 'Presented device credential is unrecognized.',
        sourceIp: params.sourceIp,
        spoofAttemptDetected: params.spoofAttemptDetected,
        matchedNetwork: networkSummary,
        deviceStatus: 'missing',
      };
    }
    if (device.status !== 'approved') {
      return {
        allowed: false,
        reason: `Device "${device.deviceName}" status is ${device.status}. Administrator approval required.`,
        sourceIp: params.sourceIp,
        spoofAttemptDetected: params.spoofAttemptDetected,
        matchedNetwork: networkSummary,
        deviceStatus: device.status === 'revoked' ? 'revoked' : 'pending',
      };
    }

    // Verify timestamp-bounded ECDSA P-256 cryptographic signature proving possession of non-exportable private key
    const tsNum = params.deviceTimestamp ? Number(params.deviceTimestamp) : NaN;
    const withinWindow = Number.isFinite(tsNum) && Math.abs(Date.now() - tsNum) <= 120_000;
    const method = (params.requestMethod || 'GET').toUpperCase();
    const path = params.requestPath || '';
    const challenge = `${params.deviceCredentialId}:${params.deviceTimestamp || ''}:${method}:${path}`;
    const sigValid =
      Boolean(params.deviceSignature) &&
      withinWindow &&
      verifyEcdsaSignature(device.publicKeySpki, challenge, params.deviceSignature!);

    if (!sigValid) {
      return {
        allowed: false,
        reason:
          'Cryptographic device proof is missing, expired, or invalid. Re-bind this browser device key to continue.',
        sourceIp: params.sourceIp,
        spoofAttemptDetected: params.spoofAttemptDetected,
        matchedNetwork: networkSummary,
        deviceStatus: 'signature_invalid',
      };
    }

    deviceStatus = 'verified';
  }

  // MFA check if session requires it
  if (
    networkSummary.requiredMfaLevel !== 'none' &&
    !params.mfaVerifiedInSession &&
    params.module === 'network_security' &&
    params.isWriteOperation
  ) {
    return {
      allowed: false,
      reason: 'Network Security mutations require verified TOTP MFA in the active session.',
      sourceIp: params.sourceIp,
      spoofAttemptDetected: params.spoofAttemptDetected,
      matchedNetwork: networkSummary,
      deviceStatus,
    };
  }

  return {
    allowed: true,
    reason: 'Authorized',
    sourceIp: params.sourceIp,
    spoofAttemptDetected: params.spoofAttemptDetected,
    matchedNetwork: networkSummary,
    deviceStatus,
  };
}

export async function isOrganizationWifiApprovedForIp(params: {
  organizationId: number;
  sourceIp: string;
  userRole?: string;
}): Promise<{
  approved: boolean;
  enforcePolicy: boolean;
  matchedNetworkName: string | null;
  profileCode: string | null;
}> {
  if (!params.sourceIp || net.isIP(normalizeIp(params.sourceIp)) === 0) {
    return {
      approved: false,
      enforcePolicy: true,
      matchedNetworkName: null,
      profileCode: null,
    };
  }

  const [orgRow] = await db
    .select({
      id: organizations.id,
      enforceNetworkPolicy: organizations.enforceNetworkPolicy,
    })
    .from(organizations)
    .where(eq(organizations.id, params.organizationId))
    .limit(1);

  if (!orgRow) {
    return {
      approved: false,
      enforcePolicy: true,
      matchedNetworkName: null,
      profileCode: null,
    };
  }

  if (!orgRow.enforceNetworkPolicy) {
    return {
      approved: true,
      enforcePolicy: false,
      matchedNetworkName: null,
      profileCode: null,
    };
  }

  const activeNetworks = await db
    .select({
      network: trustedNetworks,
      profile: networkProfiles,
    })
    .from(trustedNetworks)
    .innerJoin(networkProfiles, eq(trustedNetworks.profileId, networkProfiles.id))
    .where(
      and(
        eq(trustedNetworks.organizationId, params.organizationId),
        eq(trustedNetworks.status, 'active'),
      ),
    );

  for (const row of activeNetworks) {
    if (row.profile.code === 'UNREGISTERED_NETWORK') {
      continue;
    }
    const directMatch = ipMatchesCidr(params.sourceIp, row.network.publicIp);
    const cidrMatch = (row.network.cidrRanges || []).some((cidr) =>
      ipMatchesCidr(params.sourceIp, cidr),
    );
    if (!directMatch && !cidrMatch) {
      continue;
    }
    if (params.userRole) {
      const effectiveRoles = row.network.allowedRoles.filter((r) =>
        row.profile.allowedRoles.includes(r),
      );
      if (!effectiveRoles.includes(params.userRole)) {
        continue;
      }
    }
    return {
      approved: true,
      enforcePolicy: true,
      matchedNetworkName: row.network.name,
      profileCode: row.profile.code,
    };
  }

  return {
    approved: false,
    enforcePolicy: true,
    matchedNetworkName: null,
    profileCode: null,
  };
}

