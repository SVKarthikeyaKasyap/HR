const DB_NAME = 'aegis_security_keystore';
const STORE_NAME = 'device_keys';
const ACTIVE_CREDENTIAL_STORAGE_KEY = 'aegis_active_device_credential_id';

interface StoredDeviceKeyRecord {
  credentialId: string;
  privateKey: CryptoKey;
  publicKeySpki: string;
  createdAt: number;
}

function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this browser environment.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'credentialId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open security keystore.'));
  });
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function getStoredDeviceCredentialId(): string | null {
  try {
    return window.localStorage.getItem(ACTIVE_CREDENTIAL_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredDeviceCredentialId(id: string | null): void {
  try {
    if (id) {
      window.localStorage.setItem(ACTIVE_CREDENTIAL_STORAGE_KEY, id);
    } else {
      window.localStorage.removeItem(ACTIVE_CREDENTIAL_STORAGE_KEY);
    }
  } catch {
    // Ignore storage restriction errors
  }
}

async function getKeyRecord(credentialId: string): Promise<StoredDeviceKeyRecord | null> {
  try {
    const db = await openKeyDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(credentialId);
      req.onsuccess = () => resolve((req.result as StoredDeviceKeyRecord | undefined) || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function putKeyRecord(record: StoredDeviceKeyRecord): Promise<void> {
  const db = await openKeyDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(record);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function findLocallyBoundDeviceCredentialId(
  serverDevices: Array<{ credentialId: string; status: string }>,
): Promise<string | null> {
  const current = getStoredDeviceCredentialId();
  if (current) {
    const rec = await getKeyRecord(current);
    const matchedServer = serverDevices.find((d) => d.credentialId === current);
    if (rec && matchedServer && matchedServer.status !== 'revoked') {
      return current;
    }
  }

  for (const dev of serverDevices) {
    if (dev.status === 'approved') {
      const rec = await getKeyRecord(dev.credentialId);
      if (rec) {
        setStoredDeviceCredentialId(dev.credentialId);
        return dev.credentialId;
      }
    }
  }

  for (const dev of serverDevices) {
    if (dev.status === 'pending') {
      const rec = await getKeyRecord(dev.credentialId);
      if (rec) {
        setStoredDeviceCredentialId(dev.credentialId);
        return dev.credentialId;
      }
    }
  }

  return null;
}

export async function generateAndStoreDeviceKeyPair(): Promise<{
  credentialId: string;
  publicKeySpki: string;
}> {
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  );

  const spkiBuffer = await crypto.subtle.exportKey('spki', keyPair.publicKey);
  const publicKeySpki = arrayBufferToBase64(spkiBuffer);
  const credentialId = `dev-${crypto.randomUUID()}`;

  await putKeyRecord({
    credentialId,
    privateKey: keyPair.privateKey,
    publicKeySpki,
    createdAt: Date.now(),
  });
  setStoredDeviceCredentialId(credentialId);

  return { credentialId, publicKeySpki };
}

export async function signDeviceRequest(
  method: string,
  path: string,
  preferredCredentialId?: string | null,
): Promise<{
  credentialId: string;
  timestamp: string;
  signature: string;
} | null> {
  const credentialId = preferredCredentialId || getStoredDeviceCredentialId();
  if (!credentialId) return null;

  const record = await getKeyRecord(credentialId);
  if (!record?.privateKey) return null;

  const timestamp = String(Date.now());
  const payload = `${credentialId}:${timestamp}:${method.toUpperCase()}:${path}`;
  const signatureBuffer = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    record.privateKey,
    new TextEncoder().encode(payload),
  );

  return {
    credentialId,
    timestamp,
    signature: arrayBufferToBase64(signatureBuffer),
  };
}
