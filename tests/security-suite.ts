import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as OTPAuth from 'otpauth';
import {
  decryptField,
  encryptField,
  generateRecoveryCodes,
  generateTotpSecret,
  hashSecret,
  verifyEcdsaSignature,
  verifySecret,
  verifyTotpCode,
} from '../src/server/crypto.ts';
import {
  evaluateNetworkAccess,
  getVerifiedSourceIp,
  ipMatchesCidr,
  isUnverifiedProxiedLoopback,
  parseTrustedProxyCidrs,
} from '../src/server/network.ts';
import { isPublicRoutableIp, lookupNetworkInfoByIp } from '../src/server/networkLookup.ts';
import { chunkText } from '../src/server/ai.ts';

async function runTests() {
  // 1. AES-256-GCM field-level encryption for sensitive salary & TOTP secrets
  const salary = '195000.50';
  const encrypted = encryptField(salary);
  assert.ok(encrypted.startsWith('v1:'), 'Encrypted payload must have version prefix');
  assert.notEqual(encrypted, salary, 'Ciphertext must not expose plaintext');
  assert.equal(decryptField(encrypted), salary, 'Decrypted salary must match original');
  assert.equal(decryptField('v1:invalid:tag:data'), null, 'Tampered ciphertext must fail closed');

  // 2. Scrypt secret hashing (recovery codes)
  const codes = generateRecoveryCodes(8);
  assert.equal(codes.length, 8, 'Must generate 8 single-use recovery codes');
  const hashed = hashSecret(codes[0]);
  assert.equal(verifySecret(codes[0], hashed), true, 'Valid recovery code must verify');
  assert.equal(verifySecret('WRONG-CODE1', hashed), false, 'Invalid recovery code must fail');

  // 3. TOTP MFA generation & validation
  const totpInfo = generateTotpSecret('admin@aegiscorp.demo');
  const validToken = new OTPAuth.TOTP({
    issuer: 'AegisHR',
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(totpInfo.base32),
  }).generate();
  assert.equal(verifyTotpCode(totpInfo.base32, validToken), true, 'Valid TOTP code must pass');
  assert.equal(verifyTotpCode(totpInfo.base32, '000000'), false, 'Invalid TOTP code must fail');

  // 4. ECDSA P-256 cryptographic device signature verification (DER + IEEE P1363)
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const spkiB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const challenge = 'aegis-device-challenge-123';
  const sigB64 = crypto.sign('sha256', Buffer.from(challenge), privateKey).toString('base64');
  assert.equal(verifyEcdsaSignature(spkiB64, challenge, sigB64), true, 'Device DER signature must verify');
  const sigIeeeB64 = crypto
    .sign('sha256', Buffer.from(challenge), { key: privateKey, dsaEncoding: 'ieee-p1363' })
    .toString('base64');
  assert.equal(verifyEcdsaSignature(spkiB64, challenge, sigIeeeB64), true, 'Device IEEE P1363 signature must verify');
  assert.equal(verifyEcdsaSignature(spkiB64, 'tampered', sigB64), false, 'Tampered challenge must fail');

  // 5. CIDR & TRUSTED_PROXY_CIDRS Fail-Closed Verification
  assert.equal(ipMatchesCidr('10.24.5.12', '10.24.0.0/16'), true);
  assert.equal(ipMatchesCidr('198.51.100.7', '10.24.0.0/16'), false);
  assert.equal(ipMatchesCidr('2001:db8::1', '2001:db8::/32'), true);
  assert.equal(ipMatchesCidr('198.51.100.7', '0.0.0.0/0'), false, 'Must reject /0 wildcard CIDR');
  assert.equal(ipMatchesCidr('198.51.100.7', '*'), false, 'Must reject * wildcard');

  const prevTrustedProxies = process.env.TRUSTED_PROXY_CIDRS;
  try {
    // 5a. Unset during development: allowed, and ignores arbitrary forwarding headers
    delete process.env.TRUSTED_PROXY_CIDRS;
    const unsetCfg = parseTrustedProxyCidrs();
    assert.equal(unsetCfg.configValid, true);
    assert.equal(unsetCfg.mode, 'unset');
    assert.deepEqual(unsetCfg.cidrs, []);

    const devForwardedReq = {
      socket: { remoteAddress: '127.0.0.1' },
      headers: { 'x-forwarded-for': '203.0.113.99', 'x-real-ip': '203.0.113.99' },
    } as unknown as Parameters<typeof getVerifiedSourceIp>[0];
    const devCheck = getVerifiedSourceIp(devForwardedReq);
    assert.equal(devCheck.sourceIp, '127.0.0.1', 'When unset, must ignore forwarded headers');
    assert.equal(devCheck.proxyVerified, false);
    assert.equal(devCheck.spoofAttemptDetected, true);
    assert.equal(devCheck.verificationUnavailable, false);
    assert.equal(
      isUnverifiedProxiedLoopback(devCheck),
      true,
      'Proxied forwarding headers on loopback socket without TRUSTED_PROXY_CIDRS must fail closed',
    );
    assert.equal(
      isUnverifiedProxiedLoopback({
        proxyVerified: false,
        spoofAttemptDetected: false,
        hasForwardingHeaders: false,
        sourceIp: '127.0.0.1',
      }),
      false,
      'Direct non-proxied local requests without forwarding headers should not trigger proxy block',
    );

    // 5b. Never allow "*" or "/0" or malformed CIDR entries (fail closed)
    for (const badValue of ['*', '0.0.0.0/0', '::/0', '10.0.0.0/8,*', 'not-a-cidr']) {
      process.env.TRUSTED_PROXY_CIDRS = badValue;
      const badCfg = parseTrustedProxyCidrs();
      assert.equal(badCfg.configValid, false, `Must reject invalid config: ${badValue}`);
      assert.equal(badCfg.mode, 'invalid');

      const badProxyReq = {
        socket: { remoteAddress: '10.1.0.5' },
        headers: { 'x-forwarded-for': '198.51.100.42' },
      } as unknown as Parameters<typeof getVerifiedSourceIp>[0];
      const badRes = getVerifiedSourceIp(badProxyReq);
      assert.equal(badRes.verificationUnavailable, true, `Must fail closed for ${badValue}`);
      assert.equal(badRes.sourceIp, '');
    }

    // 5c. Explicit trusted proxy CIDR configured
    process.env.TRUSTED_PROXY_CIDRS = '10.1.0.0/16';
    const spoofedReq = {
      socket: { remoteAddress: '203.0.113.55' },
      headers: { 'x-forwarded-for': '127.0.0.1, 10.0.0.1' },
    } as unknown as Parameters<typeof getVerifiedSourceIp>[0];
    const spoofCheck = getVerifiedSourceIp(spoofedReq);
    assert.equal(spoofCheck.sourceIp, '203.0.113.55', 'Must ignore X-Forwarded-For from untrusted peer');
    assert.equal(spoofCheck.spoofAttemptDetected, true, 'Must flag spoof attempt from untrusted peer');
    assert.equal(spoofCheck.verificationUnavailable, false);

    const trustedProxyReq = {
      socket: { remoteAddress: '10.1.0.5' },
      headers: { 'x-forwarded-for': '198.51.100.42, 10.1.0.5' },
    } as unknown as Parameters<typeof getVerifiedSourceIp>[0];
    const proxyCheck = getVerifiedSourceIp(trustedProxyReq);
    assert.equal(proxyCheck.sourceIp, '198.51.100.42', 'Must resolve real client IP from trusted proxy chain');
    assert.equal(proxyCheck.proxyVerified, true);
    assert.equal(proxyCheck.spoofAttemptDetected, false);
    assert.equal(proxyCheck.verificationUnavailable, false);

    const malformedXffFromProxyReq = {
      socket: { remoteAddress: '10.1.0.5' },
      headers: { 'x-forwarded-for': 'garbage-ip, 10.1.0.5' },
    } as unknown as Parameters<typeof getVerifiedSourceIp>[0];
    const malformedRes = getVerifiedSourceIp(malformedXffFromProxyReq);
    assert.equal(malformedRes.verificationUnavailable, true, 'Must fail safely on malformed XFF hop');
    assert.equal(malformedRes.sourceIp, '');

    // 5d. Missing socket IP -> verificationUnavailable & fail-closed access evaluation
    const noSocketReq = {
      socket: {},
      headers: { 'x-forwarded-for': '198.51.100.42' },
    } as unknown as Parameters<typeof getVerifiedSourceIp>[0];
    const noSocketRes = getVerifiedSourceIp(noSocketReq);
    assert.equal(noSocketRes.verificationUnavailable, true);
    assert.equal(noSocketRes.sourceIp, '');

    const deniedEval = await evaluateNetworkAccess({
      sourceIp: noSocketRes.sourceIp,
      spoofAttemptDetected: noSocketRes.spoofAttemptDetected,
      verificationUnavailable: noSocketRes.verificationUnavailable,
      verificationError: noSocketRes.reason,
      userId: 1,
      userRole: 'SUPER_ADMIN',
      module: 'employees',
      isWriteOperation: false,
      mfaVerifiedInSession: true,
    });
    assert.equal(deniedEval.allowed, false, 'Access evaluation must fail closed when verification unavailable');
    // 5e. Cloud Run GFE + local Nginx proxy verification when K_SERVICE is active and TRUSTED_PROXY_CIDRS is unset
    delete process.env.TRUSTED_PROXY_CIDRS;
    const prevKService = process.env.K_SERVICE;
    try {
      process.env.K_SERVICE = 'ais-dev-test';
      const cloudRunReq = {
        socket: { remoteAddress: '127.0.0.1' },
        headers: {
          'x-real-ip': '169.254.169.126',
          'x-forwarded-for': '198.51.100.1, 49.37.10.25, 169.254.169.126',
        },
      } as unknown as Parameters<typeof getVerifiedSourceIp>[0];
      const cloudRunRes = getVerifiedSourceIp(cloudRunReq);
      assert.equal(cloudRunRes.proxyVerified, true, 'Cloud Run internal link-local hop should be verified');
      assert.equal(
        cloudRunRes.sourceIp,
        '49.37.10.25',
        'Must extract real external client WiFi IP right-to-left and ignore forged leftmost hop',
      );
      assert.equal(cloudRunRes.verificationUnavailable, false);

      const cloudRunNoClientIpReq = {
        socket: { remoteAddress: '127.0.0.1' },
        headers: {
          'x-real-ip': '169.254.169.126',
          'x-forwarded-for': '127.0.0.1, 169.254.169.126',
        },
      } as unknown as Parameters<typeof getVerifiedSourceIp>[0];
      const cloudRunNoClientRes = getVerifiedSourceIp(cloudRunNoClientIpReq);
      assert.equal(
        cloudRunNoClientRes.verificationUnavailable,
        true,
        'Cloud Run request with no external client IP hop must fail closed',
      );
    } finally {
      if (prevKService === undefined) {
        delete process.env.K_SERVICE;
      } else {
        process.env.K_SERVICE = prevKService;
      }
    }
  } finally {
    if (prevTrustedProxies === undefined) {
      delete process.env.TRUSTED_PROXY_CIDRS;
    } else {
      process.env.TRUSTED_PROXY_CIDRS = prevTrustedProxies;
    }
  }

  // 6. SSRF-Safe Public IP Validation & Automatic Network Naming Fallback
  const nonPublicIps = [
    '127.0.0.1',
    '169.254.169.254',
    '10.0.0.1',
    '172.16.0.1',
    '192.168.1.1',
    '100.64.0.1',
    '::1',
    'fe80::1',
    'fc00::1',
    'not-an-ip',
    '',
  ];
  for (const blockedIp of nonPublicIps) {
    assert.equal(isPublicRoutableIp(blockedIp), false, `Must block non-public/SSRF IP: ${blockedIp}`);
    const localInfo = await lookupNetworkInfoByIp(blockedIp);
    assert.equal(localInfo.isPublic, false, `Must not perform external lookup for ${blockedIp}`);
    assert.ok(localInfo.detectedName.length > 0);
  }
  assert.equal(isPublicRoutableIp('8.8.8.8'), true);
  assert.equal(isPublicRoutableIp('49.37.10.25'), true);
  assert.equal(isPublicRoutableIp('2606:4700:4700::1111'), true);

  // 7. RAG Policy Text Chunking
  const chunks = chunkText('Policy section one.\n\n'.repeat(80), 400, 50);
  assert.ok(chunks.length > 2, 'Long policy text must split into multiple overlapping chunks');

  console.log('ALL_SECURITY_AND_CORE_CHECKS_PASSED');
}

runTests();
