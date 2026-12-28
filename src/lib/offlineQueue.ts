import type { FilmStyle } from '../../shared/types';

export interface QueuedShot {
  clientShotId: string;
  guestId: string;
  blob: Blob;
  filmStyle: FilmStyle;
  width: number;
  height: number;
  capturedAt: string;
  localShotNumber: number;
  status: 'queued' | 'uploading' | 'failed';
  errorMessage?: string;
}

const DB_NAME = 'wedding_pov_camera_v1';
const STORE_NAME = 'pending_shots';
const GUEST_ID_KEY = 'wedding_pov_guest_id_v1';
const ADMIN_TOKEN_KEY = 'wedding_pov_admin_token_v1';

export function getStoredGuestId(): string | undefined {
  try {
    return localStorage.getItem(GUEST_ID_KEY) || undefined;
  } catch {
    return undefined;
  }
}

export function saveStoredGuestId(guestId: string): void {
  try {
    localStorage.setItem(GUEST_ID_KEY, guestId);
  } catch {
    // Ignore storage quota / private mode restrictions
  }
}

export function getStoredAdminToken(): string | undefined {
  try {
    return sessionStorage.getItem(ADMIN_TOKEN_KEY) || localStorage.getItem(ADMIN_TOKEN_KEY) || undefined;
  } catch {
    return undefined;
  }
}

export function saveStoredAdminToken(token: string): void {
  try {
    sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
    localStorage.setItem(ADMIN_TOKEN_KEY, token);
  } catch {
    // ignore
  }
}

export function clearStoredAdminToken(): void {
  try {
    sessionStorage.removeItem(ADMIN_TOKEN_KEY);
    localStorage.removeItem(ADMIN_TOKEN_KEY);
  } catch {
    // ignore
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'clientShotId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

export async function saveQueuedShot(shot: QueuedShot): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(shot);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Graceful fallback if private browsing blocks IndexedDB
  }
}

export async function removeQueuedShot(clientShotId: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(clientShotId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

export async function getAllQueuedShots(guestId?: string): Promise<QueuedShot[]> {
  try {
    const db = await openDb();
    const items = await new Promise<QueuedShot[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as QueuedShot[]) || []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    const filtered = guestId ? items.filter((i) => i.guestId === guestId) : items;
    return filtered.sort((a, b) => a.localShotNumber - b.localShotNumber);
  } catch {
    return [];
  }
}
