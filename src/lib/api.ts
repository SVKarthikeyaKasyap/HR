import {
  generateAndStoreDeviceKeyPair,
  getStoredDeviceCredentialId,
  setStoredDeviceCredentialId,
  signDeviceRequest,
} from './deviceKeyStore.ts';
import { auth } from './firebase.ts';

const SESSION_ID_STORAGE_KEY = 'aegis_tab_session_id';

function createSessionUuid(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

function loadOrCreateSessionId(): string {
  try {
    const existing = window.sessionStorage.getItem(SESSION_ID_STORAGE_KEY);
    if (existing && existing.length >= 16) {
      return existing;
    }
    const fresh = createSessionUuid();
    window.sessionStorage.setItem(SESSION_ID_STORAGE_KEY, fresh);
    return fresh;
  } catch {
    return createSessionUuid();
  }
}

let activeDeviceCredentialId: string | null = getStoredDeviceCredentialId();
let sessionInstanceId = loadOrCreateSessionId();

export function rotateSessionInstanceId(): string {
  sessionInstanceId = createSessionUuid();
  try {
    window.sessionStorage.setItem(SESSION_ID_STORAGE_KEY, sessionInstanceId);
  } catch {
    // Ignore storage restriction errors
  }
  return sessionInstanceId;
}

export function setActiveDeviceCredentialId(id: string | null) {
  activeDeviceCredentialId = id;
  setStoredDeviceCredentialId(id);
}

export function getActiveDeviceCredentialId(): string | null {
  return activeDeviceCredentialId;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  details?: Record<string, unknown>;

  constructor(
    message: string,
    status: number,
    code?: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit & { timeoutMs?: number } = {},
): Promise<T> {
  const user = auth.currentUser;
  if (!user) {
    throw new ApiError('Please sign in to continue.', 401);
  }

  const token = await user.getIdToken();
  const headers = new Headers(options.headers || {});
  headers.set('Authorization', `Bearer ${token}`);
  headers.set('X-Session-Id', sessionInstanceId);

  const method = (options.method || 'GET').toUpperCase();
  const signedProof = await signDeviceRequest(method, path, activeDeviceCredentialId);
  if (signedProof) {
    headers.set('X-Device-Credential-Id', signedProof.credentialId);
    headers.set('X-Device-Timestamp', signedProof.timestamp);
    headers.set('X-Device-Signature', signedProof.signature);
  } else if (activeDeviceCredentialId) {
    headers.set('X-Device-Credential-Id', activeDeviceCredentialId);
  }

  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const { timeoutMs = 10000, signal: externalSignal, ...fetchOptions } = options;
  const controller = new AbortController();
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }
  }

  let res: Response;
  try {
    res = await fetch(path, {
      ...fetchOptions,
      cache: 'no-store',
      headers,
      signal: controller.signal,
    });
  } finally {
    if (timer) clearTimeout(timer);
  }

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();

  if (!res.ok) {
    const errObj = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
    throw new ApiError(
      String(errObj.error || 'Request failed'),
      res.status,
      typeof errObj.code === 'string' ? errObj.code : undefined,
      errObj,
    );
  }

  return data as T;
}

export async function generateDeviceKeyPair(): Promise<{
  credentialId: string;
  publicKeySpki: string;
}> {
  return generateAndStoreDeviceKeyPair();
}
