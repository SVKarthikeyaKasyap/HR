import net from 'node:net';

export interface NetworkIpIntelligence {
  ip: string;
  isPublic: boolean;
  isp: string | null;
  org: string | null;
  city: string | null;
  country: string | null;
  detectedName: string;
}

function normalizeIp(ipRaw: string): string {
  const trimmed = ipRaw.trim();
  if (trimmed.startsWith('::ffff:')) {
    return trimmed.slice(7);
  }
  return trimmed;
}

const PRIVATE_V4_BLOCKLIST = (() => {
  const list = new net.BlockList();
  list.addSubnet('0.0.0.0', 8, 'ipv4');
  list.addSubnet('10.0.0.0', 8, 'ipv4');
  list.addSubnet('100.64.0.0', 10, 'ipv4'); // Carrier-grade NAT
  list.addSubnet('127.0.0.0', 8, 'ipv4'); // Loopback
  list.addSubnet('169.254.0.0', 16, 'ipv4'); // Link-local & cloud metadata
  list.addSubnet('172.16.0.0', 12, 'ipv4');
  list.addSubnet('192.0.0.0', 24, 'ipv4');
  list.addSubnet('192.0.2.0', 24, 'ipv4');
  list.addSubnet('192.168.0.0', 16, 'ipv4');
  list.addSubnet('198.18.0.0', 15, 'ipv4');
  list.addSubnet('198.51.100.0', 24, 'ipv4');
  list.addSubnet('203.0.113.0', 24, 'ipv4');
  list.addSubnet('224.0.0.0', 4, 'ipv4'); // Multicast
  list.addSubnet('240.0.0.0', 4, 'ipv4'); // Reserved
  return list;
})();

const PRIVATE_V6_BLOCKLIST = (() => {
  const list = new net.BlockList();
  list.addAddress('::', 'ipv6');
  list.addAddress('::1', 'ipv6');
  list.addSubnet('fe80::', 10, 'ipv6'); // Link-local
  list.addSubnet('fc00::', 7, 'ipv6'); // Unique local address
  list.addSubnet('ff00::', 8, 'ipv6'); // Multicast
  list.addSubnet('2001:db8::', 32, 'ipv6'); // Documentation
  return list;
})();

/**
 * Strictly ensures only valid, publicly routable IPv4/IPv6 addresses can trigger
 * an outbound network metadata lookup (blocks loopback, RFC1918, CGNAT, link-local,
 * cloud metadata 169.254.169.254, ULA, and multicast ranges).
 */
export function isPublicRoutableIp(ipRaw: string): boolean {
  const ip = normalizeIp(ipRaw);
  const version = net.isIP(ip);
  if (version === 4) {
    return !PRIVATE_V4_BLOCKLIST.check(ip, 'ipv4');
  }
  if (version === 6) {
    return !PRIVATE_V6_BLOCKLIST.check(ip, 'ipv6');
  }
  return false;
}

interface CacheEntry {
  data: NetworkIpIntelligence;
  expiresAt: number;
}

const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;
const ipIntelCache = new Map<string, CacheEntry>();

function formatDetectedNetworkName(isp: string | null, org: string | null, city: string | null, ip: string): string {
  const provider = (isp || org || '').trim();
  if (!provider) {
    return `Office WiFi (${ip})`;
  }
  const cleanProvider = provider.replace(/\s+/g, ' ').slice(0, 56);
  const cleanCity = city ? city.replace(/\s+/g, ' ').slice(0, 24) : '';
  return cleanCity
    ? `${cleanProvider} — ${cleanCity}`.slice(0, 90)
    : `${cleanProvider} WiFi`.slice(0, 90);
}

export async function lookupNetworkInfoByIp(ipRaw: string): Promise<NetworkIpIntelligence> {
  const ip = normalizeIp(ipRaw || '');
  const version = net.isIP(ip);

  if (version === 0) {
    return {
      ip: ipRaw || 'UNVERIFIED',
      isPublic: false,
      isp: null,
      org: null,
      city: null,
      country: null,
      detectedName: 'Unverified Network',
    };
  }

  if (!isPublicRoutableIp(ip)) {
    const isLoopback = ip === '127.0.0.1' || ip === '::1';
    return {
      ip,
      isPublic: false,
      isp: isLoopback ? 'Localhost Gateway' : 'Private Network',
      org: null,
      city: null,
      country: null,
      detectedName: isLoopback ? `Local Office Gateway (${ip})` : `Private Network (${ip})`,
    };
  }

  const now = Date.now();
  const cached = ipIntelCache.get(ip);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }

  const fallback: NetworkIpIntelligence = {
    ip,
    isPublic: true,
    isp: null,
    org: null,
    city: null,
    country: null,
    detectedName: `Office WiFi (${ip})`,
  };

  try {
    // Allowlisted HTTPS IP intelligence lookup on validated public IP literal only
    const targetUrl = new URL(`https://ipwho.is/${encodeURIComponent(ip)}`);
    const response = await fetch(targetUrl.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(2500),
    });

    if (!response.ok) {
      return fallback;
    }

    const payload = (await response.json()) as {
      success?: boolean;
      city?: string;
      country?: string;
      connection?: {
        isp?: string;
        org?: string;
      };
    };

    if (!payload || payload.success === false) {
      return fallback;
    }

    const isp = typeof payload.connection?.isp === 'string' && payload.connection.isp.trim()
      ? payload.connection.isp.trim()
      : null;
    const org = typeof payload.connection?.org === 'string' && payload.connection.org.trim()
      ? payload.connection.org.trim()
      : null;
    const city = typeof payload.city === 'string' && payload.city.trim() ? payload.city.trim() : null;
    const country = typeof payload.country === 'string' && payload.country.trim() ? payload.country.trim() : null;

    const result: NetworkIpIntelligence = {
      ip,
      isPublic: true,
      isp,
      org,
      city,
      country,
      detectedName: formatDetectedNetworkName(isp, org, city, ip),
    };

    if (ipIntelCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = ipIntelCache.keys().next().value;
      if (oldestKey) ipIntelCache.delete(oldestKey);
    }
    ipIntelCache.set(ip, { data: result, expiresAt: now + CACHE_TTL_MS });
    return result;
  } catch {
    return fallback;
  }
}
